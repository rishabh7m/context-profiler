# Category Attribution Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Attribute a session's context by *category of work* (Ingestion, Execution, Subagent, Conversation, Authoring, Reasoning, Other) — adding a session-wide "token spend by category" section and category-labeled spike culprits that correctly credit the model's own output (authoring/reasoning), not just incoming tool results.

**Architecture:** Add a `Category` dimension to `ContentBlock`; a new `categories.ts` owns the tool→category mapping and the session-wide breakdown (with Authoring/Reasoning anchored to measured `output_tokens`). The parser tags every block with a category and — the key fix — prepends the previous assistant turn's output (reasoning + authored content) to each turn's `enteringBlocks`, so `attributor` credits authoring spikes correctly. `report` renders the new section and category-prefixes culprits.

**Tech Stack:** Node ≥18, TypeScript strict, Vitest. No runtime deps beyond Node built-ins.

## Global Constraints

- **No runtime deps beyond Node built-ins.** Dev deps only.
- **Token estimate (verbatim):** `estTokens = Math.round(chars / 4)`.
- **Category set (verbatim, exactly these 7):** `Ingestion`, `Execution`, `Subagent`, `Conversation`, `Authoring`, `Reasoning`, `Other`.
- **Tool→category mapping (verbatim):** Ingestion = `Read, Grep, Glob, LS, WebFetch, WebSearch, NotebookRead`; Execution = `Bash, BashOutput`; Subagent = `Task, Agent`; Authoring tools = `Write, Edit, MultiEdit, NotebookEdit`. A **tool_result** of an authoring tool is a tiny confirmation → category `Other` (the authored *content* is counted from model output, not the result). Unmapped → `Other`.
- **Authoring & Reasoning are anchored to measured `output_tokens`**, split by character share; all other categories use `chars/4`. Every category number is labeled `est`.
- **Breakdown is cumulative "tokens introduced across the session"** (a spend view; can exceed final window). Fixed system overhead is NOT a category (already in the summary).
- **`estTokens` uses `.length` (character count).** Authored payload measured from the specific field: `Write.content`, `Edit.new_string`, `MultiEdit` = concat of `edits[].new_string`, `NotebookEdit.new_source`; fall back to `JSON.stringify(input)`.
- **The user runs all `npm` commands.** Subagents MAY run `npx vitest` but NOT any `npm` command.
- **Commit after every task.**

---

## File Structure

```
src/
  types.ts        # + Category, CategoryBreakdown; ContentBlock.category + "model_output" kind; Spike.culpritCategory
  categories.ts   # NEW: mapping, authored-payload helpers, computeCategoryBreakdown
  parser.ts       # tag blocks with category; prepend prev-turn model output to enteringBlocks
  attributor.ts   # copy top block's category onto the Spike
  report.ts       # renderCategoryBreakdown; category-prefix culprits; renderReport takes breakdown
  cli.ts          # compute breakdown, pass to renderReport
tests/
  categories.test.ts   # NEW
  fixtures/authoring-spike.jsonl  # NEW (Task 2)
  parser.test.ts / attributor.test.ts / report.test.ts / cli.test.ts  # updated
```

---

### Task 1: Category data model + breakdown

**Files:**
- Modify: `src/types.ts`
- Create: `src/categories.ts`
- Modify: `src/parser.ts` (tag every ContentBlock with a category)
- Modify: `src/attributor.ts` (set `culpritCategory` on each Spike)
- Test: `tests/categories.test.ts`

**Interfaces:**
- Consumes: existing `ParsedSession`, `AssistantTurn`, `ContentBlock`, `ToolUseRef`, `Spike`.
- Produces:
  - `type Category = "Ingestion" | "Execution" | "Subagent" | "Conversation" | "Authoring" | "Reasoning" | "Other"`
  - `interface CategoryBreakdown { category: Category; tokens: number; pct: number; note: string }`
  - `ContentBlock.category: Category`; `ContentBlock.kind` gains `"model_output"`.
  - `Spike.culpritCategory: Category`.
  - From `categories.ts`: `AUTHORING_TOOLS: Set<string>`, `categorizeToolResult(toolName?: string): Category`, `authoredText(name: string, input: Record<string, unknown>): string`, `authoringLabel(name: string, input: Record<string, unknown>): string`, `computeCategoryBreakdown(session: ParsedSession): CategoryBreakdown[]`.

