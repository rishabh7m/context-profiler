import { basename } from "node:path";
import type { FailureGroup, Insights, ParsedSession, TokenGroup, ToolCall, ToolRollup } from "./types.js";

export function toolKey(_name: string, input: Record<string, unknown>): string {
  if (typeof input.command === "string") {
    let cmd = input.command.replace(/\s+/g, " ").trim();
    for (;;) {
      const stripped = cmd.replace(/^cd\s+\S+\s*(?:&&|;)\s*/, "");
      if (stripped === cmd || stripped === "") break;
      cmd = stripped;
    }
    return cmd.slice(0, 40);
  }
  if (typeof input.file_path === "string") return basename(input.file_path);
  if (typeof input.description === "string") return String(input.description).slice(0, 40);
  if (typeof input.subagent_type === "string") return String(input.subagent_type);
  return "";
}

export function computeInsights(session: ParsedSession): Insights {
  const calls = session.toolCalls;

  // Slowest: rollup by tool name, each with its top targets by total time.
  const byName = new Map<string, ToolCall[]>();
  for (const c of calls) {
    const arr = byName.get(c.name) ?? [];
    arr.push(c);
    byName.set(c.name, arr);
  }
  const rollups: ToolRollup[] = [];
  for (const [name, group] of byName) {
    const timed = group.filter((c) => c.durationMs != null);
    const totalMs = timed.reduce((sum, c) => sum + (c.durationMs as number), 0);
    if (totalMs <= 0) continue;
    const byKey = new Map<string, { totalMs: number; count: number }>();
    for (const c of timed) {
      const t = byKey.get(c.key) ?? { totalMs: 0, count: 0 };
      t.totalMs += c.durationMs as number;
      t.count += 1;
      byKey.set(c.key, t);
    }
    const topTargets = [...byKey.entries()]
      .map(([key, v]) => ({ key, totalMs: v.totalMs, count: v.count }))
      .sort((a, b) => b.totalMs - a.totalMs)
      .slice(0, 3);
    rollups.push({ name, totalMs, count: timed.length, avgMs: Math.round(totalMs / timed.length), topTargets });
  }
  rollups.sort((a, b) => b.totalMs - a.totalMs);
  const slowest = rollups.slice(0, 5);

  // Failures: group by name + key.
  const failMap = new Map<string, FailureGroup>();
  for (const c of calls) {
    if (!c.isError) continue;
    const gk = `${c.name}::${c.key}`;
    const g = failMap.get(gk) ?? { name: c.name, key: c.key, count: 0, reason: c.errorReason, turns: [] };
    g.count += 1;
    g.turns.push(c.turn);
    if (!g.reason && c.errorReason) g.reason = c.errorReason;
    failMap.set(gk, g);
  }
  const failures = [...failMap.values()].sort((a, b) => b.count - a.count).slice(0, 8);

  // Token consumers: group by name + key.
  const tokMap = new Map<string, TokenGroup>();
  for (const c of calls) {
    const gk = `${c.name}::${c.key}`;
    const g = tokMap.get(gk) ?? { name: c.name, key: c.key, tokens: 0, count: 0 };
    g.tokens += c.resultEstTokens;
    g.count += 1;
    tokMap.set(gk, g);
  }
  const tokenHogs = [...tokMap.values()].filter((g) => g.tokens > 0).sort((a, b) => b.tokens - a.tokens).slice(0, 8);

  // Takeaways (only when a rule fires).
  const takeaways: string[] = [];
  const grandMs = rollups.reduce((sum, r) => sum + r.totalMs, 0);
  if (grandMs > 0 && slowest.length > 0) {
    const top = slowest[0];
    const pct = Math.round((top.totalMs / grandMs) * 100);
    if (pct >= 50) takeaways.push(`${top.name} is ${pct}% of tool wall-clock — consider fewer or parallel ${top.name} calls.`);
  }
  if (failures[0] && failures[0].count >= 3) {
    takeaways.push(`${failures[0].key ? `${failures[0].name} ${failures[0].key}` : failures[0].name} failed ${failures[0].count}× — recurring, worth fixing.`);
  }

  return { slowest, failures, tokenHogs, takeaways };
}
