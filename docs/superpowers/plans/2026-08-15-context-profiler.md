# Context Profiler Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Node/TypeScript CLI that reads a Claude Code `.jsonl` transcript and reports (1) a per-turn context-growth timeline with spikes attributed to culprits, and (2) a "dead weight" report of context showing no evidence of use.

**Architecture:** Six focused units — `parser` normalizes the transcript into typed turns (each carrying measured context size + the content blocks that entered before it); `timeline`, `attributor`, and `deadweight` are pure analyses over that; `report` renders strings; `cli` discovers the transcript and wires it together. All analysis functions are pure and unit-tested with hand-crafted fixtures.

**Tech Stack:** Node ≥18, TypeScript, Vitest (test runner), tsx (dev runner). No runtime network dependency. Only `node:fs` / `node:path` at runtime.

## Global Constraints

- **Language:** TypeScript, strict mode. Target Node ≥18 (`"engines": { "node": ">=18" }`).
- **Runtime deps:** none beyond Node built-ins. Dev deps only: `typescript`, `vitest`, `tsx`, `@types/node`.
- **Context size formula (verbatim):** `contextTokens = input_tokens + cache_creation_input_tokens + cache_read_input_tokens`.
- **Token estimate (verbatim):** `estTokens = Math.round(chars / 4)`.
- **Every derived number is labeled `precise` or `est`** in output; measured deltas are exact, apportioned/char-based numbers are estimates.
- **Main chain only:** events with `isSidechain: true` are excluded from turns/timeline (counted in summary).
- **Relevant event types only:** `user`, `assistant`. All others are skipped by the parser.
- **The user runs all `npm` commands.** Plan steps state the command; do not run npm yourself — ask the user to run it and paste output.
- **Commit after every task.**

---

## File Structure

```
context-profiler/
  package.json            # scripts, bin, deps
  tsconfig.json           # strict TS → dist/
  vitest.config.ts        # test config
  src/
    types.ts              # all shared interfaces
    parser.ts             # parseLines / parseTranscript → ParsedSession
    timeline.ts           # buildTimeline → Timeline
    attributor.ts         # findSpikes → Spike[]
    deadweight.ts         # findDeadWeight → DeadWeightItem[]
    report.ts             # render* → strings
    cli.ts                # slugifyCwd / resolveTranscriptPath / main
  tests/
    fixtures/
      normal-growth.jsonl
      compaction.jsonl
      read-spike.jsonl
      redundant-reread.jsonl
      read-then-unreferenced.jsonl
    parser.test.ts
    timeline.test.ts
    attributor.test.ts
    deadweight.test.ts
    report.test.ts
    cli.test.ts
```

---

### Task 1: Project scaffold + types + parser

**Files:**
- Create: `package.json`, `tsconfig.json`, `vitest.config.ts`
- Create: `src/types.ts`, `src/parser.ts`
- Create: `tests/fixtures/normal-growth.jsonl`
- Test: `tests/parser.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces:
  - `parseLines(lines: string[], sessionName?: string): ParsedSession`
  - `parseTranscript(filePath: string): ParsedSession`
  - All types in `src/types.ts` (below), relied on by every later task.

- [ ] **Step 1: Create `package.json`**

```json
{
  "name": "context-profiler",
  "version": "0.1.0",
  "description": "Profile Claude Code session context growth and dead weight",
  "type": "module",
  "bin": { "context-profiler": "dist/cli.js" },
  "engines": { "node": ">=18" },
  "scripts": {
    "build": "tsc",
    "test": "vitest run",
    "test:watch": "vitest",
    "dev": "tsx src/cli.ts"
  },
  "devDependencies": {
    "@types/node": "^20.11.0",
    "tsx": "^4.7.0",
    "typescript": "^5.4.0",
    "vitest": "^1.4.0"
  }
}
```

- [ ] **Step 2: Create `tsconfig.json`**

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "outDir": "dist",
    "rootDir": "src",
    "strict": true,
    "declaration": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "forceConsistentCasingInFileNames": true
  },
  "include": ["src"]
}
```

- [ ] **Step 3: Create `vitest.config.ts`**

```typescript
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
  },
});
```

- [ ] **Step 4: Create `src/types.ts`**

```typescript
export interface TurnUsage {
  input: number;
  cacheCreation: number;
  cacheRead: number;
  output: number;
}

export interface ToolUseRef {
  id: string;
  name: string;
  input: Record<string, unknown>;
}

export interface ContentBlock {
  kind: "tool_result" | "user_text";
  toolName?: string;
  toolUseId?: string; // for tool_result: links to the originating tool_use
  label: string; // e.g. "Read server.log", "Bash \"npm test\"", "user message"
  chars: number;
  estTokens: number; // Math.round(chars / 4)
}

export interface AssistantTurn {
  index: number; // 0-based, main-chain assistant turns only
  contextTokens: number; // input + cacheCreation + cacheRead
  usage: TurnUsage;
  toolUses: ToolUseRef[];
  text: string; // concatenated text blocks
  enteringBlocks: ContentBlock[]; // content that entered context since the previous turn
}

export interface ParsedSession {
  sessionName: string;
  eventCount: number; // count of relevant (user/assistant) events
  turns: AssistantTurn[]; // main-chain assistant turns with usage
  sidechainTurnCount: number;
}
```

