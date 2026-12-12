import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { categorizeToolResult, displayToolName, labelFor, outputComponents } from "./categories.js";
import { documentTokens } from "./documents.js";
import { imageTokens } from "./images.js";
import { toolKey } from "./insights.js";
import type { AssistantTurn, ContentBlock, ParsedSession, ToolCall, ToolUseRef, TurnUsage } from "./types.js";

const RELEVANT = new Set(["user", "assistant"]);

function estTokens(chars: number): number {
  return Math.round(chars / 4);
}

interface ResultParts {
  text: string;
  imageTokens: number;
  imageCount: number;
  docTokens: number;
  docCount: number;
  docPages: number;
}

function resultParts(content: unknown): ResultParts {
  if (typeof content === "string") return { text: content, imageTokens: 0, imageCount: 0, docTokens: 0, docCount: 0, docPages: 0 };
  if (Array.isArray(content)) {
    let text = "";
    let tokens = 0;
    let count = 0;
    let docTokens = 0;
    let docCount = 0;
    let docPages = 0;
    for (const b of content as any[]) {
      if (b && b.type === "image") {
        tokens += imageTokens(b.source);
        count++;
      } else if (b && b.type === "document") {
        const d = documentTokens(b.source);
        docTokens += d.tokens;
        docPages += d.pages;
        docCount++;
      } else {
        text += b && typeof b.text === "string" ? b.text : typeof b === "string" ? b : JSON.stringify(b);
      }
    }
    return { text, imageTokens: tokens, imageCount: count, docTokens, docCount, docPages };
  }
  return { text: JSON.stringify(content ?? ""), imageTokens: 0, imageCount: 0, docTokens: 0, docCount: 0, docPages: 0 };
}

const OUTPUT_BLOCK_CATEGORIES = new Set<string>(["Reasoning", "Authoring", "Subagent"]);

function buildOutputBlocks(text: string, toolUses: ToolUseRef[]): ContentBlock[] {
  return outputComponents(text, toolUses)
    .filter((c) => OUTPUT_BLOCK_CATEGORIES.has(c.category))
    .map((c) => ({
      kind: "model_output" as const,
      category: c.category,
      label: c.label,
      chars: c.chars,
      estTokens: estTokens(c.chars),
    }));
}

