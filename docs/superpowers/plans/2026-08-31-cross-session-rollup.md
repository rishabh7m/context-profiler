# Cross-Session Rollup Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a `--all` mode that scans every transcript in `~/.claude/projects`, rolls up slowest operations, most frequent failures, and biggest token consumers across all sessions (each with an "in N sessions" count), plus a heaviest-sessions leaderboard.

**Architecture:** A new `crosssession.ts` discovers all transcripts and aggregates each session's `ToolCall` records (reusing the parser) into a `CrossSessionReport`. `report.ts` renders it; `cli.ts` runs it when `--all` is set. Reuses `parseTranscript`, `buildTimeline`, `formatTokens`.

**Tech Stack:** Node ≥18, TypeScript strict, Vitest. No runtime deps beyond Node built-ins.

## Global Constraints

- **`--all` scans every project** under `~/.claude/projects`; parses sequentially (one file at a time); skips unreadable/malformed files and empty sessions.
- **Grouping key** for failures/tokens is `` `${name}::${key}` `` (same `toolKey` identity as the single-session insights). Slowest groups by tool `name`, with nested targets by `key`.
- **"in N sessions" / "across N sessions"** = the number of distinct sessions a group appears in (tracked via a per-session numeric id `Set`).
- **Only `durationMs != null` calls** count toward time rollups; **only `isError`** toward failures; **only `resultEstTokens > 0`** toward token consumers. Every call counts toward `totalToolCalls` and `totalResultTokens`.
- **Caps:** slowest top 8 (top-3 targets each); failures top 10; tokenHogs top 10; heaviest top 10.
- **`--all` ignores a positional path** and takes precedence.
- No runtime deps beyond Node built-ins. TypeScript strict.
- **The user runs all `npm` commands.** Subagents MAY run `npx vitest`/`npx tsc` but NOT any `npm` command.
- **Commit after every task.**

---

### Task 1: Cross-session discovery + aggregation

**Files:**
- Modify: `src/types.ts`
- Create: `src/crosssession.ts`
- Test: `tests/crosssession.test.ts`

**Interfaces:**
- Produces: `CrossToolRollup`, `CrossFailureGroup`, `CrossTokenGroup`, `SessionSummary`, `CrossSessionReport` types; `findAllTranscripts(projectsDir: string): string[]`; `aggregateSessions(paths: string[]): CrossSessionReport`.

- [ ] **Step 1: Add types to `src/types.ts`** (append):

```typescript
export interface CrossToolRollup {
  name: string;
  totalMs: number;
  count: number;
  sessions: number;
  topTargets: { key: string; totalMs: number; count: number }[];
}

export interface CrossFailureGroup {
  name: string;
  key: string;
  count: number;
  sessions: number;
  reason: string;
}

export interface CrossTokenGroup {
  name: string;
  key: string;
  tokens: number;
  count: number;
  sessions: number;
}

export interface SessionSummary {
  path: string;
  peakTokens: number;
  turns: number;
}

export interface CrossSessionReport {
  sessionCount: number;
  projectCount: number;
  totalToolCalls: number;
  totalMs: number;
  totalResultTokens: number;
  slowest: CrossToolRollup[];
  failures: CrossFailureGroup[];
  tokenHogs: CrossTokenGroup[];
  heaviest: SessionSummary[];
}
```

- [ ] **Step 2: Write the failing test `tests/crosssession.test.ts`**