- [ ] **Step 5: Write the failing test `tests/parser.test.ts`**

```typescript
import { describe, it, expect } from "vitest";
import { parseLines } from "../src/parser.js";

function line(obj: unknown): string {
  return JSON.stringify(obj);
}

describe("parseLines", () => {
  it("builds main-chain turns with measured context size and entering blocks", () => {
    const lines = [
      line({ type: "user", message: { content: "explain this repo" } }),
      line({
        type: "assistant",
        isSidechain: false,
        message: {
          usage: { input_tokens: 100, cache_creation_input_tokens: 50, cache_read_input_tokens: 0, output_tokens: 10 },
          content: [
            { type: "text", text: "Reading it." },
            { type: "tool_use", id: "t1", name: "Read", input: { file_path: "/repo/server.log" } },
          ],
        },
      }),
      line({
        type: "user",
        message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "x".repeat(400) }] },
      }),
      line({
        type: "assistant",
        isSidechain: false,
        message: {
          usage: { input_tokens: 20, cache_creation_input_tokens: 0, cache_read_input_tokens: 200, output_tokens: 5 },
          content: [{ type: "text", text: "Done." }],
        },
      }),
    ];

    const s = parseLines(lines, "demo");

    expect(s.sessionName).toBe("demo");
    expect(s.turns).toHaveLength(2);
    expect(s.turns[0].contextTokens).toBe(150); // 100 + 50 + 0
    expect(s.turns[0].toolUses[0]).toMatchObject({ id: "t1", name: "Read" });
    expect(s.turns[1].contextTokens).toBe(220); // 20 + 0 + 200
    // the Read result entered context before turn index 1
    const blk = s.turns[1].enteringBlocks[0];
    expect(blk.kind).toBe("tool_result");
    expect(blk.toolName).toBe("Read");
    expect(blk.toolUseId).toBe("t1");
    expect(blk.label).toBe("Read server.log");
    expect(blk.estTokens).toBe(100); // 400 chars / 4
  });

  it("skips sidechain turns, malformed lines, and usage-less assistant turns", () => {
    const lines = [
      "not json",
      line({ type: "queue-operation" }),
      line({ type: "assistant", isSidechain: true, message: { usage: { input_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 1 }, content: [] } }),
      line({ type: "assistant", isSidechain: false, message: { content: [{ type: "text", text: "no usage" }] } }),
      line({ type: "assistant", isSidechain: false, message: { usage: { input_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 1 }, content: [] } }),
    ];
    const s = parseLines(lines);
    expect(s.turns).toHaveLength(1);
    expect(s.sidechainTurnCount).toBe(1);
  });
});
```

- [ ] **Step 6: Run the test to verify it fails**

Run: `npm test -- parser` (ask the user to run; expect: FAIL — cannot find `../src/parser.js`)

- [ ] **Step 7: Implement `src/parser.ts`**