- [ ] **Step 1: Update `src/types.ts`**

Add the `Category` type at the top (before `ContentBlock`):

```typescript
export type Category =
  | "Ingestion"
  | "Execution"
  | "Subagent"
  | "Conversation"
  | "Authoring"
  | "Reasoning"
  | "Other";
```

Replace the `ContentBlock` interface with (adds `"model_output"` kind + required `category`):

```typescript
export interface ContentBlock {
  kind: "tool_result" | "user_text" | "model_output";
  category: Category;
  toolName?: string;
  toolUseId?: string; // for tool_result: links to the originating tool_use
  label: string;
  chars: number;
  estTokens: number; // Math.round(chars / 4)
}
```

Replace the `Spike` interface with (adds `culpritCategory`):

```typescript
export interface Spike {
  turn: number;
  deltaTokens: number;
  culpritCategory: Category;
  culpritLabel: string;
  culpritEstTokens: number;
  estimated: boolean;
}
```

Add the `CategoryBreakdown` interface at the end of the file:

```typescript
export interface CategoryBreakdown {
  category: Category;
  tokens: number;
  pct: number;
  note: string;
}
```

- [ ] **Step 2: Write the failing test `tests/categories.test.ts`**

```typescript
import { describe, it, expect } from "vitest";
import { categorizeToolResult, authoredText, computeCategoryBreakdown } from "../src/categories.js";
import type { AssistantTurn, ContentBlock, ParsedSession } from "../src/types.js";

function block(partial: Partial<ContentBlock>): ContentBlock {
  return { kind: "tool_result", category: "Other", label: "", chars: 0, estTokens: 0, ...partial };
}

function turn(partial: Partial<AssistantTurn>): AssistantTurn {
  return {
    index: 0,
    contextTokens: 0,
    usage: { input: 0, cacheCreation: 0, cacheRead: 0, output: 0 },
    toolUses: [],
    text: "",
    enteringBlocks: [],
    ...partial,
  };
}

describe("categorizeToolResult", () => {
  it("maps tool names to categories, authoring-tool results to Other, unknown to Other", () => {
    expect(categorizeToolResult("Read")).toBe("Ingestion");
    expect(categorizeToolResult("Grep")).toBe("Ingestion");
    expect(categorizeToolResult("Bash")).toBe("Execution");
    expect(categorizeToolResult("Task")).toBe("Subagent");
    expect(categorizeToolResult("Write")).toBe("Other"); // authored content counted from model output, not the result
    expect(categorizeToolResult("Skill")).toBe("Other");
    expect(categorizeToolResult(undefined)).toBe("Other");
  });
});

describe("authoredText", () => {
  it("extracts the written payload per tool", () => {
    expect(authoredText("Write", { content: "hello" })).toBe("hello");
    expect(authoredText("Edit", { new_string: "abc" })).toBe("abc");
    expect(authoredText("MultiEdit", { edits: [{ new_string: "a" }, { new_string: "bc" }] })).toBe("abc");
    expect(authoredText("Write", {})).toBe("{}"); // fallback to JSON.stringify(input)
  });
});

describe("computeCategoryBreakdown", () => {
  it("anchors authoring+reasoning to output_tokens split by char share, sums incoming by category, sorts desc", () => {
    const session: ParsedSession = {
      sessionName: "s",
      eventCount: 0,
      sidechainTurnCount: 0,
      turns: [
        // Turn authoring a big file: output=10000, reasoning text 100 chars, authored 900 chars => 10% reasoning / 90% authoring
        turn({
          index: 0,
          usage: { input: 0, cacheCreation: 0, cacheRead: 0, output: 10000 },
          text: "x".repeat(100),
          toolUses: [{ id: "w1", name: "Write", input: { file_path: "/a.md", content: "y".repeat(900) } }],
          enteringBlocks: [
            block({ kind: "tool_result", category: "Ingestion", label: "Read a.ts", estTokens: 2000 }),
            block({ kind: "user_text", category: "Conversation", label: "user message", estTokens: 500 }),
          ],
        }),
      ],
    };
    const b = computeCategoryBreakdown(session);
    const by = Object.fromEntries(b.map((r) => [r.category, r.tokens]));
    expect(by.Authoring).toBe(9000);
    expect(by.Reasoning).toBe(1000);
    expect(by.Ingestion).toBe(2000);
    expect(by.Conversation).toBe(500);
    expect(by.Execution).toBeUndefined(); // zero categories are dropped
    // sorted descending by tokens
    expect(b[0].category).toBe("Authoring");
    // percentages sum to ~100
    expect(b.reduce((s, r) => s + r.pct, 0)).toBeGreaterThanOrEqual(99);
  });

  it("puts all output into Reasoning when there is no reasoning text nor authored content", () => {
    const session: ParsedSession = {
      sessionName: "s",
      eventCount: 0,
      sidechainTurnCount: 0,
      turns: [turn({ usage: { input: 0, cacheCreation: 0, cacheRead: 0, output: 300 } })],
    };
    const b = computeCategoryBreakdown(session);
    expect(Object.fromEntries(b.map((r) => [r.category, r.tokens])).Reasoning).toBe(300);
  });
});
```

