# Activity-Based Category Attribution Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Attribute the model's output tokens to the *activity* they belong to (Subagent dispatch prompts → Subagent, Bash commands → Execution, etc.) so "Reasoning" means only the model's own text — fixing the inflated Reasoning number without adding a category.

**Architecture:** Introduce `outputComponents(text, toolUses)` in `categories.ts` as the single source of truth for splitting a turn's output by activity. `computeCategoryBreakdown` splits `output_tokens` across those components; `parser.buildOutputBlocks` reuses the same components (filtered to the meaningful model-generated categories) for spike attribution. Same 7 categories, no interface changes to attributor/report/cli.

**Tech Stack:** Node ≥18, TypeScript strict, Vitest. No runtime deps beyond Node built-ins.

## Global Constraints

- **Same 7 categories, no new one:** Ingestion, Execution, Subagent, Conversation, Authoring, Reasoning, Other.
- **Activity mapping for an invoked tool (`categorizeToolUse`):** Authoring tools (`Write, Edit, MultiEdit, NotebookEdit`) → Authoring; `Task, Agent` → Subagent; `Read, Grep, Glob, LS, WebFetch, WebSearch, NotebookRead` → Ingestion; `Bash, BashOutput` → Execution; else → Other.
- **`categorizeToolResult` is unchanged** — authoring-tool *results* stay Other (tiny confirmations); no double count.
- **Output split:** each turn's `usage.output` is split across `outputComponents` by character share; component chars = authored payload for authoring tools, else `JSON.stringify(input).length`; text → Reasoning. If no component chars but output>0 → all to Reasoning.
- **Spike blocks:** `buildOutputBlocks` emits `model_output` blocks only for components in `{Reasoning, Authoring, Subagent}` (others are negligible tool args and would only add culprit-ranking noise).
- **`estTokens = Math.round(chars / 4)`.**
- **The user runs all `npm` commands.** Subagents MAY run `npx vitest` / `npx tsc` but NOT any `npm` command.
- **Commit after every task.**

---

### Task 1: Activity-based output attribution

**Files:**
- Modify: `src/categories.ts`
- Modify: `src/parser.ts`
- Test: `tests/categories.test.ts`, `tests/parser.test.ts`

**Interfaces:**
- Consumes: `ParsedSession`, `AssistantTurn`, `ToolUseRef`, `Category`, `ContentBlock`.
- Produces (from `categories.ts`): `categorizeToolUse(name: string): Category`, `labelFor(name, input): string` (moved here from parser, now exported), `outputLabel(name, input, category): string`, `interface OutputComponent { category: Category; label: string; chars: number }`, `outputComponents(text: string, toolUses: ToolUseRef[]): OutputComponent[]`. `computeCategoryBreakdown` now activity-split.

- [ ] **Step 1: Write the failing tests**

Update the import line at the top of `tests/categories.test.ts` to add the new exports:

```typescript
import { categorizeToolResult, categorizeToolUse, authoredText, outputComponents, computeCategoryBreakdown } from "../src/categories.js";
```

Add these tests to `tests/categories.test.ts`:

```typescript
describe("categorizeToolUse", () => {
  it("maps an invoked tool to its activity category", () => {
    expect(categorizeToolUse("Task")).toBe("Subagent");
    expect(categorizeToolUse("Agent")).toBe("Subagent");
    expect(categorizeToolUse("Bash")).toBe("Execution");
    expect(categorizeToolUse("Read")).toBe("Ingestion");
    expect(categorizeToolUse("Write")).toBe("Authoring");
    expect(categorizeToolUse("TodoWrite")).toBe("Other");
  });
});

describe("outputComponents", () => {
  it("splits a turn's output into reasoning, authoring, and subagent components", () => {
    const comps = outputComponents("thinking about it", [
      { id: "w", name: "Write", input: { file_path: "/a.md", content: "hello" } },
      { id: "t", name: "Task", input: { description: "review task 4", prompt: "do the review" } },
    ]);
    const byCat = Object.fromEntries(comps.map((c) => [c.category, c]));
    expect(byCat.Reasoning.chars).toBe("thinking about it".length);
    expect(byCat.Authoring.chars).toBe(5); // "hello"
    expect(byCat.Authoring.label).toBe("wrote a.md");
    expect(byCat.Subagent.label).toContain("review task 4");
    expect(byCat.Subagent.chars).toBeGreaterThan(0);
  });
});

describe("computeCategoryBreakdown activity split", () => {
  it("attributes output dominated by a Task prompt to Subagent, not Reasoning", () => {
    const bigPrompt = "x".repeat(2000);
    const session: ParsedSession = {
      sessionName: "s",
      eventCount: 0,
      sidechainTurnCount: 0,
      turns: [
        turn({
          usage: { input: 0, cacheCreation: 0, cacheRead: 0, output: 10000 },
          text: "go",
          toolUses: [{ id: "t1", name: "Task", input: { description: "d", prompt: bigPrompt } }],
        }),
      ],
    };
    const by = Object.fromEntries(computeCategoryBreakdown(session).map((r) => [r.category, r.tokens]));
    expect(by.Subagent).toBeGreaterThan(9000); // the prompt dominates the output
    expect(by.Reasoning ?? 0).toBeLessThan(100);
  });
});
```

