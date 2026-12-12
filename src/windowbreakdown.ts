import type { Category, ParsedSession, Timeline, WindowBreakdown, WindowBreakdownRow } from "./types.js";

const CATEGORIES: Category[] = [
  "Ingestion",
  "Execution",
  "Subagent",
  "Conversation",
  "Authoring",
  "Reasoning",
  "MCP",
  "Other",
];

export function computeWindowBreakdown(session: ParsedSession, timeline: Timeline): WindowBreakdown | null {
  const turns = session.turns;
  if (turns.length === 0) return null;

  const target = turns.length - 1;
  const windowTokens = turns[target].contextTokens;

  const priorCompactions = timeline.compactions.filter((c) => c <= target);
  const segStart = priorCompactions.length > 0 ? priorCompactions[priorCompactions.length - 1] : 0;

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
  for (let k = segStart; k <= target; k++) {
    for (const b of turns[k].enteringBlocks) {
      totals[b.category] += b.estTokens;
    }
  }

  const contentSum = CATEGORIES.reduce((sum, c) => sum + totals[c], 0);
  let scale = 1;
  let baseline = windowTokens - contentSum;
  if (baseline < 0 && contentSum > 0) {
    scale = windowTokens / contentSum;
    baseline = 0;
  }

  const denom = windowTokens || 1;
  const raw: { label: string; tokens: number; note: string }[] = CATEGORIES.map((c) => ({
    label: c,
    tokens: Math.round(totals[c] * scale),
    note: "",
  }));
  // The residual is not all fixed overhead: cap "System & tools" at the turn-0 context and
  // report the remainder honestly as untracked (attachments, reminders, preserved messages).
  const system = Math.min(baseline, Math.max(0, timeline.fixedOverhead));
  raw.push({ label: "System & tools", tokens: Math.round(system), note: "system prompt + tool schemas" });
  raw.push({ label: "Untracked", tokens: Math.round(baseline - system), note: "attachments, reminders, preserved messages" });

  const rows: WindowBreakdownRow[] = raw
    .filter((r) => r.tokens > 0)
    .map((r) => ({ label: r.label, tokens: r.tokens, note: r.note, pct: Math.round((r.tokens / denom) * 100) }))
    .sort((a, b) => b.tokens - a.tokens);

  return { turn: target, windowTokens, rows };
}