```typescript
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { findAllTranscripts, aggregateSessions } from "../src/crosssession.js";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

function sessionLines(cmd: string, ctxTokens: number, start: string, end: string, error: boolean): string {
  return [
    JSON.stringify({ type: "assistant", isSidechain: false, timestamp: start, message: { usage: { input_tokens: ctxTokens, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 5 }, content: [{ type: "tool_use", id: "x1", name: "Bash", input: { command: cmd } }] } }),
    JSON.stringify({ type: "user", timestamp: end, message: { content: [{ type: "tool_result", tool_use_id: "x1", ...(error ? { is_error: true } : {}), content: error ? "exit 1" : "ok" }] } }),
  ].join("\n");
}

describe("findAllTranscripts", () => {
  let root: string;
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "cp-all-"));
    mkdirSync(join(root, "projA"));
    mkdirSync(join(root, "projB"));
    writeFileSync(join(root, "projA", "a.jsonl"), "{}");
    writeFileSync(join(root, "projB", "b.jsonl"), "{}");
    writeFileSync(join(root, "projB", "notes.txt"), "ignore me");
    writeFileSync(join(root, "loose.txt"), "ignore me");
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("returns every .jsonl across project subdirs, ignoring other files", () => {
    const found = findAllTranscripts(root).sort();
    expect(found).toHaveLength(2);
    expect(found[0].endsWith("a.jsonl")).toBe(true);
    expect(found[1].endsWith("b.jsonl")).toBe(true);
  });

  it("returns [] for a missing dir", () => {
    expect(findAllTranscripts(join(root, "nope"))).toEqual([]);
  });
});

describe("aggregateSessions", () => {
  let root: string;
  let paths: string[];
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "cp-agg-"));
    mkdirSync(join(root, "projA"));
    mkdirSync(join(root, "projB"));
    const pA = join(root, "projA", "a.jsonl");
    const pB = join(root, "projB", "b.jsonl");
    // Session A: npm test that FAILS, peak 1000, 10s
    writeFileSync(pA, sessionLines("npm test", 1000, "2026-08-31T10:00:00.000Z", "2026-08-31T10:00:10.000Z", true));
    // Session B: npm test that passes, peak 5000, 4s
    writeFileSync(pB, sessionLines("npm test", 5000, "2026-08-31T11:00:00.000Z", "2026-08-31T11:00:04.000Z", false));
    paths = [pA, pB];
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("aggregates tool calls across sessions with distinct-session counts", () => {
    const rep = aggregateSessions(paths);
    expect(rep.sessionCount).toBe(2);
    expect(rep.projectCount).toBe(2);
    expect(rep.totalToolCalls).toBe(2);
    const bash = rep.slowest.find((s) => s.name === "Bash")!;
    expect(bash.sessions).toBe(2);
    expect(bash.totalMs).toBe(14000); // 10000 + 4000
    expect(bash.topTargets[0]).toMatchObject({ key: "npm test", count: 2 });
    expect(rep.failures[0]).toMatchObject({ name: "Bash", key: "npm test", count: 1, sessions: 1, reason: "exit 1" });
    expect(rep.heaviest[0].peakTokens).toBe(5000); // sorted desc
    expect(rep.heaviest[1].peakTokens).toBe(1000);
  });

  it("skips unreadable paths without throwing", () => {
    const rep = aggregateSessions([join(root, "does-not-exist.jsonl"), ...paths]);
    expect(rep.sessionCount).toBe(2);
  });
});
```

- [ ] **Step 3: Run the test to verify it fails**

Run: `npx vitest run tests/crosssession.test.ts`
Expected: FAIL — `crosssession.js` missing.

- [ ] **Step 4: Create `src/crosssession.ts`**

```typescript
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
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `npx vitest run tests/crosssession.test.ts`
Expected: PASS. Then `npx tsc --noEmit` (clean) and `npx vitest run` (all green).

- [ ] **Step 6: Commit**

```bash
git add src/types.ts src/crosssession.ts tests/crosssession.test.ts
git commit -m "feat: cross-session discovery and aggregation of tool-call insights"
```

---

### Task 2: Render the rollup and add the `--all` CLI mode

**Files:**
- Modify: `src/report.ts`
- Modify: `src/cli.ts`
- Test: `tests/report.test.ts`, `tests/cli.test.ts`

**Interfaces:**
- Produces: `renderCrossSession(report: CrossSessionReport): string`; `CliOptions.all: boolean`; `parseArgs` recognizes `--all`; `main` runs the cross-session path when `all` is set.

- [ ] **Step 1: Write the failing tests**

Add to `tests/report.test.ts` (imports + test):

```typescript
import { renderCrossSession } from "../src/report.js";
import type { CrossSessionReport } from "../src/types.js";

