import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { categorizeToolResult, labelFor, outputComponents } from "./categories.js";
import { toolKey } from "./insights.js";
import type { AssistantTurn, ContentBlock, ParsedSession, ToolCall, ToolUseRef, TurnUsage } from "./types.js";

const RELEVANT = new Set(["user", "assistant"]);

function estTokens(chars: number): number {
  return Math.round(chars / 4);
}

function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((b: any) =>
        b && typeof b.text === "string" ? b.text : typeof b === "string" ? b : JSON.stringify(b),
      )
      .join("");
  }
  return JSON.stringify(content ?? "");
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
    if (!RELEVANT.has(ev?.type)) continue;

    if (ev.type === "user") {
      if (ev.isSidechain) continue; // don't buffer sidechain content, don't count it
      eventCount++;
      const content = ev.message?.content;
      if (typeof content === "string") {
        pending.push({ kind: "user_text", category: "Conversation", label: "user message", chars: content.length, estTokens: estTokens(content.length) });
      } else if (Array.isArray(content)) {
        for (const b of content) {
          if (b?.type === "tool_result") {
            const src = toolById.get(b.tool_use_id);
            const text = resultText(b.content);
            const start = callStart.get(b.tool_use_id);
            if (start) {
              const startMs = start.startTs ? Date.parse(start.startTs) : NaN;
              const endMs = ev.timestamp ? Date.parse(ev.timestamp) : NaN;
              const durationMs = Number.isFinite(startMs) && Number.isFinite(endMs) ? endMs - startMs : null;
              const isError = b.is_error === true;
              toolCalls.push({
                name: start.name,
                key: toolKey(start.name, start.input),
                turn: start.turn,
                durationMs,
                isError,
                errorReason: isError ? text.replace(/\s+/g, " ").trim().slice(0, 80) : "",
                resultEstTokens: estTokens(text.length),
              });
              callStart.delete(b.tool_use_id);
            }
            pending.push({
              kind: "tool_result",
              category: categorizeToolResult(src?.name),
              toolName: src?.name,
              toolUseId: b.tool_use_id,
              label: labelFor(src?.name, src?.input),
              chars: text.length,
              estTokens: estTokens(text.length),
            });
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
    eventCount++;
    const content = ev.message?.content;

    const toolUses: ToolUseRef[] = [];
    let text = "";
    if (Array.isArray(content)) {
      for (const b of content) {
        if (b?.type === "tool_use") {
          const ref = { id: b.id, name: b.name, input: (b.input ?? {}) as Record<string, unknown> };
          toolUses.push(ref);
          toolById.set(b.id, { name: b.name, input: ref.input });
          callStart.set(b.id, { name: b.name, input: ref.input, startTs: ev.timestamp, turn: index });
        } else if (b?.type === "text" && typeof b.text === "string") {
          text += b.text + "\n";
        }
      }
    }
    const u: TurnUsage = {
      input: usage.input_tokens ?? 0,
      cacheCreation: usage.cache_creation_input_tokens ?? 0,
      cacheRead: usage.cache_read_input_tokens ?? 0,
      output: usage.output_tokens ?? 0,
    };
    turns.push({
      index: index++,
      contextTokens: u.input + u.cacheCreation + u.cacheRead,
      usage: u,
      toolUses,
      text,
      enteringBlocks: [...prevOutputBlocks, ...pending],
    });
    prevOutputBlocks = buildOutputBlocks(text, toolUses);
    pending = [];
  }

  for (const [, start] of callStart) {
    toolCalls.push({
      name: start.name,
      key: toolKey(start.name, start.input),
      turn: start.turn,
      durationMs: null,
      isError: false,
      errorReason: "",
      resultEstTokens: 0,
    });
  }

  return { sessionName, eventCount, turns, sidechainTurnCount, toolCalls };
}

export function parseTranscript(filePath: string): ParsedSession {
  const content = readFileSync(filePath, "utf8");
  const name = basename(filePath).replace(/\.jsonl$/, "");
  return parseLines(content.split("\n"), name);
}
