import { existsSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { parseTranscript } from "./parser.js";
import { buildTimeline } from "./timeline.js";
import type {
  CrossFailureGroup,
  CrossSessionReport,
  CrossTokenGroup,
  CrossToolRollup,
  SessionSummary,
} from "./types.js";

export function findAllTranscripts(projectsDir: string): string[] {
  if (!existsSync(projectsDir)) return [];
  const out: string[] = [];
  for (const proj of readdirSync(projectsDir)) {
    const dir = join(projectsDir, proj);
    let stat;
    try {
      stat = statSync(dir);
    } catch {
      continue;
    }
    if (!stat.isDirectory()) continue;
    for (const name of readdirSync(dir)) {
      if (name.endsWith(".jsonl")) out.push(join(dir, name));
    }
  }
  return out;
}

export function aggregateSessions(paths: string[]): CrossSessionReport {
  const slowMap = new Map<string, { totalMs: number; count: number; sessions: Set<number>; targets: Map<string, { totalMs: number; count: number }> }>();
  const failMap = new Map<string, { name: string; key: string; count: number; sessions: Set<number>; reason: string }>();
  const tokMap = new Map<string, { name: string; key: string; tokens: number; count: number; sessions: Set<number> }>();
  const heaviest: SessionSummary[] = [];
  const projects = new Set<string>();
  let sessionCount = 0;
  let totalToolCalls = 0;
  let totalMs = 0;
  let totalResultTokens = 0;

  paths.forEach((path, sid) => {
    let session;
    try {
      session = parseTranscript(path);
    } catch {
      return;
    }
    if (session.turns.length === 0 && session.toolCalls.length === 0) return;
    sessionCount++;
    projects.add(basename(dirname(path)));
    const tl = buildTimeline(session);
    heaviest.push({ path, peakTokens: tl.peak.tokens, turns: session.turns.length });

    for (const c of session.toolCalls) {
      totalToolCalls += 1;
      totalResultTokens += c.resultEstTokens;

      if (c.durationMs != null) {
        totalMs += c.durationMs;
        const s = slowMap.get(c.name) ?? { totalMs: 0, count: 0, sessions: new Set<number>(), targets: new Map() };
        s.totalMs += c.durationMs;
        s.count += 1;
        s.sessions.add(sid);
        const t = s.targets.get(c.key) ?? { totalMs: 0, count: 0 };
        t.totalMs += c.durationMs;
        t.count += 1;
        s.targets.set(c.key, t);
        slowMap.set(c.name, s);
      }

      if (c.isError) {
        const gk = `${c.name}::${c.key}`;
        const g = failMap.get(gk) ?? { name: c.name, key: c.key, count: 0, sessions: new Set<number>(), reason: c.errorReason };
        g.count += 1;
        g.sessions.add(sid);
        if (!g.reason && c.errorReason) g.reason = c.errorReason;
        failMap.set(gk, g);
      }

      if (c.resultEstTokens > 0) {
        const gk = `${c.name}::${c.key}`;
        const g = tokMap.get(gk) ?? { name: c.name, key: c.key, tokens: 0, count: 0, sessions: new Set<number>() };
        g.tokens += c.resultEstTokens;
        g.count += 1;
        g.sessions.add(sid);
        tokMap.set(gk, g);
      }
    }
  });

  const slowest: CrossToolRollup[] = [...slowMap.entries()]
    .map(([name, s]) => ({
      name,
      totalMs: s.totalMs,
      count: s.count,
      sessions: s.sessions.size,
      topTargets: [...s.targets.entries()]
        .map(([key, v]) => ({ key, totalMs: v.totalMs, count: v.count }))
        .sort((a, b) => b.totalMs - a.totalMs)
        .slice(0, 3),
    }))
    .sort((a, b) => b.totalMs - a.totalMs)
    .slice(0, 8);

  const failures: CrossFailureGroup[] = [...failMap.values()]
    .map((g) => ({ name: g.name, key: g.key, count: g.count, sessions: g.sessions.size, reason: g.reason }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 10);

  const tokenHogs: CrossTokenGroup[] = [...tokMap.values()]
    .map((g) => ({ name: g.name, key: g.key, tokens: g.tokens, count: g.count, sessions: g.sessions.size }))
    .sort((a, b) => b.tokens - a.tokens)
    .slice(0, 10);

  heaviest.sort((a, b) => b.peakTokens - a.peakTokens);

  return {
    sessionCount,
    projectCount: projects.size,
    totalToolCalls,
    totalMs,
    totalResultTokens,
    slowest,
    failures,
    tokenHogs,
    heaviest: heaviest.slice(0, 10),
  };
}
