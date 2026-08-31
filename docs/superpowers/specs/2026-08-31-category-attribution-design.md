# Context Profiler — Category Attribution (Feature 2)

**Date:** 2026-08-31
**Status:** Approved for planning
**Builds on:** 2026-08-15-context-profiler-design.md (the base tool)

## Purpose

Make the profiler answer two questions the base tool cannot:

1. **"What *kind* of work is my context being spent on?"** — a session-wide
   breakdown of tokens by category (Ingestion, Execution, Subagent, Conversation,
   Authoring, Reasoning, Other).
2. **"What actually caused this spike?"** — spike culprits that name the *category*
   and a clear cause, instead of an opaque `Write 2026-08-…`.

### The root problem this fixes

The base attributor only measures **incoming tool results**. When the model writes a
large file, the `tool_result` is tiny ("File created"), but the real cost — the
authored content — lives in the model's **output** (`output_tokens`), which the base
tool never attributes. So a big authoring spike gets mislabeled as a trivial `Write`.
This feature attributes context growth across **both** incoming results **and the
previous turn's model output**, each tagged with a category.

## Category taxonomy

| Category | Source |
|---|---|
| **Ingestion** | `Read`, `Grep`, `Glob`, `LS`, `WebFetch`, `WebSearch`, `NotebookRead` results |
| **Execution** | `Bash`, `BashOutput` results |
| **Subagent** | `Task`, `Agent` results |
| **Conversation** | user text messages |
| **Authoring** | `Write`, `Edit`, `MultiEdit`, `NotebookEdit` — content the model wrote |
| **Reasoning** | the model's own text blocks |
| **Other** | anything unmapped (`Skill`, `AskUserQuestion`, `TodoWrite`, …) — never dropped |

## Accounting model

- **Authoring & Reasoning** are model output. Each assistant turn's total output is
  **measured** (`usage.output_tokens`). Split it between reasoning-text and
  authored-content by their **character share**. These two large categories are thus
  anchored to a real number, not pure `chars/4` guessing.
  - Authored payload is measured from the specific field: `Write.content`,
    `Edit.new_string`, `MultiEdit` = sum of `edits[].new_string`, `NotebookEdit`
    from its source field; fall back to `JSON.stringify(input)` when the field is
    absent. Reasoning payload = the turn's `text` blocks.
  - Non-authoring tool_use args (a `Read`'s `file_path`, a `Bash`'s `command`) are
    negligible in char count and are ignored when splitting output; the split is
    reasoning-vs-authoring only.
- **Ingestion / Execution / Subagent / Conversation** are incoming content, sized by
  `chars/4` (the estimator the base tool already uses).
- All category numbers are labeled **est** in output.

### Category breakdown semantics

The breakdown is **cumulative tokens introduced across the session** — what was
"spent" generating or pulling in content. Because of re-reads and compaction, the
total can exceed the final context-window size. This is the "spend" view the user
asked for, and is stated explicitly in the output ("total introduced").

### Spike attribution

Each assistant turn's `enteringBlocks` is redefined to include:
1. the **previous** assistant turn's output blocks (reasoning text + authored
   content), each categorized, and
2. the intervening user / tool_result blocks (categorized by originating tool).

The exact measured delta is apportioned across these blocks by `chars/4` share
(unchanged mechanism); the largest block is the culprit, now labeled
`"<Category> — <detail>"`. `estimated` stays true when >1 block contributed.

## Architecture

| Unit | Change |
|---|---|
| `types.ts` | Add `Category` union type; add `category: Category` to `ContentBlock`; add `CategoryBreakdown` interface `{ category: Category; tokens: number; pct: number; note: string }`. |
| `categories.ts` (**new**) | `categorize(kind, toolName?) → Category` mapping; `computeCategoryBreakdown(session) → CategoryBreakdown[]` (session-wide totals, output-anchored authoring/reasoning split, sorted desc). |
| `parser.ts` | Tag every `ContentBlock` with `category`; prepend the previous assistant turn's output blocks (reasoning + authoring, sized/categorized) to each turn's `enteringBlocks`. |
| `attributor.ts` | No logic change; culprit label gains its category prefix from the block. Verify `Spike.culpritLabel` renders `"<Category> — <detail>"`. |
| `report.ts` | Add `renderCategoryBreakdown(breakdown)`; category-prefix the spike culprit. Wire into `renderReport`. |
| `cli.ts` | `renderReport` already composes all sections; pass the breakdown through. |

Each unit keeps a single responsibility; one new focused file (`categories.ts`).

## Output

New section, after the spike table:

```
Token spend by category (est)
  Authoring    ██████████████   14.4k   32%   content written to files
  Subagent     ██████████       10.7k   24%   Task/Agent results
  Reasoning    ███████           7.0k   16%   model planning & explanation
  Execution    ██████            5.8k   13%   Bash / test output
  Ingestion    ████              4.1k    9%   files & searches read in
  Conversation █                 2.5k    6%   your messages
  Other        ▏                 0.4k    1%   skills, prompts, etc.
                                 ─────
                                 44.9k   total introduced
```

Upgraded spike culprits:

```
  1  t14     +14,400    Authoring — wrote 2026-08-15-context-profiler.md
  2  t28     +10,700    Subagent — Task "review Task 4" returned  (~10k est)
  3  t9       +5,800    Execution — Bash "npm test"
```

## Edge cases

- **Unmapped tool** → `Other`; a never-before-seen tool lands there, no crash.
- **`output_tokens` with no content blocks** → attribute to `Reasoning`; skip if 0.
- **First turn** — no previous output; only its own incoming/fixed-overhead blocks.
- **Empty session / all-Other** — breakdown renders what exists; percentage uses a
  guarded denominator (no divide-by-zero).
- **Missing authored field** — fall back to `JSON.stringify(input)` for size.

## Testing (TDD)

- `categorize()` — each tool name → expected category; unknown → `Other`.
- `computeCategoryBreakdown()` — fixture with Write + Bash + Read + reasoning text →
  assert per-category tokens; assert Authoring+Reasoning ≈ the turn's `output_tokens`
  (anchor check); assert percentages sum to ~100.
- `parser` — previous-turn output appears in the next turn's `enteringBlocks`, with
  correct categories.
- `attributor` — a large authored file is the #1 culprit, labeled `Authoring`, not
  the tiny `Write` result.
- `report` — category section renders ranked, `est`-tagged, with the total line;
  spike culprit shows the category prefix.
- Update existing `attributor` / `deadweight` expectations affected by the richer
  `enteringBlocks` (some spikes gain a second block → `estimated` flips true).

## Scope guardrails (this feature = exactly this)

Out of scope (later, not now): cost/$ estimates, a per-turn/phase timeline of
categories, user-configurable category mapping, splitting Ingestion into
search-vs-read.
