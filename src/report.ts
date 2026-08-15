import type { DeadWeightItem, ParsedSession, Spike, Timeline } from "./types.js";

export function formatTokens(n: number): string {
  if (n < 1000) return String(n);
  const k = n / 1000;
  return (k >= 100 || Number.isInteger(k) ? Math.round(k).toString() : k.toFixed(1)) + "k";
}

export function renderSummary(session: ParsedSession, tl: Timeline): string {
  const lines: string[] = ["Summary"];
  lines.push(`  Peak context ....... ${formatTokens(tl.peak.tokens)} tokens (turn ${tl.peak.turn})`);
  lines.push(`  Fixed overhead ..... ${formatTokens(tl.fixedOverhead)} tokens (turn 0) [measured]`);
  lines.push(
    `  Compactions ........ ${tl.compactions.length}` +
      (tl.compactions.length ? ` (turns ${tl.compactions.join(", ")})` : ""),
  );
  lines.push(`  Sidechains ......... ${session.sidechainTurnCount} subagent turns (excluded)`);
  return lines.join("\n");
}

export function renderSpikeTable(spikes: Spike[]): string {
  const lines: string[] = ["Biggest context spikes", "  #  turn   +Δ tokens   culprit"];
  if (spikes.length === 0) {
    lines.push("  (none)");
    return lines.join("\n");
  }
  spikes.forEach((s, i) => {
    const tag = s.estimated ? `  (~${formatTokens(s.culpritEstTokens)} est)` : "";
    lines.push(
      `  ${String(i + 1).padEnd(2)} t${String(s.turn).padEnd(4)} +${formatTokens(s.deltaTokens)}   ${s.culpritLabel}${tag}`,
    );
  });
  return lines.join("\n");
}

export function renderDeadWeight(items: DeadWeightItem[]): string {
  const lines: string[] = ["Dead weight (context with no evidence of use)"];
  if (items.length === 0) {
    lines.push("  (none detected)");
    return lines.join("\n");
  }
  for (const it of items) {
    const tag = it.precise ? "precise" : "est    ";
    const size = it.estTokens ? ` ~${formatTokens(it.estTokens)}` : "";
    lines.push(`  ${tag}  ${it.label}${size}  — ${it.detail}`);
  }
  return lines.join("\n");
}

export function renderTimeline(tl: Timeline): string {
  const lines: string[] = ["Context growth (tokens per turn)"];
  const series = tl.series;
  if (series.length === 0) {
    lines.push("  (no turns)");
    return lines.join("\n");
  }
  const max = Math.max(...series);
  const width = 40;
  const height = 6;
  const compaction = new Set(tl.compactions);
  // one column per turn, downsampled to `width`
  const cols = series.map((v, i) => ({ v, i }));
  const step = Math.max(1, Math.ceil(cols.length / width));
  const sampled = cols.filter((_, idx) => idx % step === 0);
  for (let row = height - 1; row >= 0; row--) {
    const threshold = (max * (row + 1)) / height;
    let line = "  ";
    for (const c of sampled) {
      if (compaction.has(c.i)) line += "⚡";
      else line += c.v >= threshold ? "█" : " ";
    }
    lines.push(line);
  }
  lines.push(`  peak ${formatTokens(max)} · ${series.length} turns · ⚡ = compaction`);
  return lines.join("\n");
}

export function renderReport(
  session: ParsedSession,
  tl: Timeline,
  spikes: Spike[],
  items: DeadWeightItem[],
): string {
  const header = `Session: ${session.sessionName} · ${session.eventCount} events · ${session.turns.length} turns · peak ${formatTokens(tl.peak.tokens)} tokens`;
  return [header, "", renderTimeline(tl), "", renderSpikeTable(spikes), "", renderDeadWeight(items), "", renderSummary(session, tl)].join("\n");
}