```typescript
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import type { AssistantTurn, ContentBlock, ParsedSession, ToolUseRef, TurnUsage } from "./types.js";

const RELEVANT = new Set(["user", "assistant"]);

function estTokens(chars: number): number {
  return Math.round(chars / 4);
}

function labelFor(name: string | undefined, input: Record<string, unknown> | undefined): string {
  if (!name) return "tool result";
  if (input && typeof input.file_path === "string") return `${name} ${basename(input.file_path)}`;
  if (input && typeof input.command === "string") return `${name} "${String(input.command).slice(0, 40)}"`;
  return name;
}

export function parseLines(lines: string[], sessionName = "session"): ParsedSession {
  const turns: AssistantTurn[] = [];
  const toolById = new Map<string, { name: string; input: Record<string, unknown> }>();
  let pending: ContentBlock[] = [];
  let eventCount = 0;
  let sidechainTurnCount = 0;
  let index = 0;

  for (const raw of lines) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    let ev: any;
    try {
      ev = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!RELEVANT.has(ev?.type)) continue;
    eventCount++;
    const content = ev.message?.content;

    if (ev.type === "user") {
      if (typeof content === "string") {
        pending.push({ kind: "user_text", label: "user message", chars: content.length, estTokens: estTokens(content.length) });
      } else if (Array.isArray(content)) {
        for (const b of content) {
          if (b?.type === "tool_result") {
            const src = toolById.get(b.tool_use_id);
            const text = typeof b.content === "string" ? b.content : JSON.stringify(b.content ?? "");
            pending.push({
              kind: "tool_result",
              toolName: src?.name,
              toolUseId: b.tool_use_id,
              label: labelFor(src?.name, src?.input),
              chars: text.length,
              estTokens: estTokens(text.length),
            });
          } else if (b?.type === "text" && typeof b.text === "string") {
            pending.push({ kind: "user_text", label: "user message", chars: b.text.length, estTokens: estTokens(b.text.length) });
          }
        }
      }
      continue;
    }

    // assistant
    if (ev.isSidechain) {
      sidechainTurnCount++;
      continue;
    }
    const usage = ev.message?.usage;
    if (!usage) continue;

    const toolUses: ToolUseRef[] = [];
    let text = "";
    if (Array.isArray(content)) {
      for (const b of content) {
        if (b?.type === "tool_use") {
          const ref = { id: b.id, name: b.name, input: (b.input ?? {}) as Record<string, unknown> };
          toolUses.push(ref);
          toolById.set(b.id, { name: b.name, input: ref.input });
        } else if (b?.type === "text" && typeof b.text === "string") {
          text += b.text + "\n";
        }
      }
    }
    const u: TurnUsage = {
      input: usage.input_tokens ?? 0,
      cacheCreation: usage.cache_creation_input_tokens ?? 0,
      cacheRead: usage.cache_read_input_tokens ?? 0,
      output: usage.output_tokens ?? 0,
    };
    turns.push({
      index: index++,
      contextTokens: u.input + u.cacheCreation + u.cacheRead,
      usage: u,
      toolUses,
      text,
      enteringBlocks: pending,
    });
    pending = [];
  }

  return { sessionName, eventCount, turns, sidechainTurnCount };
}

export function parseTranscript(filePath: string): ParsedSession {
  const content = readFileSync(filePath, "utf8");
  const name = basename(filePath).replace(/\.jsonl$/, "");
  return parseLines(content.split("\n"), name);
}
```

- [ ] **Step 8: Create fixture `tests/fixtures/normal-growth.jsonl`** (used by later tasks)

```
{"type":"user","message":{"content":"start"}}
{"type":"assistant","isSidechain":false,"message":{"usage":{"input_tokens":10000,"cache_creation_input_tokens":2000,"cache_read_input_tokens":0,"output_tokens":50},"content":[{"type":"text","text":"ok"}]}}
{"type":"user","message":{"content":"next"}}
{"type":"assistant","isSidechain":false,"message":{"usage":{"input_tokens":500,"cache_creation_input_tokens":0,"cache_read_input_tokens":13000,"output_tokens":40},"content":[{"type":"text","text":"ok2"}]}}
{"type":"user","message":{"content":"next"}}
{"type":"assistant","isSidechain":false,"message":{"usage":{"input_tokens":600,"cache_creation_input_tokens":0,"cache_read_input_tokens":15000,"output_tokens":40},"content":[{"type":"text","text":"ok3"}]}}
```

- [ ] **Step 9: Run the test to verify it passes**

Run: `npm test -- parser` (ask the user; expect: PASS, 2 tests)

- [ ] **Step 10: Commit**

```bash
git add package.json tsconfig.json vitest.config.ts src/types.ts src/parser.ts tests/parser.test.ts tests/fixtures/normal-growth.jsonl
git commit -m "feat: transcript parser producing typed turns with entering blocks"
```

---

### Task 2: Timeline (growth series + compaction detection)

**Files:**
- Create: `src/timeline.ts`
- Test: `tests/timeline.test.ts`
- Create: `tests/fixtures/compaction.jsonl`

**Interfaces:**
- Consumes: `ParsedSession`, `AssistantTurn` from `src/types.ts`.
- Produces: `buildTimeline(session: ParsedSession): Timeline` where
  ```typescript
  interface Timeline {
    series: number[];              // contextTokens per turn, in order
    compactions: number[];         // turn indices where context dropped >20%
    peak: { turn: number; tokens: number };
    fixedOverhead: number;         // series[0] ?? 0
  }
  ```

- [ ] **Step 1: Add the `Timeline` interface to `src/types.ts`**

```typescript
export interface Timeline {
  series: number[];
  compactions: number[];
  peak: { turn: number; tokens: number };
  fixedOverhead: number;
}
```

- [ ] **Step 2: Write the failing test `tests/timeline.test.ts`**

```typescript
import { describe, it, expect } from "vitest";
import { parseTranscript } from "../src/parser.js";
import { buildTimeline } from "../src/timeline.js";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const fixture = (n: string) => join(here, "fixtures", n);

describe("buildTimeline", () => {
  it("computes the growth series, peak, and fixed overhead with no false compaction", () => {
    const t = buildTimeline(parseTranscript(fixture("normal-growth.jsonl")));
    expect(t.series).toEqual([12000, 13500, 15600]);
    expect(t.fixedOverhead).toBe(12000);
    expect(t.peak).toEqual({ turn: 2, tokens: 15600 });
    expect(t.compactions).toEqual([]);
  });

  it("detects a compaction as a >20% drop, not a spike", () => {
    const t = buildTimeline(parseTranscript(fixture("compaction.jsonl")));
    // series: 50000 -> 60000 -> 12000 -> 14000
    expect(t.compactions).toEqual([2]);
    expect(t.peak.tokens).toBe(60000);
  });
});
```

