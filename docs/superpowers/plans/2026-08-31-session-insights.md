# Single-Session Insights Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an actionable "Insights" section to the single-session report — slowest operations (wall-clock), repeated failures (with reason), and biggest token consumers — each as a tool-type rollup with top specific offenders.

**Architecture:** The parser captures a per-tool-call record (`ToolCall`) with start/end timestamps, `is_error`, error reason, result tokens, turn, and a normalized `toolKey`. A new `insights.ts` aggregates those into three rankings plus plain-language takeaways. `report.ts` renders the section after the current-window view.

**Tech Stack:** Node ≥18, TypeScript strict, Vitest. No runtime deps beyond Node built-ins.

## Global Constraints

- **Wall-clock time** per call = `Date.parse(result.timestamp) − Date.parse(tool_use.timestamp)`; `null` when either is missing (excluded from time sums). Unfinished calls (no result) are recorded with `durationMs: null`, `isError: false`, `resultEstTokens: 0`.
- **`toolKey(name, input)`:** Bash → `command` whitespace-collapsed, first 40 chars; Read/Edit/Write/MultiEdit/NotebookEdit → `basename(file_path)`; Task/Agent → `description` (first 40) else `subagent_type`; else the tool name.
- **Failures:** `tool_result.is_error === true`; `errorReason` = the failing result text, whitespace-collapsed, first 80 chars. Grouped by `(name, key)`; "repeated" = count ≥ 2.
- **`estTokens = Math.round(chars/4)`.** Tokens via existing `formatTokens`.
- **Takeaways** only when a rule fires: a tool type ≥ 50% of total tool wall-clock; or a failure group with count ≥ 3. No filler.
- No runtime deps beyond Node built-ins. TypeScript strict.
- **The user runs all `npm` commands.** Subagents MAY run `npx vitest`/`npx tsc` but NOT any `npm` command.
- **Commit after every task.**

---

### Task 1: Capture per-tool-call records in the parser

**Files:**
- Modify: `src/types.ts`
- Create: `src/insights.ts` (with `toolKey` only for now)
- Modify: `src/parser.ts`
- Test: `tests/insights.test.ts` (toolKey), `tests/parser.test.ts` (toolCalls)

**Interfaces:**
- Produces: `interface ToolCall { name; key; turn; durationMs: number|null; isError; errorReason; resultEstTokens }`; `ParsedSession.toolCalls: ToolCall[]`; `toolKey(name, input): string`.

- [ ] **Step 1: Add types to `src/types.ts`**

Add the `ToolCall` interface (near the other interfaces):

```typescript
export interface ToolCall {
  name: string;
  key: string;
  turn: number;
  durationMs: number | null;
  isError: boolean;
  errorReason: string;
  resultEstTokens: number;
}
```

Add `toolCalls` to `ParsedSession` (required field):

```typescript
export interface ParsedSession {
  sessionName: string;
  eventCount: number;
  turns: AssistantTurn[];
  sidechainTurnCount: number;
  toolCalls: ToolCall[];
}
```

- [ ] **Step 2: Write the failing tests**

Create `tests/insights.test.ts`:

```typescript
import { describe, it, expect } from "vitest";
import { toolKey } from "../src/insights.js";

describe("toolKey", () => {
  it("normalizes an identity per tool", () => {
    expect(toolKey("Bash", { command: "npm   test\n--watch" })).toBe("npm test --watch");
    expect(toolKey("Read", { file_path: "/repo/src/auth.ts" })).toBe("auth.ts");
    expect(toolKey("Edit", { file_path: "/x/config.ts" })).toBe("config.ts");
    expect(toolKey("Task", { description: "review Task 4", subagent_type: "general" })).toBe("review Task 4");
    expect(toolKey("Agent", { subagent_type: "explore" })).toBe("explore");
    expect(toolKey("TodoWrite", {})).toBe("TodoWrite");
  });
});
```

Add to `tests/parser.test.ts`:

```typescript
describe("tool call capture", () => {
  it("records duration, failure, key, and turn per tool call", () => {
    const lines = [
      JSON.stringify({ type: "assistant", isSidechain: false, timestamp: "2026-08-31T10:00:00.000Z", message: { usage: { input_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 5 }, content: [{ type: "tool_use", id: "b1", name: "Bash", input: { command: "npm test" } }] } }),
      JSON.stringify({ type: "user", timestamp: "2026-08-31T10:00:12.000Z", message: { content: [{ type: "tool_result", tool_use_id: "b1", content: "ok" }] } }),
      JSON.stringify({ type: "assistant", isSidechain: false, timestamp: "2026-08-31T10:00:20.000Z", message: { usage: { input_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 50, output_tokens: 5 }, content: [{ type: "tool_use", id: "e1", name: "Edit", input: { file_path: "/repo/auth.ts" } }] } }),
      JSON.stringify({ type: "user", timestamp: "2026-08-31T10:00:22.000Z", message: { content: [{ type: "tool_result", tool_use_id: "e1", is_error: true, content: "String to replace not found in file" }] } }),
    ];
    const s = parseLines(lines);
    expect(s.toolCalls).toHaveLength(2);
    const bash = s.toolCalls.find((c) => c.name === "Bash")!;
    expect(bash.key).toBe("npm test");
    expect(bash.durationMs).toBe(12000);
    expect(bash.isError).toBe(false);
    expect(bash.turn).toBe(0);
    const edit = s.toolCalls.find((c) => c.name === "Edit")!;
    expect(edit.key).toBe("auth.ts");
    expect(edit.isError).toBe(true);
    expect(edit.errorReason).toContain("String to replace not found");
    expect(edit.turn).toBe(1);
  });
});
```

- [ ] **Step 3: Run the tests to verify they fail**

Run: `npx vitest run tests/insights.test.ts tests/parser.test.ts`
Expected: FAIL — `insights.js`/`toolKey` missing; `toolCalls` undefined.

- [ ] **Step 4: Create `src/insights.ts`**

```typescript
import { basename } from "node:path";

export function toolKey(name: string, input: Record<string, unknown>): string {
  if (typeof input.command === "string") return input.command.replace(/\s+/g, " ").trim().slice(0, 40);
  if (typeof input.file_path === "string") return basename(input.file_path);
  if (typeof input.description === "string") return String(input.description).slice(0, 40);
  if (typeof input.subagent_type === "string") return String(input.subagent_type);
  return name;
}
```

- [ ] **Step 5: Update `src/parser.ts` to capture `toolCalls`**

Add to the imports: `toolKey` from insights, and `ToolCall` type.

```typescript
import { categorizeToolResult, labelFor, outputComponents } from "./categories.js";
import { toolKey } from "./insights.js";
import type { AssistantTurn, ContentBlock, ParsedSession, ToolCall, ToolUseRef, TurnUsage } from "./types.js";
```

In `parseLines`, add trackers next to the others (after `let index = 0;`):

```typescript
  const toolCalls: ToolCall[] = [];
  const callStart = new Map<string, { name: string; input: Record<string, unknown>; startTs?: string; turn: number }>();
```

In the assistant `tool_use` branch, record the start (right after `toolById.set(...)`):

```typescript
        if (b?.type === "tool_use") {
          const ref = { id: b.id, name: b.name, input: (b.input ?? {}) as Record<string, unknown> };
          toolUses.push(ref);
          toolById.set(b.id, { name: b.name, input: ref.input });
          callStart.set(b.id, { name: b.name, input: ref.input, startTs: ev.timestamp, turn: index });
```

In the `tool_result` branch, after `const text = resultText(b.content);`, finalize the call:

```typescript
            const text = resultText(b.content);
            const start = callStart.get(b.tool_use_id);
            if (start) {
              const startMs = start.startTs ? Date.parse(start.startTs) : NaN;
              const endMs = ev.timestamp ? Date.parse(ev.timestamp) : NaN;
              const durationMs = Number.isFinite(startMs) && Number.isFinite(endMs) ? endMs - startMs : null;
              const isError = b.is_error === true;
              toolCalls.push({
                name: start.name,
                key: toolKey(start.name, start.input),
                turn: start.turn,
                durationMs,
                isError,
                errorReason: isError ? text.replace(/\s+/g, " ").trim().slice(0, 80) : "",
                resultEstTokens: estTokens(text.length),
              });
              callStart.delete(b.tool_use_id);
            }
            pending.push({
```

(The existing `pending.push({ kind: "tool_result", ... })` stays exactly as-is, immediately after.)

After the main `for` loop (before `return`), flush unfinished calls:

```typescript
  for (const [, start] of callStart) {
    toolCalls.push({
      name: start.name,
      key: toolKey(start.name, start.input),
      turn: start.turn,
      durationMs: null,
      isError: false,
      errorReason: "",
      resultEstTokens: 0,
    });
  }
```

Update the return to include `toolCalls`:

```typescript
  return { sessionName, eventCount, turns, sidechainTurnCount, toolCalls };
```

- [ ] **Step 6: Run the tests and fix any hand-built `ParsedSession` literals**