describe("cross-session rendering", () => {
  it("renders the header, three rankings with session counts, and the heaviest leaderboard", () => {
    const report: CrossSessionReport = {
      sessionCount: 2,
      projectCount: 2,
      totalToolCalls: 2,
      totalMs: 14000,
      totalResultTokens: 3,
      slowest: [{ name: "Bash", totalMs: 14000, count: 2, sessions: 2, topTargets: [{ key: "npm test", totalMs: 14000, count: 2 }] }],
      failures: [{ name: "Bash", key: "npm test", count: 1, sessions: 1, reason: "exit 1" }],
      tokenHogs: [{ name: "Bash", key: "npm test", tokens: 3, count: 2, sessions: 2 }],
      heaviest: [{ path: "/root/projB/b.jsonl", peakTokens: 5000, turns: 1 }],
    };
    const out = renderCrossSession(report);
    expect(out).toContain("Across 2 sessions · 2 projects");
    expect(out).toContain("Slowest operations (all sessions)");
    expect(out).toContain("in 2 sessions");
    expect(out).toContain("Most frequent failures (all sessions)");
    expect(out).toContain("across 1 sessions");
    expect(out).toContain("Heaviest sessions");
    expect(out).toContain("b.jsonl");
  });
});
```

Add to `tests/cli.test.ts` (inside the existing `describe("parseArgs", ...)`):

```typescript
  it("parses --all", () => {
    expect(parseArgs(["--all"]).all).toBe(true);
    expect(parseArgs([]).all).toBe(false);
  });
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/report.test.ts tests/cli.test.ts`
Expected: FAIL — `renderCrossSession` missing; `all` undefined.

- [ ] **Step 3: Update `src/report.ts`**

Update the imports at the top — add `homedir` and the `CrossSessionReport` type:

```typescript
import { homedir } from "node:os";
import type { CategoryBreakdown, CrossSessionReport, DeadWeightItem, Insights, ParsedSession, Spike, Timeline, WindowBreakdown } from "./types.js";
```

Add these helpers and `renderCrossSession` (place after `renderInsights`):

```typescript
function formatDurationLong(ms: number): string {
  const totalSec = Math.round(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.round((totalSec % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m`;
  return `${totalSec}s`;
}

function homeRelative(p: string): string {
  const home = homedir();
  return p.startsWith(home) ? "~" + p.slice(home.length) : p;
}

export function renderCrossSession(r: CrossSessionReport): string {
  const lines: string[] = [
    `Across ${r.sessionCount} sessions · ${r.projectCount} projects · ${r.totalToolCalls} tool calls · ${formatDurationLong(r.totalMs)} tool time · ~${formatTokens(r.totalResultTokens)} tool-result tokens`,
    "",
    "Slowest operations (all sessions)",
  ];
  if (r.slowest.length === 0) lines.push("  (none)");
  for (const s of r.slowest) {
    lines.push(`  ${s.name.padEnd(8)} ${formatDurationLong(s.totalMs)} · ${s.count} calls · in ${s.sessions} sessions`);
    for (const t of s.topTargets) lines.push(`    └ ${t.key}   ${formatDurationLong(t.totalMs)} · ${t.count}×`);
  }
  lines.push("", "Most frequent failures (all sessions)");
  if (r.failures.length === 0) lines.push("  (none)");
  for (const f of r.failures) {
    const reason = f.reason ? `  "${f.reason}"` : "";
    lines.push(`  ${f.name.padEnd(6)} ${f.key}   ${f.count}× across ${f.sessions} sessions${reason}`);
  }
  lines.push("", "Biggest token consumers (all sessions)");
  if (r.tokenHogs.length === 0) lines.push("  (none)");
  for (const g of r.tokenHogs) {
    lines.push(`  ${g.name.padEnd(6)} ${g.key}   ${formatTokens(g.tokens)} · in ${g.sessions} sessions`);
  }
  lines.push("", "Heaviest sessions (drill in: context-profiler <path>)");
  if (r.heaviest.length === 0) lines.push("  (none)");
  r.heaviest.forEach((h, i) => {
    lines.push(`  ${String(i + 1).padStart(2)}. ${formatTokens(h.peakTokens).padStart(6)} peak · ${String(h.turns).padStart(4)} turns   ${homeRelative(h.path)}`);
  });
  return lines.join("\n");
}
```

- [ ] **Step 4: Update `src/cli.ts`**

Add imports:

```typescript
import { findAllTranscripts, aggregateSessions } from "./crosssession.js";
import { renderReport, renderCrossSession } from "./report.js";
```

(Replace the existing `import { renderReport } from "./report.js";` line with the combined one above.)

Add `all` to `CliOptions` and its default:

```typescript
export interface CliOptions {
  path?: string;
  latest: boolean;
  all: boolean;
  top: number;
}
```

```typescript
  const opts: CliOptions = { latest: false, all: false, top: 5 };
```

Recognize `--all` in `parseArgs` (add before the `--top` branch):

```typescript
    if (a === "--latest") opts.latest = true;
    else if (a === "--all") opts.all = true;
    else if (a === "--top") {
```

Add the cross-session branch at the top of the `try` block in `main`:

```typescript
  try {
    if (opts.all) {
      const paths = findAllTranscripts(projectsDir);
      if (paths.length === 0) throw new Error("no transcripts found in ~/.claude/projects");
      console.log(renderCrossSession(aggregateSessions(paths)));
      return;
    }
    const path = resolveTranscriptPath(opts, projectsDir, process.cwd());
```

(The rest of the single-session body stays unchanged.)

- [ ] **Step 5: Run the tests to verify they pass**

Run: `npx vitest run tests/report.test.ts tests/cli.test.ts`
Expected: PASS. Then `npx tsc --noEmit` (clean) and `npx vitest run` (all green).

- [ ] **Step 6: Commit**

```bash
git add src/report.ts src/cli.ts tests/report.test.ts tests/cli.test.ts
git commit -m "feat: --all cross-session rollup output and CLI mode"
```

---

### Task 3: README + build/smoke verification

**Files:**
- Modify: `README.md`

- [ ] **Step 1: Add a `--all` usage line and a section bullet to `README.md`**

Under the usage examples, add:

```markdown
    npx context-profiler --all              # roll up insights across ALL your sessions
```

Under "What it reports", add:

```markdown
- **Cross-session rollup (`--all`)** — scans every transcript in `~/.claude/projects`
  and rolls up the insights across your whole history: slowest operations, most
  frequent failures, and biggest token consumers (each with an "in N sessions" count
  so pervasive problems stand out), plus a **heaviest sessions** leaderboard with
  copy-pasteable paths to drill into the worst offenders.
```

- [ ] **Step 2: Commit**

```bash
git add README.md
git commit -m "docs: document the --all cross-session rollup"
```

- [ ] **Step 3: Build + smoke (the user runs these)**

```bash
npm run build
```
Expected: `tsc` compiles cleanly.

```bash
npm run dev -- --all
```
Expected: after a few seconds, the cross-session rollup prints — totals header, the three all-sessions rankings, and the heaviest-sessions leaderboard.

---

## Self-Review Notes

- **Spec coverage:** discovery → `findAllTranscripts` (Task 1); aggregation with distinct-session counts + skip empty/unreadable → `aggregateSessions` (Task 1); rendering with "in/across N sessions" + heaviest leaderboard + home-relative paths → `renderCrossSession` (Task 2); `--all` precedence + no-transcripts error → cli (Task 2); README → Task 3. Every spec section maps to a task.
- **Placeholder scan:** none — concrete code and commands throughout.
- **Type consistency:** `CrossToolRollup`/`CrossFailureGroup`/`CrossTokenGroup`/`SessionSummary`/`CrossSessionReport` defined in Task 1 and consumed by `crosssession.ts`, `report.ts`, and the tests; `renderCrossSession` and `aggregateSessions`/`findAllTranscripts` signatures match across cli/tests; `CliOptions.all` added and defaulted; `renderReport` signature unchanged (cross-session is a separate path).