- [ ] **Step 3: Create fixture `tests/fixtures/compaction.jsonl`**

```
{"type":"assistant","isSidechain":false,"message":{"usage":{"input_tokens":50000,"cache_creation_input_tokens":0,"cache_read_input_tokens":0,"output_tokens":10},"content":[]}}
{"type":"assistant","isSidechain":false,"message":{"usage":{"input_tokens":0,"cache_creation_input_tokens":0,"cache_read_input_tokens":60000,"output_tokens":10},"content":[]}}
{"type":"assistant","isSidechain":false,"message":{"usage":{"input_tokens":12000,"cache_creation_input_tokens":0,"cache_read_input_tokens":0,"output_tokens":10},"content":[]}}
{"type":"assistant","isSidechain":false,"message":{"usage":{"input_tokens":0,"cache_creation_input_tokens":0,"cache_read_input_tokens":14000,"output_tokens":10},"content":[]}}
```

- [ ] **Step 4: Run the test to verify it fails**

Run: `npm test -- timeline` (ask the user; expect: FAIL — cannot find `../src/timeline.js`)

- [ ] **Step 5: Implement `src/timeline.ts`**

```typescript
import type { ParsedSession, Timeline } from "./types.js";

const DROP_RATIO = 0.8; // context below 80% of previous = compaction

export function buildTimeline(session: ParsedSession): Timeline {
  const series = session.turns.map((t) => t.contextTokens);
  const compactions: number[] = [];
  for (let i = 1; i < series.length; i++) {
    if (series[i] < series[i - 1] * DROP_RATIO) compactions.push(i);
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
```

- [ ] **Step 6: Run the test to verify it passes**

Run: `npm test -- timeline` (ask the user; expect: PASS, 2 tests)

- [ ] **Step 7: Commit**

```bash
git add src/types.ts src/timeline.ts tests/timeline.test.ts tests/fixtures/compaction.jsonl
git commit -m "feat: timeline series with peak and compaction detection"
```

---

### Task 3: Attributor (rank spikes → culprits)

**Files:**
- Create: `src/attributor.ts`
- Test: `tests/attributor.test.ts`
- Create: `tests/fixtures/read-spike.jsonl`

**Interfaces:**
- Consumes: `ParsedSession`, `AssistantTurn`, `ContentBlock` from `src/types.ts`.
- Produces: `findSpikes(session: ParsedSession, topN?: number): Spike[]` where
  ```typescript
  interface Spike {
    turn: number;              // turn index of the spike
    deltaTokens: number;       // exact measured jump vs previous turn
    culpritLabel: string;      // top entering block's label, or "unattributed"
    culpritEstTokens: number;  // estimated share of the delta for that block
    estimated: boolean;        // true if apportioned across >1 block
  }
  ```
  Default `topN = 5`. Sorted by `deltaTokens` descending. Only positive deltas included.

- [ ] **Step 1: Add the `Spike` interface to `src/types.ts`**

```typescript
export interface Spike {
  turn: number;
  deltaTokens: number;
  culpritLabel: string;
  culpritEstTokens: number;
  estimated: boolean;
}
```

- [ ] **Step 2: Write the failing test `tests/attributor.test.ts`**

```typescript
import { describe, it, expect } from "vitest";
import { parseTranscript } from "../src/parser.js";
import { findSpikes } from "../src/attributor.js";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const fixture = (n: string) => join(here, "fixtures", n);

describe("findSpikes", () => {
  it("ranks the big Read as the #1 culprit with the exact delta", () => {
    const spikes = findSpikes(parseTranscript(fixture("read-spike.jsonl")));
    expect(spikes[0].turn).toBe(1);
    expect(spikes[0].deltaTokens).toBe(40000); // exact, from usage
    expect(spikes[0].culpritLabel).toBe("Read server.log");
    expect(spikes[0].estimated).toBe(false); // single entering block
  });

  it("ignores compaction drops and respects topN", () => {
    const spikes = findSpikes(parseTranscript(fixture("compaction.jsonl")), 1);
    expect(spikes).toHaveLength(1);
    expect(spikes.every((s) => s.deltaTokens > 0)).toBe(true);
  });
});
```

- [ ] **Step 3: Create fixture `tests/fixtures/read-spike.jsonl`**

```
{"type":"assistant","isSidechain":false,"message":{"usage":{"input_tokens":10000,"cache_creation_input_tokens":0,"cache_read_input_tokens":0,"output_tokens":10},"content":[{"type":"tool_use","id":"r1","name":"Read","input":{"file_path":"/repo/server.log"}}]}}
{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"r1","content":"LOGLINE-BIGFILE"}]}}
{"type":"assistant","isSidechain":false,"message":{"usage":{"input_tokens":200,"cache_creation_input_tokens":39800,"cache_read_input_tokens":10000,"output_tokens":10},"content":[{"type":"text","text":"read it"}]}}
```