- [ ] **Step 3: Run the test to verify it fails**

Run: `npx vitest run tests/categories.test.ts`
Expected: FAIL — cannot find `../src/categories.js`.

- [ ] **Step 4: Create `src/categories.ts`**

```typescript
import type { Category, CategoryBreakdown, ParsedSession } from "./types.js";

const INGESTION = new Set(["Read", "Grep", "Glob", "LS", "WebFetch", "WebSearch", "NotebookRead"]);
const EXECUTION = new Set(["Bash", "BashOutput"]);
const SUBAGENT = new Set(["Task", "Agent"]);
export const AUTHORING_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);

const NOTES: Record<Category, string> = {
  Authoring: "content written to files",
  Subagent: "Task/Agent results",
  Reasoning: "model planning & explanation",
  Execution: "Bash / test output",
  Ingestion: "files & searches read in",
  Conversation: "your messages",
  Other: "skills, prompts, etc.",
};

// Category for a tool_result, by the tool that produced it. Authoring-tool results are
// tiny confirmations ("File created"), so they are Other — the authored content is
// counted separately from the model's output.
export function categorizeToolResult(toolName?: string): Category {
  if (!toolName) return "Other";
  if (INGESTION.has(toolName)) return "Ingestion";
  if (EXECUTION.has(toolName)) return "Execution";
  if (SUBAGENT.has(toolName)) return "Subagent";
  return "Other";
}

// The payload the model authored, per tool.
export function authoredText(name: string, input: Record<string, unknown>): string {
  if (name === "Write" && typeof input.content === "string") return input.content;
  if (name === "Edit" && typeof input.new_string === "string") return input.new_string;
  if (name === "MultiEdit" && Array.isArray(input.edits)) {
    return (input.edits as unknown[])
      .map((e) => (e && typeof (e as any).new_string === "string" ? (e as any).new_string : ""))
      .join("");
  }
  if (name === "NotebookEdit" && typeof input.new_source === "string") return input.new_source;
  return JSON.stringify(input ?? "");
}

export function authoringLabel(name: string, input: Record<string, unknown>): string {
  const fp = input.file_path;
  if (typeof fp === "string" && fp.length > 0) {
    const base = fp.split("/").pop() ?? fp;
    return `wrote ${base}`;
  }
  return name;
}

export function computeCategoryBreakdown(session: ParsedSession): CategoryBreakdown[] {
  const totals: Record<Category, number> = {
    Ingestion: 0,
    Execution: 0,
    Subagent: 0,
    Conversation: 0,
    Authoring: 0,
    Reasoning: 0,
    Other: 0,
  };

  for (const turn of session.turns) {
    // Model output (this turn generated) — anchored to measured output_tokens.
    const out = turn.usage.output;
    if (out > 0) {
      const reasoningChars = turn.text.trim().length;
      let authoringChars = 0;
      for (const tu of turn.toolUses) {
        if (AUTHORING_TOOLS.has(tu.name)) authoringChars += authoredText(tu.name, tu.input).length;
      }
      const base = reasoningChars + authoringChars;
      if (base > 0) {
        totals.Reasoning += Math.round(out * (reasoningChars / base));
        totals.Authoring += Math.round(out * (authoringChars / base));
      } else {
        totals.Reasoning += out;
      }
    }
    // Incoming content — skip model_output blocks (counted above via usage).
    for (const b of turn.enteringBlocks) {
      if (b.kind === "model_output") continue;
      totals[b.category] += b.estTokens;
    }
  }

  const grand = Object.values(totals).reduce((a, b) => a + b, 0) || 1;
  return (Object.keys(totals) as Category[])
    .map((c) => ({ category: c, tokens: totals[c], pct: Math.round((totals[c] / grand) * 100), note: NOTES[c] }))
    .filter((r) => r.tokens > 0)
    .sort((a, b) => b.tokens - a.tokens);
}
```

