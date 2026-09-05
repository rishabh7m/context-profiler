#!/usr/bin/env node
import { existsSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseTranscript } from "./parser.js";
import { buildTimeline } from "./timeline.js";
import { findSpikes } from "./attributor.js";
import { findDeadWeight } from "./deadweight.js";
import { computeCategoryBreakdown } from "./categories.js";
import { computeWindowBreakdown } from "./windowbreakdown.js";
import { computeInsights } from "./insights.js";
import { findAllTranscripts, aggregateSessions } from "./crosssession.js";
import { renderReport, renderCrossSession } from "./report.js";

export interface CliOptions {
  path?: string;
  latest: boolean;
  all: boolean;
  top: number;
}

export function slugifyCwd(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9]/g, "-");
}

export function parseArgs(argv: string[]): CliOptions {
  const opts: CliOptions = { latest: false, all: false, top: 5 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--latest") opts.latest = true;
    else if (a === "--all") opts.all = true;
    else if (a === "--top") {
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        i++;
        const n = parseInt(next, 10);
        opts.top = Number.isNaN(n) ? 5 : Math.max(1, n);
      }
      // missing value or a following flag: leave default top=5, don't consume the next token
    }
    else if (!a.startsWith("--")) opts.path = a;
  }
  return opts;
}

function newestJsonlIn(dir: string): { path: string; mtime: number } | undefined {
  if (!existsSync(dir)) return undefined;
  let best: { path: string; mtime: number } | undefined;
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".jsonl")) continue;
    const full = join(dir, name);
    const mtime = statSync(full).mtimeMs;
    if (!best || mtime > best.mtime) best = { path: full, mtime };
  }
  return best;
}

export function resolveTranscriptPath(opts: CliOptions, projectsDir: string, cwd: string): string {
  if (opts.path) return opts.path;

  if (opts.latest) {
    let best: { path: string; mtime: number } | undefined;
    if (existsSync(projectsDir)) {
      for (const proj of readdirSync(projectsDir)) {
        const cand = newestJsonlIn(join(projectsDir, proj));
        if (cand && (!best || cand.mtime > best.mtime)) best = cand;
      }
    }
    if (!best) throw new Error("no transcript found across projects");
    return best.path;
  }

  const cand = newestJsonlIn(join(projectsDir, slugifyCwd(cwd)));
  if (!cand) {
    throw new Error(
      `no transcript found for this directory. Pass a path explicitly, e.g. context-profiler <path/to.jsonl>, or use --latest.`,
    );
  }
  return cand.path;
}

export function main(argv: string[]): void {
  const opts = parseArgs(argv);
  const projectsDir = join(homedir(), ".claude", "projects");
  try {
    if (opts.all) {
      const paths = findAllTranscripts(projectsDir);
      if (paths.length === 0) throw new Error("no transcripts found in ~/.claude/projects");
      console.log(renderCrossSession(aggregateSessions(paths)));
      return;
    }
    const path = resolveTranscriptPath(opts, projectsDir, process.cwd());
    const session = parseTranscript(path);
    const tl = buildTimeline(session);
    const window = computeWindowBreakdown(session, tl);
    const insights = computeInsights(session);
    const spikes = findSpikes(session, opts.top);
    const breakdown = computeCategoryBreakdown(session);
    const dead = findDeadWeight(session);
    console.log(renderReport(session, tl, window, insights, spikes, breakdown, dead));
  } catch (err) {
    console.error(`context-profiler: ${(err as Error).message}`);
    process.exitCode = 1;
  }
}

// Run when invoked directly (via bin or `tsx src/cli.ts`).
const invokedDirectly = process.argv[1] && (process.argv[1].endsWith("cli.ts") || process.argv[1].endsWith("cli.js"));
if (invokedDirectly) main(process.argv.slice(2));
