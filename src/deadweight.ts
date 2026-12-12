import { basename } from "node:path";
import type { DeadWeightItem, ParsedSession } from "./types.js";

const MUTATIONS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

interface ReadRec {
  file: string;
  base: string;
  turn: number;
  est: number;
}

export function findDeadWeight(session: ParsedSession): DeadWeightItem[] {
  // size (est tokens) of each tool result, keyed by originating tool_use id
  const resultTokens = new Map<string, number>();
  for (const turn of session.turns) {
    for (const block of turn.enteringBlocks) {
      if (block.kind === "tool_result" && block.toolUseId) {
        resultTokens.set(block.toolUseId, block.estTokens);
      }
    }
  }

  const reads: ReadRec[] = [];
  const mutations: { file: string; turn: number }[] = [];
  for (const turn of session.turns) {
    for (const tu of turn.toolUses) {
      const fp = typeof tu.input.file_path === "string" ? (tu.input.file_path as string) : undefined;
      if (!fp) continue;
      if (tu.name === "Read") {
        reads.push({ file: fp, base: basename(fp), turn: turn.index, est: resultTokens.get(tu.id) ?? 0 });
      } else if (MUTATIONS.has(tu.name)) {
        mutations.push({ file: fp, turn: turn.index });
      }
    }
  }

  const byFile = new Map<string, ReadRec[]>();
  for (const r of reads) {
    const arr = byFile.get(r.file) ?? [];
    arr.push(r);
    byFile.set(r.file, arr);
  }

  const items: DeadWeightItem[] = [];

  // (a) redundant re-reads — precise
  for (const [file, recs] of byFile) {
    if (recs.length < 2) continue;
    const turnsAsc = recs.map((r) => r.turn).sort((a, b) => a - b);
    let redundant = false;
    for (let i = 1; i < turnsAsc.length; i++) {
      const editedBetween = mutations.some((m) => m.file === file && m.turn > turnsAsc[i - 1] && m.turn < turnsAsc[i]);
      if (!editedBetween) redundant = true;
    }
    if (redundant) {
      const repeatedEst = [...recs].sort((a, b) => a.turn - b.turn).slice(1).reduce((sum, r) => sum + r.est, 0);
      items.push({
        kind: "redundant-reread",
        precise: true,
        label: basename(file),
        detail: `read ${turnsAsc.length}× at turns ${turnsAsc.join(", ")}, no edit in between`,
        estTokens: repeatedEst,
      });
    }
  }

  // (b) read-then-never-referenced — estimated
  for (const [file, recs] of byFile) {
    const base = basename(file);
    const lastRead = Math.max(...recs.map((r) => r.turn));
    const referencedLater = session.turns.some(
      (t) =>
        t.index > lastRead &&
        (t.text.includes(base) || t.toolUses.some((tu) => JSON.stringify(tu.input).includes(base))),
    );
    if (!referencedLater) {
      const est = recs.reduce((max, r) => Math.max(max, r.est), 0);
      items.push({
        kind: "read-then-unreferenced",
        precise: false,
        label: base,
        detail: `never referenced after turn ${lastRead}`,
        estTokens: est,
      });
    }
  }

  return items;
}