- [ ] **Step 5: Update `src/parser.ts` to tag every block with a category**

Add this import after the existing `basename` import (line 2):

```typescript
import { categorizeToolResult } from "./categories.js";
```

In the `user` branch, the string-content push (currently line 54) — add `category: "Conversation"`:

```typescript
      if (typeof content === "string") {
        pending.push({ kind: "user_text", category: "Conversation", label: "user message", chars: content.length, estTokens: estTokens(content.length) });
      } else if (Array.isArray(content)) {
```

The `tool_result` push (currently lines 60-67) — add `category: categorizeToolResult(src?.name)`:

```typescript
            pending.push({
              kind: "tool_result",
              category: categorizeToolResult(src?.name),
              toolName: src?.name,
              toolUseId: b.tool_use_id,
              label: labelFor(src?.name, src?.input),
              chars: text.length,
              estTokens: estTokens(text.length),
            });
```

The array-form `user_text` push (currently line 69) — add `category: "Conversation"`:

```typescript
          } else if (b?.type === "text" && typeof b.text === "string") {
            pending.push({ kind: "user_text", category: "Conversation", label: "user message", chars: b.text.length, estTokens: estTokens(b.text.length) });
          }
```

- [ ] **Step 6: Update `src/attributor.ts` to set `culpritCategory`**

Replace the whole body of the loop's attribution block so the Spike carries the top block's category:

```typescript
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
```

- [ ] **Step 7: Run the full suite**

Run: `npx vitest run`
Expected: PASS — the new `tests/categories.test.ts` passes; existing tests still pass (adding a `category` field and a new optional-in-practice Spike field does not change their asserted values; existing tests do not assert on `category`/`culpritCategory`). If any existing test fails to compile because it constructs a `ContentBlock`/`Spike` literal, add the required `category`/`culpritCategory` field to that literal.

- [ ] **Step 8: Commit**

```bash
git add src/types.ts src/categories.ts src/parser.ts src/attributor.ts tests/categories.test.ts
git commit -m "feat: category data model + session-wide category breakdown"
```

---

### Task 2: Attribution fix — credit the model's own output

**Files:**
- Modify: `src/parser.ts` (build previous-turn model-output blocks; prepend to `enteringBlocks`)
- Create: `tests/fixtures/authoring-spike.jsonl`
- Test: `tests/parser.test.ts` (add cases), `tests/attributor.test.ts` (add case)

**Interfaces:**
- Consumes: `AUTHORING_TOOLS`, `authoredText`, `authoringLabel` from `categories.ts`.
- Produces: each turn's `enteringBlocks` now begins with the previous assistant turn's model-output blocks (a `Reasoning` block for its text, one `Authoring` block per authoring tool_use), followed by the intervening user/tool_result blocks.

- [ ] **Step 1: Write the failing parser test (append to `tests/parser.test.ts`)**

