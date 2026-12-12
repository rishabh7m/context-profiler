import type { ParsedSession, Timeline } from "./types.js";

const DROP_RATIO = 0.8; // context below 80% of previous = compaction

export function buildTimeline(session: ParsedSession): Timeline {
  const series = session.turns.map((t) => t.contextTokens);
  const compactions: number[] = session.compactionTurns?.length ? [...session.compactionTurns] : [];
  if (!compactions.length) {
    for (let i = 1; i < series.length; i++) {
      if (series[i] < series[i - 1] * DROP_RATIO) compactions.push(i);
    }
  }
  let peakTurn = 0;
  let peakTokens = 0;
  series.forEach((v, i) => {
    if (v > peakTokens) {
      peakTokens = v;
      peakTurn = i;
    }
  });
  return { series, compactions, peak: { turn: peakTurn, tokens: peakTokens }, fixedOverhead: series[0] ?? 0 };
}