- [ ] **Step 4: Run the test to verify it fails**

Run: `npm test -- attributor` (ask the user; expect: FAIL — cannot find `../src/attributor.js`)

- [ ] **Step 5: Implement `src/attributor.ts`**

```typescript
import type { ParsedSession, Spike } from "./types.js";

export function findSpikes(session: ParsedSession, topN = 5): Spike[] {
  const turns = session.turns;
  const spikes: Spike[] = [];

  for (let i = 1; i < turns.length; i++) {
    const delta = turns[i].contextTokens - turns[i - 1].contextTokens;
    if (delta <= 0) continue;

    const blocks = [...turns[i].enteringBlocks].sort((a, b) => b.estTokens - a.estTokens);
    let culpritLabel = "unattributed";
    let culpritEstTokens = delta;
    let estimated = true;

    if (blocks.length > 0) {
      const totalEst = blocks.reduce((sum, b) => sum + b.estTokens, 0) || 1;
      const top = blocks[0];
      culpritLabel = top.label;
      culpritEstTokens = Math.round(delta * (top.estTokens / totalEst));
      estimated = blocks.length > 1;
    }

    spikes.push({ turn: i, deltaTokens: delta, culpritLabel, culpritEstTokens, estimated });
  }

  return spikes.sort((a, b) => b.deltaTokens - a.deltaTokens).slice(0, topN);
}
```

- [ ] **Step 6: Run the test to verify it passes**

Run: `npm test -- attributor` (ask the user; expect: PASS, 2 tests)

- [ ] **Step 7: Commit**

```bash
git add src/types.ts src/attributor.ts tests/attributor.test.ts tests/fixtures/read-spike.jsonl
git commit -m "feat: attribute context spikes to culprit tool results"
```

---

### Task 4: Dead weight (redundant re-reads + read-then-unreferenced)

**Files:**
- Create: `src/deadweight.ts`
- Test: `tests/deadweight.test.ts`
- Create: `tests/fixtures/redundant-reread.jsonl`, `tests/fixtures/read-then-unreferenced.jsonl`

**Interfaces:**
- Consumes: `ParsedSession`, `AssistantTurn`, `ToolUseRef`, `ContentBlock` from `src/types.ts`.
- Produces: `findDeadWeight(session: ParsedSession): DeadWeightItem[]` where
  ```typescript
  interface DeadWeightItem {
    kind: "redundant-reread" | "read-then-unreferenced";
    precise: boolean;      // true for redundant-reread, false for read-then-unreferenced
    label: string;         // file basename
    detail: string;        // human-readable explanation with turn numbers
    estTokens?: number;    // for read-then-unreferenced, the read result size
  }
  ```
  Mutation tools that count as "using" a file: `Edit`, `Write`, `MultiEdit`, `NotebookEdit`.

- [ ] **Step 1: Add the `DeadWeightItem` interface to `src/types.ts`**

```typescript
export interface DeadWeightItem {
  kind: "redundant-reread" | "read-then-unreferenced";
  precise: boolean;
  label: string;
  detail: string;
  estTokens?: number;
}
```

- [ ] **Step 2: Write the failing test `tests/deadweight.test.ts`**

```typescript
import { describe, it, expect } from "vitest";
import { parseTranscript } from "../src/parser.js";
import { findDeadWeight } from "../src/deadweight.js";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const fixture = (n: string) => join(here, "fixtures", n);

describe("findDeadWeight", () => {
  it("flags a file read 3x with no edit in between as a precise redundant re-read", () => {
    const items = findDeadWeight(parseTranscript(fixture("redundant-reread.jsonl")));
    const reread = items.find((i) => i.kind === "redundant-reread");
    expect(reread).toBeDefined();
    expect(reread!.precise).toBe(true);
    expect(reread!.label).toBe("config.ts");
    expect(reread!.detail).toContain("3×");
  });

  it("flags a read never referenced again (estimated) but NOT one later edited", () => {
    const items = findDeadWeight(parseTranscript(fixture("read-then-unreferenced.jsonl")));
    const flagged = items.filter((i) => i.kind === "read-then-unreferenced").map((i) => i.label);
    expect(flagged).toContain("orphan.log"); // read once, never mentioned again
    expect(flagged).not.toContain("edited.ts"); // read then Edited later => used
  });
});
```

- [ ] **Step 3: Create fixture `tests/fixtures/redundant-reread.jsonl`**