```typescript
describe("model output enters the next turn's context", () => {
  it("prepends the previous turn's reasoning and authored content, categorized, to enteringBlocks", () => {
    const lines = [
      JSON.stringify({
        type: "assistant",
        isSidechain: false,
        message: {
          usage: { input_tokens: 100, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 10 },
          content: [
            { type: "text", text: "I will write the file" },
            { type: "tool_use", id: "w1", name: "Write", input: { file_path: "/repo/plan.md", content: "Z".repeat(4000) } },
          ],
        },
      }),
      JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "w1", content: "File created successfully" }] } }),
      JSON.stringify({
        type: "assistant",
        isSidechain: false,
        message: {
          usage: { input_tokens: 50, cache_creation_input_tokens: 0, cache_read_input_tokens: 200, output_tokens: 5 },
          content: [{ type: "text", text: "done" }],
        },
      }),
    ];
    const s = parseLines(lines);
    const blocks = s.turns[1].enteringBlocks;
    const authoring = blocks.find((b) => b.category === "Authoring");
    const reasoning = blocks.find((b) => b.category === "Reasoning");
    expect(authoring).toBeDefined();
    expect(authoring!.kind).toBe("model_output");
    expect(authoring!.label).toBe("wrote plan.md");
    expect(authoring!.estTokens).toBe(1000); // 4000 chars / 4
    expect(reasoning).toBeDefined();
    expect(reasoning!.kind).toBe("model_output");
    // the tiny "File created" tool_result is Other, not Authoring
    expect(blocks.find((b) => b.category === "Other")).toBeDefined();
  });

  it("first turn has no previous output prepended", () => {
    const lines = [
      JSON.stringify({ type: "user", message: { content: "hi" } }),
      JSON.stringify({
        type: "assistant",
        isSidechain: false,
        message: { usage: { input_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 5 }, content: [{ type: "text", text: "ok" }] },
      }),
    ];
    const s = parseLines(lines);
    expect(s.turns[0].enteringBlocks.every((b) => b.kind !== "model_output")).toBe(true);
  });
});
```

- [ ] **Step 2: Write the failing attributor test + fixture**

Create `tests/fixtures/authoring-spike.jsonl` exactly as below. The `content` string is 158 characters, so the Authoring block's `estTokens` (≈40) clearly exceeds the reasoning text (`"writing the plan"`, 16 chars → 4) and the tiny `"File created successfully"` result (25 chars → 6) — making Authoring the unambiguous top block:

```
{"type":"assistant","isSidechain":false,"message":{"usage":{"input_tokens":5000,"cache_creation_input_tokens":0,"cache_read_input_tokens":0,"output_tokens":10000},"content":[{"type":"text","text":"writing the plan"},{"type":"tool_use","id":"w1","name":"Write","input":{"file_path":"/repo/plan.md","content":"plan line one plan line two plan line three plan line four plan line five plan line six plan line seven plan line eight plan line nine plan line ten done"}}]}}
{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"w1","content":"File created successfully"}]}}
{"type":"assistant","isSidechain":false,"message":{"usage":{"input_tokens":200,"cache_creation_input_tokens":40000,"cache_read_input_tokens":5000,"output_tokens":5},"content":[{"type":"text","text":"done"}]}}
```

Add to `tests/attributor.test.ts`:

```typescript
it("credits a big authored file as the culprit, categorized Authoring", () => {
  const spikes = findSpikes(parseTranscript(fixture("authoring-spike.jsonl")));
  expect(spikes[0].turn).toBe(1);
  expect(spikes[0].deltaTokens).toBe(40200); // exact: (200+40000+5000) - 5000
  expect(spikes[0].culpritCategory).toBe("Authoring");
  expect(spikes[0].culpritLabel).toBe("wrote plan.md");
});
```

- [ ] **Step 3: Run the tests to verify they fail**

Run: `npx vitest run tests/parser.test.ts tests/attributor.test.ts`
Expected: FAIL — no `Authoring`/`model_output` blocks exist yet (the parser does not build model output).

- [ ] **Step 4: Update `src/parser.ts` to build and prepend model-output blocks**

Extend the import from `categories.js` (added in Task 1) to also bring in the helpers:

```typescript
import { AUTHORING_TOOLS, authoredText, authoringLabel, categorizeToolResult } from "./categories.js";
```

Add this helper after `labelFor` (near line 28):

```typescript
function buildOutputBlocks(text: string, toolUses: ToolUseRef[]): ContentBlock[] {
  const blocks: ContentBlock[] = [];
  const trimmed = text.trim();
  if (trimmed.length > 0) {
    blocks.push({
      kind: "model_output",
      category: "Reasoning",
      label: "planning & explanation",
      chars: trimmed.length,
      estTokens: estTokens(trimmed.length),
    });
  }
  for (const tu of toolUses) {
    if (!AUTHORING_TOOLS.has(tu.name)) continue;
    const payload = authoredText(tu.name, tu.input);
    blocks.push({
      kind: "model_output",
      category: "Authoring",
      label: authoringLabel(tu.name, tu.input),
      chars: payload.length,
      estTokens: estTokens(payload.length),
    });
  }
  return blocks;
}
```

