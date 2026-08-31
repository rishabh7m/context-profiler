import type { Category, CategoryBreakdown, ParsedSession } from "./types.js";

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
  Other: "skills, prompts, etc.",
};

// Category for a tool_result, by the tool that produced it. Authoring-tool results are
// tiny confirmations ("File created"), so they are Other — the authored content is
// counted separately from the model's output.
export function categorizeToolResult(toolName?: string): Category {
  if (!toolName) return "Other";
  if (INGESTION.has(toolName)) return "Ingestion";
  if (EXECUTION.has(toolName)) return "Execution";
  if (SUBAGENT.has(toolName)) return "Subagent";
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

export function computeCategoryBreakdown(session: ParsedSession): CategoryBreakdown[] {
  const totals: Record<Category, number> = {
    Ingestion: 0,
    Execution: 0,
    Subagent: 0,
    Conversation: 0,
    Authoring: 0,
    Reasoning: 0,
    Other: 0,
  };

  for (const turn of session.turns) {
    // Model output (this turn generated) — anchored to measured output_tokens.
    const out = turn.usage.output;
    if (out > 0) {
      const reasoningChars = turn.text.trim().length;
      let authoringChars = 0;
      for (const tu of turn.toolUses) {
        if (AUTHORING_TOOLS.has(tu.name)) authoringChars += authoredText(tu.name, tu.input).length;
      }
      const base = reasoningChars + authoringChars;
      if (base > 0) {
        totals.Reasoning += Math.round(out * (reasoningChars / base));
        totals.Authoring += Math.round(out * (authoringChars / base));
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
