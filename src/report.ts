import type { CategoryBreakdown, DeadWeightItem, Insights, ParsedSession, Spike, Timeline, WindowBreakdown } from "./types.js";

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
    const culprit = s.culpritLabel === "unattributed" ? "unattributed" : `${s.culpritCategory} — ${s.culpritLabel}`;
    lines.push(`  ${String(i + 1).padEnd(2)} t${String(s.turn).padEnd(4)} +${formatTokens(s.deltaTokens)}   ${culprit}${tag}`);
  });
  return lines.join("\n");
}

export function renderCategoryBreakdown(breakdown: CategoryBreakdown[]): string {
  const lines: string[] = ["Token spend by category (est)"];
  if (breakdown.length === 0) {
    lines.push("  (none)");
    return lines.join("\n");
  }
  const max = Math.max(...breakdown.map((b) => b.tokens));
  const total = breakdown.reduce((sum, b) => sum + b.tokens, 0);
  const barWidth = 14;
  for (const b of breakdown) {
    const filled = max > 0 ? Math.round((b.tokens / max) * barWidth) : 0;
    const bar = "█".repeat(filled).padEnd(barWidth);
    lines.push(
      `  ${b.category.padEnd(12)} ${bar}  ${formatTokens(b.tokens).padStart(6)}  ${String(b.pct).padStart(3)}%  ${b.note}`,
    );
  }
  lines.push(`  ${" ".repeat(12)} ${" ".repeat(barWidth)}  ${formatTokens(total).padStart(6)}  total introduced`);
  return lines.join("\n");
}

export function renderWindowBreakdown(wb: WindowBreakdown | null): string {
  if (!wb) return "";
  const lines: string[] = [`Current context window (turn ${wb.turn} · ${formatTokens(wb.windowTokens)} tokens)`];
  const max = Math.max(1, ...wb.rows.map((r) => r.tokens));
  const barWidth = 12;
  for (const r of wb.rows) {
    const filled = Math.round((r.tokens / max) * barWidth);
    const bar = "█".repeat(filled).padEnd(barWidth);
    const note = r.note ? `  ${r.note}` : "";
    lines.push(`  ${r.label.padEnd(14)} ${bar}  ${formatTokens(r.tokens).padStart(6)}  ${String(r.pct).padStart(3)}%${note}`);
  }
  lines.push(`  ${" ".repeat(14)} ${" ".repeat(barWidth)}  ${formatTokens(wb.windowTokens).padStart(6)}  in context now (measured)`);
  return lines.join("\n");
}

function formatDuration(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  return `${Math.round(s / 60)}m`;
}

export function renderInsights(ins: Insights): string {
  const lines: string[] = ["Insights", "", "  Slowest operations"];
  if (ins.slowest.length === 0) {
    lines.push("    (no timed tool activity)");
  } else {
    for (const r of ins.slowest) {
      lines.push(`    ${r.name.padEnd(8)} ${formatDuration(r.totalMs)} · ${r.count} calls · avg ${formatDuration(r.avgMs)}`);
      for (const t of r.topTargets) {
        const times = t.count > 1 ? ` ×${t.count}` : "";
        lines.push(`      └ ${t.key}   ${formatDuration(t.totalMs)}${times}`);
      }
    }
  }
  lines.push("", "  Repeated failures");
  if (ins.failures.length === 0) {
    lines.push("    (none)");
  } else {
    for (const f of ins.failures) {
      const reason = f.reason ? `  "${f.reason}"` : "";
      lines.push(`    ${f.name.padEnd(6)} ${f.key}   ${f.count}×${reason}   (turns ${f.turns.join(", ")})`);
    }
  }
  lines.push("", "  Biggest token consumers");
  if (ins.tokenHogs.length === 0) {
    lines.push("    (none)");
  } else {
    for (const g of ins.tokenHogs) {
      const times = g.count > 1 ? ` ×${g.count}` : "";
      lines.push(`    ${g.name.padEnd(6)} ${g.key}   ${formatTokens(g.tokens)}${times}`);
    }
  }
  for (const t of ins.takeaways) lines.push("", `  → ${t}`);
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
  window: WindowBreakdown | null,
  insights: Insights,
  spikes: Spike[],
  breakdown: CategoryBreakdown[],
  items: DeadWeightItem[],
): string {
  const header = `Session: ${session.sessionName} · ${session.eventCount} events · ${session.turns.length} turns · peak ${formatTokens(tl.peak.tokens)} tokens`;
  const parts: string[] = [header, "", renderTimeline(tl)];
  const win = renderWindowBreakdown(window);
  if (win) parts.push("", win);
  parts.push(
    "",
    renderInsights(insights),
    "",
    renderSpikeTable(spikes),
    "",
    renderCategoryBreakdown(breakdown),
    "",
    renderDeadWeight(items),
    "",
    renderSummary(session, tl),
  );
  return parts.join("\n");
}
