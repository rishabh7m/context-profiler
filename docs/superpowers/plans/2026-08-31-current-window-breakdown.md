# Current Window Breakdown Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a "Current context window" report section — the last turn's window composition by category, anchored to the measured window total, with a "System & tools" baseline row — answering "what's in my context window right now."

**Architecture:** A new `windowbreakdown.ts` sums the categorized `enteringBlocks` still live in the window (from the most recent compaction to the last turn) and puts the residual `measured − content` into a baseline row. `report.ts` renders it after the timeline; `cli.ts` wires it in. Reuses `Category`, `Timeline.compactions`, and the existing block categories.

**Tech Stack:** Node ≥18, TypeScript strict, Vitest. No runtime deps beyond Node built-ins.

## Global Constraints

- **Window total is measured:** `windowTokens = contextTokens[last]`. Content rows are `chars/4` estimates; the section is labeled `est`; the total is measured.
- **Segment start = the most recent compaction turn ≤ target, else 0** (from `Timeline.compactions`). Sum every `enteringBlock.estTokens` by category from segment start through the last turn, **including `model_output` blocks**.
- **Baseline row "System & tools"** = `max(0, windowTokens − summedContent)`; note "system prompt + tool schemas".
- **Over-estimate guard:** if `summedContent > windowTokens`, scale content by `windowTokens / summedContent` and set baseline to 0, so rows sum to `windowTokens`.
- **Empty session → `computeWindowBreakdown` returns `null`; the section is omitted.**
- **Zero-token rows dropped; rows sorted descending by tokens.**
- **`estTokens = Math.round(chars/4)`.** No runtime deps beyond Node built-ins. strict TS.
- **The user runs all `npm` commands.** Subagents MAY run `npx vitest`/`npx tsc` but NOT any `npm` command.
- **Commit after every task.**

---

### Task 1: Window breakdown module

**Files:**
- Modify: `src/types.ts`
- Create: `src/windowbreakdown.ts`
- Test: `tests/windowbreakdown.test.ts`

**Interfaces:**
- Consumes: `ParsedSession`, `AssistantTurn`, `ContentBlock`, `Category`, `Timeline`.
- Produces: `interface WindowBreakdownRow { label: string; tokens: number; pct: number; note: string }`, `interface WindowBreakdown { turn: number; windowTokens: number; rows: WindowBreakdownRow[] }`, `computeWindowBreakdown(session: ParsedSession, timeline: Timeline): WindowBreakdown | null`.

- [ ] **Step 1: Add types to `src/types.ts`** (append at the end):

```typescript
export interface WindowBreakdownRow {
  label: string;
  tokens: number;
  pct: number;
  note: string;
}

export interface WindowBreakdown {
  turn: number;
  windowTokens: number;
  rows: WindowBreakdownRow[];
}
```

- [ ] **Step 2: Write the failing test `tests/windowbreakdown.test.ts`**

```typescript
import { describe, it, expect } from "vitest";
import { computeWindowBreakdown } from "../src/windowbreakdown.js";
import type { AssistantTurn, Category, ContentBlock, ParsedSession, Timeline } from "../src/types.js";

function block(category: Category, estTokens: number): ContentBlock {
  return { kind: "tool_result", category, label: "", chars: estTokens * 4, estTokens };
}

function turn(index: number, contextTokens: number, enteringBlocks: ContentBlock[]): AssistantTurn {
  return {
    index,
    contextTokens,
    usage: { input: 0, cacheCreation: 0, cacheRead: 0, output: 0 },
    toolUses: [],
    text: "",
    enteringBlocks,
  };
}

function session(turns: AssistantTurn[]): ParsedSession {
  return { sessionName: "s", eventCount: 0, sidechainTurnCount: 0, turns };
}

function timeline(series: number[], compactions: number[]): Timeline {
  const peakTokens = Math.max(0, ...series);
  return { series, compactions, peak: { turn: 0, tokens: peakTokens }, fixedOverhead: series[0] ?? 0 };
}

describe("computeWindowBreakdown", () => {
  it("sums live content and puts the remainder in a System & tools row that makes it total the measured window", () => {
    const s = session([
      turn(0, 20000, [block("Conversation", 500)]),
      turn(1, 30000, [block("Ingestion", 4000), block("Reasoning", 2000)]),
    ]);
    const wb = computeWindowBreakdown(s, timeline([20000, 30000], []))!;
    expect(wb.turn).toBe(1);
    expect(wb.windowTokens).toBe(30000);
    const by = Object.fromEntries(wb.rows.map((r) => [r.label, r.tokens]));
    expect(by.Conversation).toBe(500);
    expect(by.Ingestion).toBe(4000);
    expect(by.Reasoning).toBe(2000);
    expect(by["System & tools"]).toBe(23500); // 30000 - (500+4000+2000)
    expect(wb.rows.reduce((sum, r) => sum + r.tokens, 0)).toBe(30000); // rows total the window
    expect(wb.rows[0].label).toBe("System & tools"); // sorted desc
  });

  it("starts the segment after the last compaction, excluding pre-compaction content", () => {
    const s = session([
      turn(0, 50000, [block("Ingestion", 9999)]), // pre-compaction, excluded
      turn(1, 12000, [block("Conversation", 1000)]), // compaction drop at turn 1
      turn(2, 15000, [block("Execution", 2000)]),
    ]);
    const wb = computeWindowBreakdown(s, timeline([50000, 12000, 15000], [1]))!;
    const by = Object.fromEntries(wb.rows.map((r) => [r.label, r.tokens]));
    expect(by.Ingestion).toBeUndefined(); // pre-compaction content dropped
    expect(by.Conversation).toBe(1000);
    expect(by.Execution).toBe(2000);
    expect(by["System & tools"]).toBe(12000); // 15000 - 3000
  });

  it("scales content down to fit when estimates exceed the measured window", () => {
    const s = session([turn(0, 1000, [block("Reasoning", 3000)])]);
    const wb = computeWindowBreakdown(s, timeline([1000], []))!;
    const by = Object.fromEntries(wb.rows.map((r) => [r.label, r.tokens]));
    expect(by["System & tools"]).toBeUndefined(); // baseline 0, filtered out
    expect(by.Reasoning).toBe(1000); // 3000 scaled to fit 1000
    expect(wb.rows.reduce((sum, r) => sum + r.tokens, 0)).toBe(1000);
  });

  it("returns null for an empty session", () => {
    expect(computeWindowBreakdown(session([]), timeline([], []))).toBeNull();
  });
});
```