```
{"type":"assistant","isSidechain":false,"message":{"usage":{"input_tokens":100,"cache_creation_input_tokens":0,"cache_read_input_tokens":0,"output_tokens":5},"content":[{"type":"tool_use","id":"a","name":"Read","input":{"file_path":"/repo/config.ts"}}]}}
{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"a","content":"cfg"}]}}
{"type":"assistant","isSidechain":false,"message":{"usage":{"input_tokens":200,"cache_creation_input_tokens":0,"cache_read_input_tokens":100,"output_tokens":5},"content":[{"type":"tool_use","id":"b","name":"Read","input":{"file_path":"/repo/config.ts"}}]}}
{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"b","content":"cfg"}]}}
{"type":"assistant","isSidechain":false,"message":{"usage":{"input_tokens":300,"cache_creation_input_tokens":0,"cache_read_input_tokens":300,"output_tokens":5},"content":[{"type":"tool_use","id":"c","name":"Read","input":{"file_path":"/repo/config.ts"}}]}}
{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"c","content":"cfg"}]}}
{"type":"assistant","isSidechain":false,"message":{"usage":{"input_tokens":400,"cache_creation_input_tokens":0,"cache_read_input_tokens":600,"output_tokens":5},"content":[{"type":"text","text":"done"}]}}
```

- [ ] **Step 4: Create fixture `tests/fixtures/read-then-unreferenced.jsonl`**

```
{"type":"assistant","isSidechain":false,"message":{"usage":{"input_tokens":100,"cache_creation_input_tokens":0,"cache_read_input_tokens":0,"output_tokens":5},"content":[{"type":"tool_use","id":"o1","name":"Read","input":{"file_path":"/repo/orphan.log"}}]}}
{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"o1","content":"orphan contents that are long enough xxxx"}]}}
{"type":"assistant","isSidechain":false,"message":{"usage":{"input_tokens":100,"cache_creation_input_tokens":0,"cache_read_input_tokens":100,"output_tokens":5},"content":[{"type":"tool_use","id":"e1","name":"Read","input":{"file_path":"/repo/edited.ts"}}]}}
{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"e1","content":"source"}]}}
{"type":"assistant","isSidechain":false,"message":{"usage":{"input_tokens":100,"cache_creation_input_tokens":0,"cache_read_input_tokens":200,"output_tokens":5},"content":[{"type":"text","text":"unrelated reasoning with no filenames"}]}}
{"type":"assistant","isSidechain":false,"message":{"usage":{"input_tokens":100,"cache_creation_input_tokens":0,"cache_read_input_tokens":300,"output_tokens":5},"content":[{"type":"tool_use","id":"e2","name":"Edit","input":{"file_path":"/repo/edited.ts"}}]}}
{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"e2","content":"ok"}]}}
```

- [ ] **Step 5: Run the test to verify it fails**

Run: `npm test -- deadweight` (ask the user; expect: FAIL — cannot find `../src/deadweight.js`)

- [ ] **Step 6: Implement `src/deadweight.ts`**

```typescript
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
      items.push({
        kind: "redundant-reread",
        precise: true,
        label: basename(file),
        detail: `read ${turnsAsc.length}× at turns ${turnsAsc.join(", ")}, no edit in between`,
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
```

- [ ] **Step 7: Run the test to verify it passes**

Run: `npm test -- deadweight` (ask the user; expect: PASS, 2 tests)

- [ ] **Step 8: Commit**

```bash
git add src/types.ts src/deadweight.ts tests/deadweight.test.ts tests/fixtures/redundant-reread.jsonl tests/fixtures/read-then-unreferenced.jsonl
git commit -m "feat: dead-weight report (redundant re-reads + unreferenced reads)"
```

---

### Task 5: Report rendering

**Files:**
- Create: `src/report.ts`
- Test: `tests/report.test.ts`

**Interfaces:**
- Consumes: `ParsedSession`, `Timeline`, `Spike`, `DeadWeightItem`.
- Produces:
  - `formatTokens(n: number): string` — e.g. `118000 → "118k"`, `9700 → "9.7k"`, `800 → "800"`.
  - `renderSummary(session, timeline): string`
  - `renderSpikeTable(spikes: Spike[]): string`
  - `renderDeadWeight(items: DeadWeightItem[]): string`
  - `renderTimeline(timeline: Timeline): string` (chart; loosely tested)
  - `renderReport(session, timeline, spikes, items): string` (composition of all above)

- [ ] **Step 1: Write the failing test `tests/report.test.ts`**

