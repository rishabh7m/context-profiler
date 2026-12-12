import { basename } from "node:path";
import type { Category, CategoryBreakdown, ParsedSession, ToolUseRef } from "./types.js";

const INGESTION = new Set(["Read", "Grep", "Glob", "LS", "WebFetch", "WebSearch", "NotebookRead"]);
const EXECUTION = new Set(["Bash", "BashOutput"]);
const SUBAGENT = new Set(["Task", "Agent"]);
export const AUTHORING_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);

const NOTES: Record<Category, string> = {
  Authoring: "content written to files",
  Subagent: "Task/Agent results",
  Reasoning: "model planning & explanation",
  Execution: "Bash / test output",
  Ingestion: "files & searches read in",
  Conversation: "your messages",
  MCP: "external tools via MCP",
  Other: "skills, prompts, etc.",
};

export function isMcpTool(name: string): boolean {
  return name.startsWith("mcp__");
}

// `mcp__Server__tool` -> `Server tool`. Server names may contain single underscores, so
// split on the first `__` after the prefix. Non-MCP or malformed names are unchanged.
export function displayToolName(name: string): string {
  if (!isMcpTool(name)) return name;
  const rest = name.slice(5);
  const i = rest.indexOf("__");
  if (i <= 0 || i + 2 >= rest.length) return name;
  return `${rest.slice(0, i)} ${rest.slice(i + 2)}`;
}

// Category for a tool_result, by the tool that produced it. Authoring-tool results are
// tiny confirmations ("File created"), so they are Other — the authored content is
// counted separately from the model's output.
export function categorizeToolResult(toolName?: string): Category {
  if (!toolName) return "Other";
  if (INGESTION.has(toolName)) return "Ingestion";
  if (EXECUTION.has(toolName)) return "Execution";
  if (SUBAGENT.has(toolName)) return "Subagent";
  if (isMcpTool(toolName)) return "MCP";
  return "Other";
}

// Activity category for a tool the model INVOKED (the output side): a Read call is
// Ingestion, a Task dispatch is Subagent, a Write is Authoring, etc. Differs from
// categorizeToolResult only for authoring tools, whose *output* is the authored content.
export function categorizeToolUse(name: string): Category {
  if (AUTHORING_TOOLS.has(name)) return "Authoring";
  if (SUBAGENT.has(name)) return "Subagent";
  if (INGESTION.has(name)) return "Ingestion";
  if (EXECUTION.has(name)) return "Execution";
  if (isMcpTool(name)) return "MCP";
  return "Other";
}

// The payload the model authored, per tool.
export function authoredText(name: string, input: Record<string, unknown>): string {
  if (name === "Write" && typeof input.content === "string") return input.content;
  if (name === "Edit" && typeof input.new_string === "string") return input.new_string;
  if (name === "MultiEdit" && Array.isArray(input.edits)) {
    return (input.edits as unknown[])
      .map((e) => (e && typeof (e as any).new_string === "string" ? (e as any).new_string : ""))
      .join("");
  }
  if (name === "NotebookEdit" && typeof input.new_source === "string") return input.new_source;
  return JSON.stringify(input ?? "");
}

export function authoringLabel(name: string, input: Record<string, unknown>): string {
  const fp = input.file_path;
  if (typeof fp === "string" && fp.length > 0) {
    const base = fp.split("/").pop() ?? fp;
    return `wrote ${base}`;
  }
  return name;
}

// Strip leading `cd <dir> &&` / `cd <dir>;` prefixes and collapse whitespace.
export function stripCdPrefix(command: string): string {
  let cmd = command.replace(/\s+/g, " ").trim();
  for (;;) {
    const stripped = cmd.replace(/^cd\s+\S+\s*(?:&&|;)\s*/, "");
    if (stripped === cmd || stripped === "") break;
    cmd = stripped;
  }
  return cmd;
}

export function labelFor(name: string | undefined, input: Record<string, unknown> | undefined): string {
  if (!name) return "tool result";
  name = displayToolName(name);
  if (input && typeof input.file_path === "string") return `${name} ${basename(input.file_path)}`;
  if (input && typeof input.command === "string") return `${name} "${stripCdPrefix(input.command).slice(0, 40)}"`;
  return name;
}

function outputChars(name: string, input: Record<string, unknown>): number {
  if (AUTHORING_TOOLS.has(name)) return authoredText(name, input).length;
  return JSON.stringify(input ?? "").length;
}

export function outputLabel(name: string, input: Record<string, unknown>, category: Category): string {
  if (category === "Authoring") return authoringLabel(name, input);
  if (category === "Subagent") {
    const d = typeof input.description === "string" ? input.description : "";
    return d ? `dispatched ${name}: ${d.slice(0, 40)}` : `dispatched ${name}`;
  }
  return labelFor(name, input);
}

export interface OutputComponent {
  category: Category;
  label: string;
  chars: number;
}

// Split an assistant turn's generated output into components, each attributed to the
// activity it belongs to: text -> Reasoning, a Write body -> Authoring, a Task prompt
// -> Subagent, a Bash command -> Execution, and so on.
export function outputComponents(text: string, toolUses: ToolUseRef[], thinking = ""): OutputComponent[] {
  const comps: OutputComponent[] = [];
  const reasoningChars = text.trim().length + thinking.trim().length;
  if (reasoningChars > 0) comps.push({ category: "Reasoning", label: "planning & explanation", chars: reasoningChars });
  for (const tu of toolUses) {
    const category = categorizeToolUse(tu.name);
    const chars = outputChars(tu.name, tu.input);
    if (chars > 0) comps.push({ category, label: outputLabel(tu.name, tu.input, category), chars });
  }
  return comps;
}

export function computeCategoryBreakdown(session: ParsedSession): CategoryBreakdown[] {
  const totals: Record<Category, number> = {
    Ingestion: 0,
    Execution: 0,
    Subagent: 0,
    Conversation: 0,
    Authoring: 0,
    Reasoning: 0,
    MCP: 0,
    Other: 0,
  };

  for (const turn of session.turns) {
    // Model output (this turn generated) — anchored to measured output_tokens.
    const out = turn.usage.output;
    if (out > 0) {
      const comps = outputComponents(turn.text, turn.toolUses, turn.thinking ?? "");
      const base = comps.reduce((sum, c) => sum + c.chars, 0);
      if (base > 0) {
        for (const c of comps) totals[c.category] += Math.round(out * (c.chars / base));
      } else {
        totals.Reasoning += out;
      }
    }
    // Incoming content — skip model_output blocks (counted above via usage).
    for (const b of turn.enteringBlocks) {
      if (b.kind === "model_output") continue;
      totals[b.category] += b.estTokens;
    }
  }

  const grand = Object.values(totals).reduce((a, b) => a + b, 0) || 1;
  return (Object.keys(totals) as Category[])
    .map((c) => ({ category: c, tokens: totals[c], pct: Math.round((totals[c] / grand) * 100), note: NOTES[c] }))
    .filter((r) => r.tokens > 0)
    .sort((a, b) => b.tokens - a.tokens);
}
