import type { Category, ParsedSession, Spike } from "./types.js";

export function findSpikes(session: ParsedSession, topN = 5): Spike[] {
  const turns = session.turns;
  const spikes: Spike[] = [];

  for (let i = 1; i < turns.length; i++) {
    const delta = turns[i].contextTokens - turns[i - 1].contextTokens;
    if (delta <= 0) continue;

    const blocks = [...turns[i].enteringBlocks].sort((a, b) => b.estTokens - a.estTokens);
    let culpritCategory: Category = "Other";
    let culpritLabel = "unattributed";
    let culpritEstTokens = delta;
    let estimated = true;

    if (blocks.length > 0) {
      const totalEst = blocks.reduce((sum, b) => sum + b.estTokens, 0) || 1;
      const top = blocks[0];
      culpritCategory = top.category;
      culpritLabel = top.label;
      culpritEstTokens = Math.round(delta * (top.estTokens / totalEst));
      estimated = blocks.length > 1;
    }

    spikes.push({ turn: i, deltaTokens: delta, culpritCategory, culpritLabel, culpritEstTokens, estimated });
  }

  return spikes.sort((a, b) => b.deltaTokens - a.deltaTokens).slice(0, topN);
}