```typescript
import { describe, it, expect } from "vitest";
import { formatTokens, renderSpikeTable, renderDeadWeight, renderSummary, renderReport } from "../src/report.js";
import { parseTranscript } from "../src/parser.js";
import { buildTimeline } from "../src/timeline.js";
import { findSpikes } from "../src/attributor.js";
import { findDeadWeight } from "../src/deadweight.js";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const fixture = (n: string) => join(here, "fixtures", n);

describe("formatTokens", () => {
  it("formats magnitudes", () => {
    expect(formatTokens(118000)).toBe("118k");
    expect(formatTokens(9700)).toBe("9.7k");
    expect(formatTokens(800)).toBe("800");
  });
});

describe("render blocks", () => {
  it("spike table shows delta and culprit, tagging estimated shares", () => {
    const spikes = findSpikes(parseTranscript(fixture("read-spike.jsonl")));
    const table = renderSpikeTable(spikes);
    expect(table).toContain("Read server.log");
    expect(table).toContain("+40k");
  });

  it("dead-weight block tags precise vs est", () => {
    const items = findDeadWeight(parseTranscript(fixture("redundant-reread.jsonl")));
    const block = renderDeadWeight(items);
    expect(block).toContain("precise");
    expect(block).toContain("config.ts");
  });

  it("summary reports peak and fixed overhead", () => {
    const s = parseTranscript(fixture("compaction.jsonl"));
    const summary = renderSummary(s, buildTimeline(s));
    expect(summary).toContain("Peak context");
    expect(summary).toContain("60k");
    expect(summary).toContain("Compactions");
  });

  it("renderReport composes all sections without throwing on empty input", () => {
    const s = parseTranscript(fixture("normal-growth.jsonl"));
    const tl = buildTimeline(s);
    const out = renderReport(s, tl, findSpikes(s), findDeadWeight(s));
    expect(out).toContain("Context growth");
    expect(out).toContain("Summary");
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm test -- report` (ask the user; expect: FAIL — cannot find `../src/report.js`)

- [ ] **Step 3: Implement `src/report.ts`**

```typescript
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
      `  ${String(i + 1).padEnd(2)} t${String(s.turn).padEnd(4)} +${formatTokens(s.deltaTokens).padStart(7)}   ${s.culpritLabel}${tag}`,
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
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npm test -- report` (ask the user; expect: PASS, all tests)

- [ ] **Step 5: Commit**

```bash
git add src/report.ts tests/report.test.ts
git commit -m "feat: render timeline, spike table, dead-weight, and summary"
```

---

### Task 6: CLI (discovery + arg parsing + wiring)

**Files:**
- Create: `src/cli.ts`
- Test: `tests/cli.test.ts`

**Interfaces:**
- Consumes: `parseTranscript`, `buildTimeline`, `findSpikes`, `findDeadWeight`, `renderReport`.
- Produces:
  - `slugifyCwd(cwd: string): string` — `/Users/x/Projects/context-profiler` → `-Users-x-Projects-context-profiler` (every non-alphanumeric char → `-`).
  - `resolveTranscriptPath(opts: CliOptions, projectsDir: string, cwd: string): string` — precedence: explicit `opts.path` → `--latest` (newest `.jsonl` under any project dir) → discovery from `cwd` slug. Throws `Error` with a clear message when nothing is found.
  - `parseArgs(argv: string[]): CliOptions` where `interface CliOptions { path?: string; latest: boolean; top: number }` (default `top: 5`).
  - `main(argv: string[]): void` — resolves, parses, renders, prints via `console.log`; on error prints message to `console.error` and sets `process.exitCode = 1`.
  - Shebang `#!/usr/bin/env node` as the first line (so `dist/cli.js` is executable).

- [ ] **Step 1: Write the failing test `tests/cli.test.ts`**

```typescript
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { slugifyCwd, resolveTranscriptPath, parseArgs } from "../src/cli.js";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("slugifyCwd", () => {
  it("maps a path to a Claude projects slug", () => {
    expect(slugifyCwd("/Users/x/Projects/context-profiler")).toBe("-Users-x-Projects-context-profiler");
  });
});

describe("parseArgs", () => {
  it("parses positional path, --latest and --top", () => {
    expect(parseArgs(["/a/b.jsonl"])).toMatchObject({ path: "/a/b.jsonl", latest: false, top: 5 });
    expect(parseArgs(["--latest", "--top", "10"])).toMatchObject({ latest: true, top: 10 });
  });
});

describe("resolveTranscriptPath", () => {
  let projects: string;
  beforeAll(() => {
    projects = mkdtempSync(join(tmpdir(), "cp-"));
    const dir = join(projects, "-tmp-proj");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "old.jsonl"), "{}");
    writeFileSync(join(dir, "new.jsonl"), "{}");
    // make new.jsonl newer
    const older = new Date(Date.now() - 100000);
    utimesSync(join(dir, "old.jsonl"), older, older);
  });
  afterAll(() => rmSync(projects, { recursive: true, force: true }));

  it("prefers an explicit path", () => {
    expect(resolveTranscriptPath({ path: "/explicit.jsonl", latest: false, top: 5 }, projects, "/tmp/proj")).toBe("/explicit.jsonl");
  });

  it("discovers the newest transcript for the cwd slug", () => {
    const p = resolveTranscriptPath({ latest: false, top: 5 }, projects, "/tmp/proj");
    expect(p.endsWith("new.jsonl")).toBe(true);
  });

  it("throws a clear error when nothing is found", () => {
    expect(() => resolveTranscriptPath({ latest: false, top: 5 }, projects, "/no/such/proj")).toThrow(/no transcript/i);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm test -- cli` (ask the user; expect: FAIL — cannot find `../src/cli.js`)