(The existing `computeCategoryBreakdown` anchor test — a Write-only turn — must still assert Authoring 9000 / Reasoning 1000, since a Write-only turn's components are unchanged.)

Add this test to `tests/parser.test.ts`:

```typescript
describe("output blocks attribute by activity", () => {
  it("emits a Subagent block for a Task dispatch and no block for a lone Read", () => {
    const lines = [
      JSON.stringify({ type: "assistant", isSidechain: false, message: { usage: { input_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 5 }, content: [{ type: "tool_use", id: "t1", name: "Task", input: { description: "review", prompt: "p".repeat(400) } }] } }),
      JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "result" }] } }),
      JSON.stringify({ type: "assistant", isSidechain: false, message: { usage: { input_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 50, output_tokens: 5 }, content: [{ type: "tool_use", id: "r1", name: "Read", input: { file_path: "/x.ts" } }] } }),
      JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "r1", content: "src" }] } }),
      JSON.stringify({ type: "assistant", isSidechain: false, message: { usage: { input_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 60, output_tokens: 5 }, content: [{ type: "text", text: "done" }] } }),
    ];
    const s = parseLines(lines);
    // turn 1 carries turn 0's output: a Subagent block for the Task dispatch
    expect(s.turns[1].enteringBlocks.some((b) => b.kind === "model_output" && b.category === "Subagent")).toBe(true);
    // turn 2 carries turn 1's output: turn 1 was a lone Read (Ingestion) -> filtered, no model_output block
    expect(s.turns[2].enteringBlocks.some((b) => b.kind === "model_output")).toBe(false);
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/categories.test.ts tests/parser.test.ts`
Expected: FAIL — `categorizeToolUse` / `outputComponents` are not exported; the Task-prompt breakdown routes to Reasoning; no Subagent output block is emitted.

- [ ] **Step 3: Update `src/categories.ts`**

Replace the top two lines (the type import) with (adds `basename` and `ToolUseRef`):

```typescript
import { basename } from "node:path";
import type { Category, CategoryBreakdown, ParsedSession, ToolUseRef } from "./types.js";
```

Add `categorizeToolUse` immediately after `categorizeToolResult` (after its closing brace):

```typescript
// Activity category for a tool the model INVOKED (the output side): a Read call is
// Ingestion, a Task dispatch is Subagent, a Write is Authoring, etc. Differs from
// categorizeToolResult only for authoring tools, whose *output* is the authored content.
export function categorizeToolUse(name: string): Category {
  if (AUTHORING_TOOLS.has(name)) return "Authoring";
  if (SUBAGENT.has(name)) return "Subagent";
  if (INGESTION.has(name)) return "Ingestion";
  if (EXECUTION.has(name)) return "Execution";
  return "Other";
}
```

Add `labelFor`, `outputChars`, `outputLabel`, `OutputComponent`, and `outputComponents` after `authoringLabel` (before `computeCategoryBreakdown`):

```typescript
export function labelFor(name: string | undefined, input: Record<string, unknown> | undefined): string {
  if (!name) return "tool result";
  if (input && typeof input.file_path === "string") return `${name} ${basename(input.file_path)}`;
  if (input && typeof input.command === "string") return `${name} "${String(input.command).slice(0, 40)}"`;
  return name;
}

function outputChars(name: string, input: Record<string, unknown>): number {
  if (AUTHORING_TOOLS.has(name)) return authoredText(name, input).length;
  return JSON.stringify(input ?? "").length;
}

export function outputLabel(name: string, input: Record<string, unknown>, category: Category): string {
  if (category === "Authoring") return authoringLabel(name, input);
  if (category === "Subagent") {
    const d = typeof input.description === "string" ? input.description : "";
    return d ? `dispatched ${name}: ${d.slice(0, 40)}` : `dispatched ${name}`;
  }
  return labelFor(name, input);
}

export interface OutputComponent {
  category: Category;
  label: string;
  chars: number;
}

// Split an assistant turn's generated output into components, each attributed to the
// activity it belongs to: text -> Reasoning, a Write body -> Authoring, a Task prompt
// -> Subagent, a Bash command -> Execution, and so on.
export function outputComponents(text: string, toolUses: ToolUseRef[]): OutputComponent[] {
  const comps: OutputComponent[] = [];
  const trimmed = text.trim();
  if (trimmed.length > 0) comps.push({ category: "Reasoning", label: "planning & explanation", chars: trimmed.length });
  for (const tu of toolUses) {
    const category = categorizeToolUse(tu.name);
    const chars = outputChars(tu.name, tu.input);
    if (chars > 0) comps.push({ category, label: outputLabel(tu.name, tu.input, category), chars });
  }
  return comps;
}
```

Replace the model-output block inside `computeCategoryBreakdown` (the `if (out > 0) { ... }` block currently computing `reasoningChars`/`authoringChars`) with:

```typescript
    const out = turn.usage.output;
    if (out > 0) {
      const comps = outputComponents(turn.text, turn.toolUses);
      const base = comps.reduce((sum, c) => sum + c.chars, 0);
      if (base > 0) {
        for (const c of comps) totals[c.category] += Math.round(out * (c.chars / base));
      } else {
        totals.Reasoning += out;
      }
    }
```

- [ ] **Step 4: Update `src/parser.ts`**

Replace the `categories.js` import (line 3) with (parser no longer needs the authoring helpers directly):

```typescript
import { categorizeToolResult, labelFor, outputComponents } from "./categories.js";
```

Delete the local `labelFor` function (the `function labelFor(...) { ... }` block) — it now lives in `categories.ts`.

Replace `buildOutputBlocks` with the version that reuses `outputComponents`, filtered to the meaningful model-generated categories:

```typescript
const OUTPUT_BLOCK_CATEGORIES = new Set<string>(["Reasoning", "Authoring", "Subagent"]);

function buildOutputBlocks(text: string, toolUses: ToolUseRef[]): ContentBlock[] {
  return outputComponents(text, toolUses)
    .filter((c) => OUTPUT_BLOCK_CATEGORIES.has(c.category))
    .map((c) => ({
      kind: "model_output" as const,
      category: c.category,
      label: c.label,
      chars: c.chars,
      estTokens: estTokens(c.chars),
    }));
}
```

- [ ] **Step 5: Run the tests to verify they pass**

Run: `npx vitest run tests/categories.test.ts tests/parser.test.ts`
Expected: PASS. Then confirm compilation and the full suite:

Run: `npx tsc --noEmit`
Expected: no errors (verify `basename` is still imported/used in `parser.ts` via `parseTranscript`, and that `parser.ts` no longer references the removed helpers).

Run: `npx vitest run`
Expected: PASS — all tests green. The `read-spike` attributor test still sees `estimated: false` (its lone-Read turn 0 emits no model_output block, being filtered out). The Write-only anchor test still yields 9000/1000.

- [ ] **Step 6: Commit**

```bash
git add src/categories.ts src/parser.ts tests/categories.test.ts tests/parser.test.ts
git commit -m "feat: attribute model output by activity (subagent prompts, execution, etc.)"
```

---

### Task 2: README + build/smoke verification

**Files:**
- Modify: `README.md`

**Interfaces:** consumes the finished feature; produces docs.

- [ ] **Step 1: Update the README "Token spend by category" bullet**

Replace the existing "Token spend by category" bullet in `README.md` with this clarified version:

```markdown
- **Token spend by category** — a session-wide breakdown of where tokens went by
  kind of work. Each category counts *all* tokens for that activity, whether the
  model wrote them or received them: Ingestion (files/searches read in + the read
  args), Execution (Bash/test output + the commands), Subagent (Task/Agent results
  + the dispatch prompts the model wrote), Authoring (content the model wrote to
  files), Reasoning (the model's own planning/explanation text only), Conversation
  (your messages), Other. The split of the model's output is anchored to its
  measured output tokens; incoming content is a `chars/4` estimate (all labeled
  `est`). Spike culprits are labeled with their category, e.g.
  `Authoring — wrote plan.md` or `Subagent — dispatched Agent: review task 4`.
```

- [ ] **Step 2: Commit**

```bash
git add README.md
git commit -m "docs: clarify activity-based category semantics"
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
Expected: on a subagent-heavy session, Reasoning is now much smaller and Subagent much larger; culprits like `Subagent — dispatched Agent: ...` appear.

---

## Self-Review Notes

- **Spec coverage:** activity mapping → `categorizeToolUse` (Task 1); output split by activity → `outputComponents` + rewritten `computeCategoryBreakdown` (Task 1); consistent spike blocks filtered to `{Reasoning, Authoring, Subagent}` → `buildOutputBlocks` (Task 1); no-double-count / `categorizeToolResult` unchanged → preserved (Task 1); README semantics → Task 2. Every spec section maps to a task.
- **Placeholder scan:** none — all steps carry concrete code and commands.
- **Type consistency:** `categorizeToolUse`, `outputComponents`, `OutputComponent`, `outputLabel`, `labelFor` defined in `categories.ts` and imported by `parser.ts`; `buildOutputBlocks` returns `ContentBlock[]` with `kind: "model_output"` matching the existing type; `computeCategoryBreakdown` signature unchanged so `report.ts`/`cli.ts` are untouched.
