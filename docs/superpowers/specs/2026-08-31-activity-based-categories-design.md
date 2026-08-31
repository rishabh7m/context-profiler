# Context Profiler — Activity-Based Category Attribution (Feature 3)

**Date:** 2026-08-31
**Status:** Approved for planning
**Builds on:** 2026-08-31-category-attribution-design.md

## Problem

The category breakdown over-counts **Reasoning**. It splits each turn's
`output_tokens` between only Reasoning and Authoring, so *every* model output that
isn't a `Write`/`Edit` body falls into Reasoning — including subagent dispatch
prompts, tool arguments, and conversational text. On a subagent-heavy session this
inflates Reasoning to ~75%, when most of it is really the model *writing prompts to
drive subagents*. The biggest number in the report is the least accurate one.

## Fix (keep the same 7 categories — simple and clear)

Make each category mean **all tokens for that kind of work — whether the model wrote
them or received them.** Attribute each piece of the model's output to the activity
it belongs to, using the same tool→category mapping:

| Category | Now counts |
|---|---|
| **Subagent** | `Task`/`Agent` results **+ the dispatch prompts the model wrote** |
| **Execution** | `Bash` output **+** the commands |
| **Ingestion** | file/search results **+** the read arguments |
| **Authoring** | file content the model wrote (`Write`/`Edit`/`MultiEdit`/`NotebookEdit`) |
| **Reasoning** | **only** the model's own explanation/planning text |
| **Conversation** | your messages |
| **Other** | everything unmapped |

No new category. `Reasoning` finally means just the model thinking out loud.

## Mechanism

Each assistant turn's measured `output_tokens` is split across the turn's **output
components** by character share, each component attributed to its activity category:

- the turn's text → `Reasoning`
- each authoring tool_use → `Authoring` (chars = authored payload)
- each `Task`/`Agent` tool_use → `Subagent` (chars = `JSON.stringify(input)` — the prompt)
- each `Bash` tool_use → `Execution`; each ingestion tool_use → `Ingestion` (chars = `JSON.stringify(input)`, tiny)
- anything else → `Other`

If a turn has output but no component chars, all output → `Reasoning` (unchanged).

### Consistency with spike culprits

The parser's previous-turn "model output" blocks (used for spike attribution) are
derived from the **same** `outputComponents`, but only blocks in the meaningful
model-generated categories — `Reasoning`, `Authoring`, `Subagent` — are emitted
(a `Bash` command / `Read` args are negligible and would only add noise to culprit
ranking). So a spike caused by a big dispatch prompt now reads
`Subagent — dispatched Agent: <desc>` instead of being mislabeled Reasoning.

## Architecture (refactor, DRY)

| Unit | Change |
|---|---|
| `categories.ts` | Add `categorizeToolUse(name)`; move `labelFor` here (from parser); add `outputLabel`, `OutputComponent`, `outputComponents(text, toolUses)`; rewrite `computeCategoryBreakdown` to split output across all components by activity. |
| `parser.ts` | Import `labelFor`, `outputComponents` from `categories.ts`; `buildOutputBlocks` = `outputComponents(...)` filtered to `{Reasoning, Authoring, Subagent}`, mapped to `model_output` blocks. Drop its local `labelFor`. |
| `attributor.ts`, `report.ts`, `cli.ts` | No change — they already consume `category`/`culpritCategory`. |

`outputComponents` is the single source of truth for how output is split, shared by
the breakdown (anchored to `output_tokens`) and the spike blocks (`chars/4`).

## Edge cases

- A turn with a huge `Task` prompt and little text → output attributed to `Subagent`.
- `read-spike` fixture (turn 0 = a `Read`, no text) → its `Ingestion` component is
  filtered out of spike blocks, so that turn emits no `model_output` block (existing
  `estimated: false` assertion still holds).
- Empty output / no components → all to `Reasoning`.
- Authoring-tool **results** stay `Other` (tiny confirmations); the authored content
  is counted from the tool_use output. No double count.

## Testing (TDD)

- `categorizeToolUse()` — `Task`→Subagent, `Bash`→Execution, `Read`→Ingestion,
  `Write`→Authoring, unknown→Other.
- `outputComponents()` — a turn with text + `Write` + `Task` yields Reasoning +
  Authoring + Subagent components with correct chars/labels.
- `computeCategoryBreakdown()` — a turn whose output is mostly a big `Task` prompt
  attributes that output to **Subagent**, not Reasoning (the regression this fixes);
  the existing Write-only anchor test still yields 9000/1000.
- `parser` — `buildOutputBlocks` emits a `Subagent` block for a `Task` tool_use and
  no block for a lone `Read` (filtered).
- Confirm the full existing suite stays green (read-spike `estimated:false` holds).

## Scope guardrails

Out of scope: per-turn category timeline, cost/$; a separate "Orchestration"
category (folded into Subagent by decision); splitting Ingestion into search-vs-read.