- [ ] **Step 3: Run the test to verify it fails**

Run: `npx vitest run tests/windowbreakdown.test.ts`
Expected: FAIL — cannot find `../src/windowbreakdown.js`.

- [ ] **Step 4: Create `src/windowbreakdown.ts`**

```typescript
import type { Category, ParsedSession, Timeline, WindowBreakdown, WindowBreakdownRow } from "./types.js";

const CATEGORIES: Category[] = [
  "Ingestion",
  "Execution",
  "Subagent",
  "Conversation",
  "Authoring",
  "Reasoning",
  "Other",
];

export function computeWindowBreakdown(session: ParsedSession, timeline: Timeline): WindowBreakdown | null {
  const turns = session.turns;
  if (turns.length === 0) return null;

  const target = turns.length - 1;
  const windowTokens = turns[target].contextTokens;

  const priorCompactions = timeline.compactions.filter((c) => c <= target);
  const segStart = priorCompactions.length > 0 ? priorCompactions[priorCompactions.length - 1] : 0;

  const totals: Record<Category, number> = {
    Ingestion: 0,
    Execution: 0,
    Subagent: 0,
    Conversation: 0,
    Authoring: 0,
    Reasoning: 0,
    Other: 0,
  };
  for (let k = segStart; k <= target; k++) {
    for (const b of turns[k].enteringBlocks) {
      totals[b.category] += b.estTokens;
    }
  }

  const contentSum = CATEGORIES.reduce((sum, c) => sum + totals[c], 0);
  let scale = 1;
  let baseline = windowTokens - contentSum;
  if (baseline < 0 && contentSum > 0) {
    scale = windowTokens / contentSum;
    baseline = 0;
  }

  const denom = windowTokens || 1;
  const raw: { label: string; tokens: number; note: string }[] = CATEGORIES.map((c) => ({
    label: c,
    tokens: Math.round(totals[c] * scale),
    note: "",
  }));
  raw.push({ label: "System & tools", tokens: Math.round(baseline), note: "system prompt + tool schemas" });

  const rows: WindowBreakdownRow[] = raw
    .filter((r) => r.tokens > 0)
    .map((r) => ({ label: r.label, tokens: r.tokens, note: r.note, pct: Math.round((r.tokens / denom) * 100) }))
    .sort((a, b) => b.tokens - a.tokens);

  return { turn: target, windowTokens, rows };
}
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `npx vitest run tests/windowbreakdown.test.ts`
Expected: PASS (4 tests). Then `npx tsc --noEmit` (clean) and the full suite `npx vitest run` (all green).

- [ ] **Step 6: Commit**

```bash
git add src/types.ts src/windowbreakdown.ts tests/windowbreakdown.test.ts
git commit -m "feat: compute current-window composition by category with a baseline row"
```

---

### Task 2: Render the current-window section and wire it in

**Files:**
- Modify: `src/report.ts`
- Modify: `src/cli.ts`
- Test: `tests/report.test.ts`

**Interfaces:**
- Consumes: `WindowBreakdown`, `computeWindowBreakdown`.
- Produces: `renderWindowBreakdown(wb: WindowBreakdown | null): string` (empty string when null); `renderReport(session, tl, window, spikes, breakdown, items)` — `window` inserted as the 3rd param, section rendered after the timeline.

- [ ] **Step 1: Write the failing test (update `tests/report.test.ts`)**

Add imports:

```typescript
import { renderWindowBreakdown } from "../src/report.js";
import { computeWindowBreakdown } from "../src/windowbreakdown.js";
```

Add these tests:

```typescript
describe("current window rendering", () => {
  it("renders the window section with a System & tools row and a measured total", () => {
    const s = parseTranscript(fixture("authoring-spike.jsonl"));
    const tl = buildTimeline(s);
    const out = renderWindowBreakdown(computeWindowBreakdown(s, tl));
    expect(out).toContain("Current context window");
    expect(out).toContain("System & tools");
    expect(out).toContain("in context now (measured)");
  });

  it("renders empty string for a null window breakdown", () => {
    expect(renderWindowBreakdown(null)).toBe("");
  });
});
```

Update the existing `renderReport composes...` test to pass the window as the new 3rd argument and assert the section header:

```typescript
  it("renderReport composes all sections without throwing on empty input", () => {
    const s = parseTranscript(fixture("normal-growth.jsonl"));
    const tl = buildTimeline(s);
    const out = renderReport(
      s,
      tl,
      computeWindowBreakdown(s, tl),
      findSpikes(s),
      computeCategoryBreakdown(s),
      findDeadWeight(s),
    );
    expect(out).toContain("Context growth");
    expect(out).toContain("Current context window");
    expect(out).toContain("Token spend by category");
    expect(out).toContain("Summary");
  });
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/report.test.ts`
Expected: FAIL — `renderWindowBreakdown` is not exported and `renderReport` has the old arity.

- [ ] **Step 3: Update `src/report.ts`**

Update the type import to include `WindowBreakdown`:

```typescript
import type { CategoryBreakdown, DeadWeightItem, ParsedSession, Spike, Timeline, WindowBreakdown } from "./types.js";
```

Add `renderWindowBreakdown` (place after `renderCategoryBreakdown`):

```typescript
export function renderWindowBreakdown(wb: WindowBreakdown | null): string {
  if (!wb) return "";
  const lines: string[] = [`Current context window (turn ${wb.turn} · ${formatTokens(wb.windowTokens)} tokens, est)`];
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
```

Replace `renderReport` with the version that takes `window` (3rd param) and renders it after the timeline (omitting the section when empty):

```typescript
export function renderReport(
  session: ParsedSession,
  tl: Timeline,
  window: WindowBreakdown | null,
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
```

- [ ] **Step 4: Update `src/cli.ts`**

Add the import near the other `./` imports:

```typescript
import { computeWindowBreakdown } from "./windowbreakdown.js";
```

Update the report-building block in `main` to compute and pass the window:

```typescript
    const session = parseTranscript(path);
    const tl = buildTimeline(session);
    const window = computeWindowBreakdown(session, tl);
    const spikes = findSpikes(session, opts.top);
    const breakdown = computeCategoryBreakdown(session);
    const dead = findDeadWeight(session);
    console.log(renderReport(session, tl, window, spikes, breakdown, dead));
```

- [ ] **Step 5: Run the tests to verify they pass**

Run: `npx vitest run tests/report.test.ts`
Expected: PASS. Then `npx tsc --noEmit` (clean) and the full suite `npx vitest run` (all green — the only `renderReport` call sites are `cli.ts` and this test, both updated).

- [ ] **Step 6: Commit**

```bash
git add src/report.ts src/cli.ts tests/report.test.ts
git commit -m "feat: render the current context-window breakdown section"
```

---

### Task 3: README + build/smoke verification

**Files:**
- Modify: `README.md`

**Interfaces:** consumes the finished feature; produces docs.

- [ ] **Step 1: Add a README bullet under "What it reports"** (after the "Token spend by category" bullet):

```markdown
- **Current context window** — a snapshot of what is in the window *right now* (the
  last turn), broken down by the same categories, plus a **System & tools** baseline
  row (the fixed system prompt + tool schemas). Unlike "Token spend by category"
  (cumulative — everything ever introduced), this sums to the measured current window,
  so it answers "what's eating my limit right now." Content rows are estimates; the
  window total and baseline are measured/derived from it.
```

- [ ] **Step 2: Commit**

```bash
git add README.md
git commit -m "docs: document the current context-window breakdown"
```

- [ ] **Step 3: Build + smoke (the user runs these)**

The user runs:

```bash
npm run build
```
Expected: `tsc` compiles cleanly.

```bash
npm run dev -- --latest
```
Expected: a new "Current context window" section appears after the growth chart, with a "System & tools" row, summing to the current window size.

---

## Self-Review Notes

- **Spec coverage:** measured-window anchor + segment sum + baseline → `computeWindowBreakdown` (Task 1); over-estimate scaling, compaction segment start, empty→null → Task 1 tests + code; rendering after the timeline + "System & tools" row + measured total line → Task 2; cli wiring → Task 2; README → Task 3. Every spec section maps to a task.
- **Placeholder scan:** none — concrete code and commands throughout.
- **Type consistency:** `WindowBreakdown`/`WindowBreakdownRow` defined in Task 1 and consumed by `report.ts` (Task 2); `computeWindowBreakdown(session, timeline)` signature used identically in tests, `cli.ts`, and `report.test.ts`; `renderReport`'s new 6-arg signature (window as 3rd) updated in `report.ts`, `cli.ts`, and the one `report.test.ts` call.
