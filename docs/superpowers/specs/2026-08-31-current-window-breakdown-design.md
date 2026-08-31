# Context Profiler — Current Window Breakdown (Feature 4)

**Date:** 2026-08-31
**Status:** Approved for planning
**Builds on:** 2026-08-31-activity-based-categories-design.md

## Purpose

Add a snapshot of **what is in the context window right now** — the last turn's
window composition by category — answering "what's eating my limit *right now*."
This differs from the existing "Token spend by category," which is **cumulative**
(everything ever introduced, can exceed the window). The new section is a live
composition that sums to the **measured** current window.

## Mechanism

- **Target turn:** the last turn (current window). (`--peak` deferred.)
- **Window total is measured exactly:** `windowTokens = contextTokens[last]` (= input
  + cache_read + cache_creation). This is the anchor.
- **Content still live:** context accumulates until a compaction wipes it. Find the
  most recent compaction at or before the target (reuse `Timeline.compactions`); the
  segment start is that turn (or 0 if none). Sum every `enteringBlock`'s `estTokens`
  by category from the segment start through the last turn — including `model_output`
  blocks, since the model's own output is live in the window too.
- **Baseline (System & tools):** the residual `windowTokens − summedContent`. This is
  the fixed system prompt + tool/MCP schemas (and, after a compaction, the summary),
  which are real window occupants not tied to any activity. Shown as its own row so
  the section adds up exactly to the measured window.
- **Over-estimate guard:** if summed content exceeds `windowTokens` (chars/4 can
  overshoot), scale the content categories by `windowTokens / summedContent` and set
  baseline to 0, so rows always sum to the measured window.

All content numbers are estimates (`est`); the window total and baseline are anchored
to the measured window.

## Output

Placed after the growth timeline, before the spike table (reading order: how big →
what's in it now → what caused the jumps → cumulative spend → dead weight → summary):

```
Current context window (turn 214 · 118k tokens, est)
  Reasoning        ██████     35k   30%
  Subagent         █████      28k   24%
  System & tools   ████       24k   20%   system prompt + tool schemas
  Authoring        ███        15k   13%
  Ingestion        ██          9k    8%
  Execution        █           5k    4%
  Conversation     ▏           2k    2%
                              118k   in context now (measured)
```

## Architecture

| Unit | Change |
|---|---|
| `types.ts` | Add `WindowBreakdown` (`{ turn, windowTokens, rows: { label, tokens, pct, note }[] }`). |
| `windowbreakdown.ts` (**new**) | `computeWindowBreakdown(session, timeline): WindowBreakdown \| null` — the segment-sum + baseline + scaling logic. |
| `report.ts` | Add `renderWindowBreakdown(wb)`; place it in `renderReport` after the timeline. `renderReport` gains a `window` param. |
| `cli.ts` | Compute `computeWindowBreakdown(session, tl)`; pass to `renderReport`. |

Reuses `Category`, the category `NOTES`, and `Timeline.compactions`. No change to the
cumulative breakdown, attributor, parser, or dead weight.

## Edge cases

- **Empty session** (no turns) → `computeWindowBreakdown` returns `null`; the report
  omits the section.
- **No compaction** → segment start = turn 0; the sum is the whole session's content
  (accurate, since nothing was evicted).
- **Compaction present** → segment starts at the last compaction turn; pre-compaction
  content is excluded (approximate — the baseline absorbs the compaction summary).
- **Over-estimated content** → scale content to fit `windowTokens`, baseline = 0.
- **Zero-token categories** → dropped from the rows.

## Testing (TDD)

- `computeWindowBreakdown` on a no-compaction session → rows sum to the measured
  `windowTokens`; baseline = windowTokens − content; categories from the summed
  entering blocks (including model_output).
- With a compaction → segment starts after the compaction; pre-compaction content is
  excluded (a block before the drop does not appear in the totals).
- Over-estimate case → content scaled down, baseline 0, rows sum to windowTokens.
- Empty session → returns `null`.
- `report` → renders "Current context window" header, a "System & tools" row, and the
  "in context now (measured)" total; omitted when `null`.

## Scope guardrails

Out of scope: `--peak` target selection, a windowed timeline of composition over time,
per-message eviction modeling beyond compaction, cost/$.