Run: `npx vitest run tests/insights.test.ts tests/parser.test.ts`
Expected: PASS. Then `npx tsc --noEmit`.

`ParsedSession` now requires `toolCalls`. Any test that builds a `ParsedSession` object literal will fail to compile — add `toolCalls: []` to each. Known spots: `tests/categories.test.ts` (the `session` objects in the `computeCategoryBreakdown` tests) and `tests/windowbreakdown.test.ts` (the `session()` helper). Update them to include `toolCalls: []`, then:

Run: `npx vitest run`
Expected: PASS — full suite green.

- [ ] **Step 7: Commit**

```bash
git add src/types.ts src/insights.ts src/parser.ts tests/insights.test.ts tests/parser.test.ts tests/categories.test.ts tests/windowbreakdown.test.ts
git commit -m "feat: capture per-tool-call timing, failures, and identity in the parser"
```

---

### Task 2: Compute insights

**Files:**
- Modify: `src/types.ts`
- Modify: `src/insights.ts`
- Test: `tests/insights.test.ts`

**Interfaces:**
- Consumes: `ParsedSession`, `ToolCall`.
- Produces: `ToolRollup`, `FailureGroup`, `TokenGroup`, `Insights` types; `computeInsights(session: ParsedSession): Insights`.

- [ ] **Step 1: Add types to `src/types.ts`** (append):

```typescript
export interface ToolRollup {
  name: string;
  totalMs: number;
  count: number;
  avgMs: number;
  topTargets: { key: string; totalMs: number; count: number }[];
}

export interface FailureGroup {
  name: string;
  key: string;
  count: number;
  reason: string;
  turns: number[];
}

export interface TokenGroup {
  name: string;
  key: string;
  tokens: number;
  count: number;
}

export interface Insights {
  slowest: ToolRollup[];
  failures: FailureGroup[];
  tokenHogs: TokenGroup[];
  takeaways: string[];
}
```

- [ ] **Step 2: Write the failing test (append to `tests/insights.test.ts`)**

```typescript
import { computeInsights } from "../src/insights.js";
import type { ParsedSession, ToolCall } from "../src/types.js";

function call(partial: Partial<ToolCall>): ToolCall {
  return { name: "Bash", key: "cmd", turn: 0, durationMs: 1000, isError: false, errorReason: "", resultEstTokens: 0, ...partial };
}
function sessionWith(toolCalls: ToolCall[]): ParsedSession {
  return { sessionName: "s", eventCount: 0, sidechainTurnCount: 0, turns: [], toolCalls };
}

describe("computeInsights", () => {
  it("ranks slowest tools with nested top targets and an avg", () => {
    const ins = computeInsights(sessionWith([
      call({ name: "Agent", key: "review", durationMs: 100000 }),
      call({ name: "Agent", key: "review", durationMs: 140000 }),
      call({ name: "Bash", key: "npm test", durationMs: 12000 }),
    ]));
    expect(ins.slowest[0].name).toBe("Agent");
    expect(ins.slowest[0].totalMs).toBe(240000);
    expect(ins.slowest[0].count).toBe(2);
    expect(ins.slowest[0].avgMs).toBe(120000);
    expect(ins.slowest[0].topTargets[0]).toMatchObject({ key: "review", count: 2, totalMs: 240000 });
  });

  it("groups repeated failures by name+key with count, reason, and turns", () => {
    const ins = computeInsights(sessionWith([
      call({ name: "Edit", key: "auth.ts", isError: true, errorReason: "string not found", turn: 40 }),
      call({ name: "Edit", key: "auth.ts", isError: true, errorReason: "string not found", turn: 52 }),
      call({ name: "Read", key: "ok.ts", isError: false }),
    ]));
    expect(ins.failures[0]).toMatchObject({ name: "Edit", key: "auth.ts", count: 2, reason: "string not found" });
    expect(ins.failures[0].turns).toEqual([40, 52]);
  });

  it("ranks token consumers and emits a takeaway when a tool dominates wall-clock", () => {
    const ins = computeInsights(sessionWith([
      call({ name: "Agent", key: "review", durationMs: 200000, resultEstTokens: 11000 }),
      call({ name: "Bash", key: "npm test", durationMs: 5000, resultEstTokens: 6000 }),
    ]));
    expect(ins.tokenHogs[0]).toMatchObject({ name: "Agent", key: "review", tokens: 11000 });
    expect(ins.takeaways.some((t) => t.includes("Agent") && t.includes("%"))).toBe(true);
  });
});
```

- [ ] **Step 3: Run the test to verify it fails**

Run: `npx vitest run tests/insights.test.ts`
Expected: FAIL — `computeInsights` not exported.