export function parseLines(lines: string[], sessionName = "session"): ParsedSession {
  const turns: AssistantTurn[] = [];
  const toolById = new Map<string, { name: string; input: Record<string, unknown> }>();
  let pending: ContentBlock[] = [];
  let prevOutputBlocks: ContentBlock[] = [];
  let eventCount = 0;
  let sidechainTurnCount = 0;
  let index = 0;
  const toolCalls: ToolCall[] = [];
  const compactionTurns: number[] = [];
  let lastMsgId: string | undefined;
  const callStart = new Map<string, { name: string; input: Record<string, unknown>; startTs?: string; turn: number }>();

  for (const raw of lines) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    let ev: any;
    try {
      ev = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (ev?.type === "system" && ev.subtype === "compact_boundary") {
      if (!compactionTurns.includes(turns.length)) compactionTurns.push(turns.length);
      continue;
    }
    if (!RELEVANT.has(ev?.type)) continue;

    if (ev.type === "user") {
      if (ev.isSidechain) continue; // don't buffer sidechain content, don't count it
      eventCount++;
      const content = ev.message?.content;
      if (ev.isCompactSummary === true) {
        const summary =
          typeof content === "string"
            ? content
            : Array.isArray(content)
              ? content.map((b: any) => (b?.type === "text" && typeof b.text === "string" ? b.text : "")).join("")
              : "";
        pending.push({ kind: "user_text", category: "Conversation", label: "compaction summary", chars: summary.length, estTokens: estTokens(summary.length) });
      } else if (typeof content === "string") {
        pending.push({ kind: "user_text", category: "Conversation", label: "user message", chars: content.length, estTokens: estTokens(content.length) });
      } else if (Array.isArray(content)) {
        for (const b of content) {
          if (b?.type === "tool_result") {
            const src = toolById.get(b.tool_use_id);
            const { text, imageTokens: imgTok, imageCount, docTokens, docCount, docPages } = resultParts(b.content);
            const tokens = estTokens(text.length) + imgTok + docTokens;
            const start = callStart.get(b.tool_use_id);
            if (start) {
              const startMs = start.startTs ? Date.parse(start.startTs) : NaN;
              const endMs = ev.timestamp ? Date.parse(ev.timestamp) : NaN;
              const durationMs = Number.isFinite(startMs) && Number.isFinite(endMs) ? endMs - startMs : null;
              const isError = b.is_error === true;
              toolCalls.push({
                name: displayToolName(start.name),
                key: toolKey(start.name, start.input),
                turn: start.turn,
                durationMs,
                isError,
                errorReason: isError ? text.replace(/\s+/g, " ").trim().slice(0, 80) : "",
                resultEstTokens: tokens,
              });
              callStart.delete(b.tool_use_id);
            }
            pending.push({
              kind: "tool_result",
              category: categorizeToolResult(src?.name),
              toolName: src?.name,
              toolUseId: b.tool_use_id,
              label: labelFor(src?.name, src?.input) + (imageCount ? ` (${imageCount} image${imageCount > 1 ? "s" : ""})` : "") +
                (docCount ? (docPages > 0 ? ` (PDF, ${docPages} page${docPages > 1 ? "s" : ""})` : " (PDF)") : ""),
              chars: text.length,
              estTokens: tokens,
            });
          } else if (b?.type === "image") {
            pending.push({ kind: "user_text", category: "Conversation", label: "user image", chars: 0, estTokens: imageTokens(b.source) });
          } else if (b?.type === "document") {
            const d = documentTokens(b.source);
            pending.push({ kind: "user_text", category: "Conversation", label: d.pages > 0 ? `user document (PDF, ${d.pages} page${d.pages > 1 ? "s" : ""})` : "user document (PDF)", chars: 0, estTokens: d.tokens });
          } else if (b?.type === "text" && typeof b.text === "string") {
            pending.push({ kind: "user_text", category: "Conversation", label: "user message", chars: b.text.length, estTokens: estTokens(b.text.length) });
          }
        }
      }
      continue;
    }

    // assistant
    if (ev.isSidechain) {
      sidechainTurnCount++;
      continue;
    }
    const usage = ev.message?.usage;
    if (!usage) continue;
    const synthUsage =
      (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0);
    if (ev.message?.model === "<synthetic>" || synthUsage === 0) continue;
    eventCount++;
    const content = ev.message?.content;
    const msgId: string | undefined = ev.message?.id || undefined;
    const merge = !!msgId && msgId === lastMsgId && turns.length > 0;
    lastMsgId = msgId;
    const turnIdx = merge ? turns.length - 1 : index;

    const toolUses: ToolUseRef[] = [];
    let text = "";
    let thinking = "";
    if (Array.isArray(content)) {
      for (const b of content) {
        if (b?.type === "tool_use") {
          const ref = { id: b.id, name: b.name, input: (b.input ?? {}) as Record<string, unknown> };
          toolUses.push(ref);
          toolById.set(b.id, { name: b.name, input: ref.input });
          callStart.set(b.id, { name: b.name, input: ref.input, startTs: ev.timestamp, turn: turnIdx });
        } else if (b?.type === "text" && typeof b.text === "string") {
          text += b.text + "\n";
        } else if (b?.type === "thinking" && typeof b.thinking === "string") {
          thinking += b.thinking + "\n";
        }
      }
    }
    const u: TurnUsage = {
      input: usage.input_tokens ?? 0,
      cacheCreation: usage.cache_creation_input_tokens ?? 0,
      cacheRead: usage.cache_read_input_tokens ?? 0,
      output: usage.output_tokens ?? 0,
    };
    if (merge) {
      const t = turns[turns.length - 1];
      t.toolUses.push(...toolUses);
      t.text += text;
      if (thinking) t.thinking = (t.thinking ?? "") + thinking;
      t.usage = u;
      t.contextTokens = u.input + u.cacheCreation + u.cacheRead;
      prevOutputBlocks = buildOutputBlocks(t.text, t.toolUses);
      continue;
    }
    turns.push({
      index: index++,
      contextTokens: u.input + u.cacheCreation + u.cacheRead,
      usage: u,
      toolUses,
      text,
      ...(thinking ? { thinking } : {}),
      enteringBlocks: [...prevOutputBlocks, ...pending],
    });
    prevOutputBlocks = buildOutputBlocks(text, toolUses);
    pending = [];
  }

  for (const [, start] of callStart) {
    toolCalls.push({
      name: displayToolName(start.name),
      key: toolKey(start.name, start.input),
      turn: start.turn,
      durationMs: null,
      isError: false,
      errorReason: "",
      resultEstTokens: 0,
    });
  }

  const recorded = compactionTurns.filter((t) => t < turns.length);
  return { sessionName, eventCount, turns, sidechainTurnCount, toolCalls, compactionTurns: recorded };
}

export function parseTranscript(filePath: string): ParsedSession {
  const content = readFileSync(filePath, "utf8");
  const name = basename(filePath).replace(/\.jsonl$/, "");
  return parseLines(content.split("\n"), name);
}