In `parseLines`, add a `prevOutputBlocks` accumulator next to `pending` (near line 33):

```typescript
  let pending: ContentBlock[] = [];
  let prevOutputBlocks: ContentBlock[] = [];
```

Replace the turn-push block (currently lines 105-113) so each turn's `enteringBlocks` leads with the previous turn's output, and this turn's output becomes `prevOutputBlocks`:

```typescript
    turns.push({
      index: index++,
      contextTokens: u.input + u.cacheCreation + u.cacheRead,
      usage: u,
      toolUses,
      text,
      enteringBlocks: [...prevOutputBlocks, ...pending],
    });
    prevOutputBlocks = buildOutputBlocks(text, toolUses);
    pending = [];
```

- [ ] **Step 5: Run the tests to verify they pass**

Run: `npx vitest run tests/parser.test.ts tests/attributor.test.ts`
Expected: PASS. Then run the full suite:

Run: `npx vitest run`
Expected: PASS. If a prior attributor test now sees a second block and its `estimated`/`culpritEstTokens` expectation shifts, update that expectation to the correct new value (the delta is unchanged; only the block set grew). The `read-spike.jsonl` case is unaffected (its turn 0 emits no text and no authoring, so no model-output block is prepended).

- [ ] **Step 6: Commit**

```bash
git add src/parser.ts tests/parser.test.ts tests/attributor.test.ts tests/fixtures/authoring-spike.jsonl
git commit -m "feat: attribute context growth to the model's own reasoning and authored output"
```

---

### Task 3: Render the category breakdown and category-labeled culprits

**Files:**
- Modify: `src/report.ts` (add `renderCategoryBreakdown`; category-prefix culprits; `renderReport` takes breakdown)
- Modify: `src/cli.ts` (compute breakdown; pass to `renderReport`)
- Test: `tests/report.test.ts` (add cases; update `renderReport` call)

**Interfaces:**
- Consumes: `CategoryBreakdown`, `computeCategoryBreakdown`, `Spike.culpritCategory`.
- Produces:
  - `renderCategoryBreakdown(breakdown: CategoryBreakdown[]): string`
  - `renderReport(session, tl, spikes, breakdown, items)` — new 5th-position `breakdown` param, section placed after the spike table and before dead weight.
  - Spike culprit renders as `"<Category> — <label>"` (or `"unattributed"` when there was no block).

- [ ] **Step 1: Write the failing test (update `tests/report.test.ts`)**

Add an import for the new function and `computeCategoryBreakdown`:

```typescript
import { renderCategoryBreakdown } from "../src/report.js";
import { computeCategoryBreakdown } from "../src/categories.js";
```

Add these tests:

```typescript
describe("category breakdown rendering", () => {
  it("renders ranked categories with est tag, percent, and a total line", () => {
    const s = parseTranscript(fixture("authoring-spike.jsonl"));
    const out = renderCategoryBreakdown(computeCategoryBreakdown(s));
    expect(out).toContain("Token spend by category (est)");
    expect(out).toContain("Authoring");
    expect(out).toContain("%");
    expect(out).toContain("total introduced");
  });

  it("spike culprit is prefixed with its category", () => {
    const s = parseTranscript(fixture("authoring-spike.jsonl"));
    const spikes = findSpikes(s);
    const table = renderSpikeTable(spikes);
    expect(table).toContain("Authoring — wrote plan.md");
  });
});
```

Update the existing `renderReport composes...` test to pass the breakdown as the new 5th argument:

```typescript
  it("renderReport composes all sections without throwing on empty input", () => {
    const s = parseTranscript(fixture("normal-growth.jsonl"));
    const tl = buildTimeline(s);
    const out = renderReport(s, tl, findSpikes(s), computeCategoryBreakdown(s), findDeadWeight(s));
    expect(out).toContain("Context growth");
    expect(out).toContain("Token spend by category");
    expect(out).toContain("Summary");
  });
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/report.test.ts`
Expected: FAIL — `renderCategoryBreakdown` is not exported and `renderReport` has the old arity.

- [ ] **Step 3: Update `src/report.ts`**

Update the type import to include `CategoryBreakdown`:

```typescript
import type { CategoryBreakdown, DeadWeightItem, ParsedSession, Spike, Timeline } from "./types.js";
```

Replace `renderSpikeTable` so the culprit is category-prefixed:

```typescript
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
```

Add `renderCategoryBreakdown` (place after `renderSpikeTable`):

```typescript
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
```

Replace `renderReport` to take and place the breakdown (after spikes, before dead weight):

```typescript
export function renderReport(
  session: ParsedSession,
  tl: Timeline,
  spikes: Spike[],
  breakdown: CategoryBreakdown[],
  items: DeadWeightItem[],
): string {
  const header = `Session: ${session.sessionName} · ${session.eventCount} events · ${session.turns.length} turns · peak ${formatTokens(tl.peak.tokens)} tokens`;
  return [
    header,
    "",
    renderTimeline(tl),
    "",
    renderSpikeTable(spikes),
    "",
    renderCategoryBreakdown(breakdown),
    "",
    renderDeadWeight(items),
    "",
    renderSummary(session, tl),
  ].join("\n");
}
```

- [ ] **Step 4: Update `src/cli.ts` to compute and pass the breakdown**

Add the import near the other `./` imports:

```typescript
import { computeCategoryBreakdown } from "./categories.js";
```

In `main`, compute the breakdown and pass it to `renderReport`. Replace the block that builds the report (the lines that call `findSpikes` / `findDeadWeight` / `renderReport`) with:

```typescript
    const session = parseTranscript(path);
    const tl = buildTimeline(session);
    const spikes = findSpikes(session, opts.top);
    const breakdown = computeCategoryBreakdown(session);
    const dead = findDeadWeight(session);
    console.log(renderReport(session, tl, spikes, breakdown, dead));
```

- [ ] **Step 5: Run the tests to verify they pass**

Run: `npx vitest run tests/report.test.ts`
Expected: PASS. Then the full suite:

Run: `npx vitest run`
Expected: PASS — all tests green.

- [ ] **Step 6: Commit**

```bash
git add src/report.ts src/cli.ts tests/report.test.ts
git commit -m "feat: render token-spend-by-category section and category-labeled culprits"
```

---

### Task 4: README + build/smoke verification

**Files:**
- Modify: `README.md`

**Interfaces:** consumes the finished feature; produces docs.

- [ ] **Step 1: Update `README.md` "What it reports" section**

Add a bullet after the existing "Biggest spikes" bullet:

```markdown
- **Token spend by category** — a session-wide breakdown of where tokens went by
  kind of work: Ingestion (files/searches read in), Execution (Bash/test output),
  Subagent (Task/Agent results), Authoring (content the model wrote), Reasoning
  (the model's planning/explanation), Conversation (your messages), Other.
  Authoring and Reasoning are anchored to the model's measured output tokens; the
  rest are `chars/4` estimates (all labeled `est`). Spike culprits are labeled with
  their category, e.g. `Authoring — wrote plan.md`.
```

- [ ] **Step 2: Commit**

```bash
git add README.md
git commit -m "docs: document token-spend-by-category reporting"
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
Expected: the report now includes a "Token spend by category (est)" section and category-prefixed spike culprits, on a real transcript.

---

## Self-Review Notes

- **Spec coverage:** taxonomy → Task 1 (`categories.ts` mapping) + Global Constraints; anchored authoring/reasoning split → Task 1 `computeCategoryBreakdown`; the root-cause attribution fix (previous-turn model output in `enteringBlocks`) → Task 2; category-prefixed culprits + breakdown section → Task 3; edge cases (unmapped→Other, output-without-content→Reasoning, first turn, empty session guarded denominator, missing authored field→JSON.stringify) → Tasks 1–2; README → Task 4. Every spec section maps to a task.
- **Placeholder scan:** none — every step has concrete code and exact commands. (The one fixture-sizing note in Task 2 Step 2 is an explicit instruction to use a 4000-char `content`, not a placeholder.)
- **Type consistency:** `Category`, `CategoryBreakdown`, `ContentBlock.category`, `ContentBlock.kind "model_output"`, `Spike.culpritCategory` all defined in Task 1 and used consistently in Tasks 2–3; helper names (`AUTHORING_TOOLS`, `categorizeToolResult`, `authoredText`, `authoringLabel`, `computeCategoryBreakdown`, `renderCategoryBreakdown`) match across tasks; `renderReport` 5-arg signature updated in both `report.ts` and `cli.ts` and the `report.test.ts` call.
