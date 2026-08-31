import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { AUTHORING_TOOLS, authoredText, authoringLabel, categorizeToolResult } from "./categories.js";
import type { AssistantTurn, ContentBlock, ParsedSession, ToolUseRef, TurnUsage } from "./types.js";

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

function labelFor(name: string | undefined, input: Record<string, unknown> | undefined): string {
  if (!name) return "tool result";
  if (input && typeof input.file_path === "string") return `${name} ${basename(input.file_path)}`;
  if (input && typeof input.command === "string") return `${name} "${String(input.command).slice(0, 40)}"`;
  return name;
}

function buildOutputBlocks(text: string, toolUses: ToolUseRef[]): ContentBlock[] {
  const blocks: ContentBlock[] = [];
  const trimmed = text.trim();
  if (trimmed.length > 0) {
    blocks.push({
      kind: "model_output",
      category: "Reasoning",
      label: "planning & explanation",
      chars: trimmed.length,
      estTokens: estTokens(trimmed.length),
    });
  }
  for (const tu of toolUses) {
    if (!AUTHORING_TOOLS.has(tu.name)) continue;
    const payload = authoredText(tu.name, tu.input);
    blocks.push({
      kind: "model_output",
      category: "Authoring",
      label: authoringLabel(tu.name, tu.input),
      chars: payload.length,
      estTokens: estTokens(payload.length),
    });
  }
  return blocks;
}

export function parseLines(lines: string[], sessionName = "session"): ParsedSession {
  const turns: AssistantTurn[] = [];
  const toolById = new Map<string, { name: string; input: Record<string, unknown> }>();
  let pending: ContentBlock[] = [];
  let prevOutputBlocks: ContentBlock[] = [];
  let eventCount = 0;
  let sidechainTurnCount = 0;
  let index = 0;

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

  return { sessionName, eventCount, turns, sidechainTurnCount };
}

export function parseTranscript(filePath: string): ParsedSession {
  const content = readFileSync(filePath, "utf8");
  const name = basename(filePath).replace(/\.jsonl$/, "");
  return parseLines(content.split("\n"), name);
}