- [ ] **Step 4: Add `computeInsights` to `src/insights.ts`**

Add the import at the top (keep the existing `basename` import):

```typescript
import type { FailureGroup, Insights, ParsedSession, TokenGroup, ToolCall, ToolRollup } from "./types.js";
```

Append:

```typescript
export function computeInsights(session: ParsedSession): Insights {
  const calls = session.toolCalls;

  // Slowest: rollup by tool name, each with its top targets by total time.
  const byName = new Map<string, ToolCall[]>();
  for (const c of calls) {
    const arr = byName.get(c.name) ?? [];
    arr.push(c);
    byName.set(c.name, arr);
  }
  const rollups: ToolRollup[] = [];
  for (const [name, group] of byName) {
    const timed = group.filter((c) => c.durationMs != null);
    const totalMs = timed.reduce((sum, c) => sum + (c.durationMs as number), 0);
    if (totalMs <= 0) continue;
    const byKey = new Map<string, { totalMs: number; count: number }>();
    for (const c of timed) {
      const t = byKey.get(c.key) ?? { totalMs: 0, count: 0 };
      t.totalMs += c.durationMs as number;
      t.count += 1;
      byKey.set(c.key, t);
    }
    const topTargets = [...byKey.entries()]
      .map(([key, v]) => ({ key, totalMs: v.totalMs, count: v.count }))
      .sort((a, b) => b.totalMs - a.totalMs)
      .slice(0, 3);
    rollups.push({ name, totalMs, count: timed.length, avgMs: Math.round(totalMs / timed.length), topTargets });
  }
  rollups.sort((a, b) => b.totalMs - a.totalMs);
  const slowest = rollups.slice(0, 5);

  // Failures: group by name + key.
  const failMap = new Map<string, FailureGroup>();
  for (const c of calls) {
    if (!c.isError) continue;
    const gk = `${c.name}::${c.key}`;
    const g = failMap.get(gk) ?? { name: c.name, key: c.key, count: 0, reason: c.errorReason, turns: [] };
    g.count += 1;
    g.turns.push(c.turn);
    if (!g.reason && c.errorReason) g.reason = c.errorReason;
    failMap.set(gk, g);
  }
  const failures = [...failMap.values()].sort((a, b) => b.count - a.count).slice(0, 8);

  // Token consumers: group by name + key.
  const tokMap = new Map<string, TokenGroup>();
  for (const c of calls) {
    const gk = `${c.name}::${c.key}`;
    const g = tokMap.get(gk) ?? { name: c.name, key: c.key, tokens: 0, count: 0 };
    g.tokens += c.resultEstTokens;
    g.count += 1;
    tokMap.set(gk, g);
  }
  const tokenHogs = [...tokMap.values()].filter((g) => g.tokens > 0).sort((a, b) => b.tokens - a.tokens).slice(0, 8);

  // Takeaways (only when a rule fires).
  const takeaways: string[] = [];
  const grandMs = rollups.reduce((sum, r) => sum + r.totalMs, 0);
  if (grandMs > 0 && slowest.length > 0) {
    const top = slowest[0];
    const pct = Math.round((top.totalMs / grandMs) * 100);
    if (pct >= 50) takeaways.push(`${top.name} is ${pct}% of tool wall-clock — consider fewer or parallel ${top.name} calls.`);
  }
  if (failures[0] && failures[0].count >= 3) {
    takeaways.push(`${failures[0].name} ${failures[0].key} failed ${failures[0].count}× — recurring, worth fixing.`);
  }

  return { slowest, failures, tokenHogs, takeaways };
}
```

- [ ] **Step 5: Run the tests to verify they pass**

Run: `npx vitest run tests/insights.test.ts`
Expected: PASS. Then `npx tsc --noEmit` (clean) and `npx vitest run` (all green).

- [ ] **Step 6: Commit**

```bash
git add src/types.ts src/insights.ts tests/insights.test.ts
git commit -m "feat: compute slowest / failing / token-hog insights from tool calls"
```

---

### Task 3: Render the Insights section and wire it in

**Files:**
- Modify: `src/report.ts`
- Modify: `src/cli.ts`
- Test: `tests/report.test.ts`

**Interfaces:**
- Consumes: `Insights`, `computeInsights`.
- Produces: `renderInsights(ins: Insights): string`; `renderReport(session, tl, window, insights, spikes, breakdown, items)` — `insights` inserted as the 4th param, section rendered after the current-window section.

- [ ] **Step 1: Write the failing test (update `tests/report.test.ts`)**

Add imports:

```typescript
import { renderInsights } from "../src/report.js";
import { computeInsights } from "../src/insights.js";
```

Add a test:

```typescript
describe("insights rendering", () => {
  it("renders slowest, failures, token consumers, and a takeaway", () => {
    const s = parseTranscript(fixture("authoring-spike.jsonl"));
    const out = renderInsights(computeInsights(s));
    expect(out).toContain("Insights");
    expect(out).toContain("Slowest operations");
    expect(out).toContain("Repeated failures");
    expect(out).toContain("Biggest token consumers");
  });
});
```

Update the existing `renderReport composes...` test to pass insights as the new 4th argument and assert the section:

```typescript
  it("renderReport composes all sections without throwing on empty input", () => {
    const s = parseTranscript(fixture("normal-growth.jsonl"));
    const tl = buildTimeline(s);
    const out = renderReport(
      s,
      tl,
      computeWindowBreakdown(s, tl),
      computeInsights(s),
      findSpikes(s),
      computeCategoryBreakdown(s),
      findDeadWeight(s),
    );
    expect(out).toContain("Context growth");
    expect(out).toContain("Current context window");
    expect(out).toContain("Insights");
    expect(out).toContain("Summary");
  });
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/report.test.ts`
Expected: FAIL — `renderInsights` missing; `renderReport` old arity.

- [ ] **Step 3: Update `src/report.ts`**

Add `Insights` to the type import:

```typescript
import type { CategoryBreakdown, DeadWeightItem, Insights, ParsedSession, Spike, Timeline, WindowBreakdown } from "./types.js";
```

Add a duration formatter and `renderInsights` (place after `renderWindowBreakdown`):

```typescript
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
```

Replace `renderReport` to take `insights` (4th param) and render it after the window section:

```typescript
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
```

- [ ] **Step 4: Update `src/cli.ts`**

Add the import:

```typescript
import { computeInsights } from "./insights.js";
```

Update the report-building block in `main`:

```typescript
    const session = parseTranscript(path);
    const tl = buildTimeline(session);
    const window = computeWindowBreakdown(session, tl);
    const insights = computeInsights(session);
    const spikes = findSpikes(session, opts.top);
    const breakdown = computeCategoryBreakdown(session);
    const dead = findDeadWeight(session);
    console.log(renderReport(session, tl, window, insights, spikes, breakdown, dead));
```

- [ ] **Step 5: Run the tests to verify they pass**

Run: `npx vitest run tests/report.test.ts`
Expected: PASS. Then `npx tsc --noEmit` (clean) and `npx vitest run` (all green — the only `renderReport` callers are `cli.ts` and this test, both updated).

- [ ] **Step 6: Commit**

```bash
git add src/report.ts src/cli.ts tests/report.test.ts
git commit -m "feat: render the Insights section (slowest, failures, token hogs)"
```

---

### Task 4: README + build/smoke verification

**Files:**
- Modify: `README.md`

- [ ] **Step 1: Add a README bullet under "What it reports"** (after the "Current context window" bullet):

```markdown
- **Insights** — actionable "top offenders" for the session: **slowest operations**
  by wall-clock (tool type rollup + the specific commands/files/subagents within),
  **repeated failures** grouped with their error reason and turn numbers, and the
  **biggest token consumers** by operation. Leads with a one-line takeaway when one
  clearly applies (e.g. "Subagents are 80% of your wall-clock").
```

- [ ] **Step 2: Commit**

```bash
git add README.md
git commit -m "docs: document the Insights section"
```

- [ ] **Step 3: Build + smoke (the user runs these)**

```bash
npm run build
```
Expected: `tsc` compiles cleanly.

```bash
npm run dev -- --latest
```
Expected: an "Insights" section appears with slowest operations (Agent calls likely on top), any failures, and biggest token consumers.

---

## Self-Review Notes

- **Spec coverage:** ToolCall capture (timing/failure/key/turn) → Task 1; toolKey normalization → Task 1; three aggregations + takeaways → Task 2; rendering + placement after current-window + wiring → Task 3; README → Task 4. Every spec section maps to a task.
- **Placeholder scan:** none — concrete code and commands throughout.
- **Type consistency:** `ToolCall`, `ToolRollup`, `FailureGroup`, `TokenGroup`, `Insights` defined before use; `toolKey`/`computeInsights` signatures match across parser/tests/cli; `ParsedSession.toolCalls` added in Task 1 and every hand-built literal updated (Task 1 Step 6); `renderReport`'s new 7-arg signature (insights as 4th) updated in `report.ts`, `cli.ts`, and the `report.test.ts` call.