- [ ] **Step 3: Implement `src/cli.ts`**

```typescript
#!/usr/bin/env node
import { existsSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseTranscript } from "./parser.js";
import { buildTimeline } from "./timeline.js";
import { findSpikes } from "./attributor.js";
import { findDeadWeight } from "./deadweight.js";
import { renderReport } from "./report.js";

export interface CliOptions {
  path?: string;
  latest: boolean;
  top: number;
}

export function slugifyCwd(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9]/g, "-");
}

export function parseArgs(argv: string[]): CliOptions {
  const opts: CliOptions = { latest: false, top: 5 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--latest") opts.latest = true;
    else if (a === "--top") opts.top = Math.max(1, parseInt(argv[++i] ?? "5", 10) || 5);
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
    const path = resolveTranscriptPath(opts, projectsDir, process.cwd());
    const session = parseTranscript(path);
    const tl = buildTimeline(session);
    const spikes = findSpikes(session, opts.top);
    const dead = findDeadWeight(session);
    console.log(renderReport(session, tl, spikes, dead));
  } catch (err) {
    console.error(`context-profiler: ${(err as Error).message}`);
    process.exitCode = 1;
  }
}

// Run when invoked directly (via bin or `tsx src/cli.ts`).
const invokedDirectly = process.argv[1] && (process.argv[1].endsWith("cli.ts") || process.argv[1].endsWith("cli.js"));
if (invokedDirectly) main(process.argv.slice(2));
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npm test -- cli` (ask the user; expect: PASS, all tests)

- [ ] **Step 5: Full run against a real transcript (manual smoke test)**

Ask the user to run the whole suite plus a live run:

```bash
npm test
```

```bash
npm run dev -- --latest
```

Expected: the full report prints for the newest session (header, growth chart, spike table, dead-weight, summary). If it throws, that's a bug to fix before committing.

- [ ] **Step 6: Commit**

```bash
git add src/cli.ts tests/cli.test.ts
git commit -m "feat: CLI with session discovery, arg parsing, and report wiring"
```

---

### Task 7: README + build verification

**Files:**
- Create: `README.md`
- Modify: none

**Interfaces:**
- Consumes: the finished CLI. Produces: user-facing docs.

- [ ] **Step 1: Create `README.md`**

```markdown
# context-profiler

Profile a Claude Code session transcript: see where your context grew, what caused
each spike, and what you're carrying that shows no evidence of use.

## Usage

    npx context-profiler                    # newest session for the current directory
    npx context-profiler <path/to.jsonl>    # a specific transcript
    npx context-profiler --latest           # newest session across all projects
    npx context-profiler --top 10           # show top N spikes (default 5)

## What it reports

- **Context growth timeline** — measured per-turn context size (from the API `usage`
  block: `input + cache_creation + cache_read`). Exact, not estimated.
- **Biggest spikes** — each jump attributed to the tool result that caused it. The
  total jump is exact; the per-culprit share is a `chars/4` estimate (labeled `est`).
- **Dead weight** — redundant re-reads (`precise`) and files read then never
  referenced again (`est`).

Transcripts live in `~/.claude/projects/<slug>/*.jsonl`. Sidechain (subagent) turns
are excluded from the timeline and counted separately.

## Development

    npm install
    npm test
    npm run build
```

- [ ] **Step 2: Verify the build compiles**

Ask the user to run:

```bash
npm run build
```

Expected: `tsc` completes with no errors; `dist/cli.js` exists with the shebang line.

- [ ] **Step 3: Commit**

```bash
git add README.md
git commit -m "docs: add README with usage and reporting overview"
```

---

## Self-Review Notes

- **Spec coverage:** context formula → Task 1/2; measured growth + compaction → Task 2; spike attribution with exact delta + estimated share → Task 3; redundant re-reads (precise) + read-then-unreferenced (est) → Task 4; three output blocks + labels → Task 5; discovery/args/`--top`/`--latest` → Task 6; edge cases (malformed lines, missing usage, sidechains, no transcript) → Tasks 1 & 6; TDD fixtures for all five spec scenarios → Tasks 1–4.
- **Out of scope confirmed absent:** no HTML, no watch TUI, no cross-session aggregation, no tokenizer dep, no tools-never-invoked, no `--include-sidechains`.
- **Type consistency:** `ParsedSession`, `AssistantTurn`, `ContentBlock`, `Timeline`, `Spike`, `DeadWeightItem` defined once in `src/types.ts`; function names (`parseLines`, `parseTranscript`, `buildTimeline`, `findSpikes`, `findDeadWeight`, `renderReport`, `resolveTranscriptPath`) referenced consistently across tasks.
