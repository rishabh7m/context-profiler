# Context Profiler — Single-Session Insights (Feature 5, sub-project A)

**Date:** 2026-08-31
**Status:** Approved for planning
**Decomposition:** A (this) = single-session actionable insights; B (later) = cross-session rollup, reusing A's analyses.

## Purpose

Add an actionable **Insights** section to the single-session report answering:
- **What's taking the most time?** — slowest operations by wall-clock.
- **What's failing constantly?** — repeated failed tool calls, with the reason.
- **What's consuming the most tokens?** — biggest token consumers by operation.

Each insight is grouped both as a **tool-type rollup** and the **top specific
offenders** within (decision C from brainstorming).

## Data (verified against real transcripts)

- Every event carries `timestamp`. A tool call's wall-clock = `tool_result.timestamp
  − tool_use.timestamp` (includes waiting — what the user actually experiences).
- `tool_result.is_error` marks failures; the result `content` carries the error text.
- Result size (tokens) reuses the existing `chars/4` estimate.
- The parser currently **discards** timestamps and `is_error` — this feature captures
  them into a per-call record.

## Identity / normalization (the grouping key)

`toolKey(name, input)`:
- `Bash` → the command, whitespace-collapsed, first 40 chars.
- `Read`/`Edit`/`Write`/`MultiEdit`/`NotebookEdit` → file basename.
- `Task`/`Agent` → `input.description` (first 40 chars), else `input.subagent_type`.
- else → the tool name.

Same-key calls aggregate — that's how "×4" and "constantly failing" emerge.

## Architecture

| Unit | Change |
|---|---|
| `types.ts` | Add `ToolCall`; add `toolCalls: ToolCall[]` to `ParsedSession`; add `Insights` + row types. |
| `insights.ts` (**new**) | `toolKey(name, input)`; `computeInsights(session): Insights` (the three aggregations + takeaways). |
| `parser.ts` | Capture each tool call's start/end `timestamp`, `is_error`, error reason, result size, turn, and `toolKey`; emit `toolCalls`. |
| `report.ts` | `renderInsights(insights)`; place after the current-window section. `renderReport` gains an `insights` param. |
| `cli.ts` | Compute `computeInsights(session)`; pass to `renderReport`. |

### `ToolCall`
```
{ name: string; key: string; turn: number; durationMs: number | null;
  isError: boolean; errorReason: string; resultEstTokens: number }
```
`durationMs` is null when start or end timestamp is missing (skipped from time sums).
An unfinished call (no result seen) is still recorded with `durationMs: null`,
`isError: false`, `resultEstTokens: 0`.

### `Insights`
```
slowest:   ToolRollup[]      // tool types by total time, each with top targets
failures:  FailureGroup[]    // (name,key) with is_error, by count desc
tokenHogs: TokenGroup[]      // (name,key) by result tokens desc
takeaways: string[]          // 0-3 plain-language lines, only when clearly useful
```
- `ToolRollup { name; totalMs; count; avgMs; topTargets: { key; totalMs; count }[] }`
  — top ~3 targets each; tool rollups sorted by `totalMs` desc, top ~5.
- `FailureGroup { name; key; count; reason; turns: number[] }` — `reason` = first
  ~80 chars of the failing result; sorted by `count` desc, top ~8. "Repeated" =
  `count ≥ 2` (highlighted); single failures still listed.
- `TokenGroup { name; key; tokens; count }` — top ~8 by `tokens`.
- **Takeaways** from a few rules, e.g.: one tool type ≥ 50% of total wall-clock →
  "Subagents are N% of wall-clock — consider fewer/parallel dispatches"; any failure
  `count ≥ 3` → "`Edit auth.ts` failed N× — recurring." Emit nothing when no rule
  fires (no filler).

## Output (placed after the current-window section)

```
Insights

  Slowest operations
    Agent   ████████  19m · 18 calls · avg 105s
      └ review Task 4              149s
      └ final whole-branch        141s
    Bash    ██         3m · 30 calls · avg 6s
      └ npm test                   12s ×4

  Repeated failures
    Edit  auth.ts     3×  "string not found"   (turns 40, 52, 61)
    Bash  npm test    2×  exit 1               (turns 88, 90)

  Biggest token consumers
    Agent  review Task 4 result   ~11k
    Bash   npm test output        ~6k

  → Subagents are 80% of your wall-clock — consider fewer or parallel dispatches.
```

Time formatted human-friendly (`105s`, `19m`); tokens via `formatTokens`.

## Edge cases

- **Missing timestamps** → `durationMs: null`; excluded from time rollups (still
  counted for tokens/failures).
- **No failures** → the "Repeated failures" sub-part shows "(none)".
- **No tool calls** → the Insights section renders "(no tool activity)" or is omitted.
- **Async subagents** → wall-clock from dispatch to result; acceptable for v1.
- Sidechain tool calls are already excluded (main chain only).

## Testing (TDD)

- `toolKey` — Bash→command(≤40), file tools→basename, Task→description, else name.
- `parser` — a `.jsonl` with a timed Bash call and a failed Edit yields `toolCalls`
  with correct `durationMs`, `isError`, `errorReason`, `key`, `turn`.
- `computeInsights` — slowest rollup sorts by total time with nested top targets;
  failures group by (name,key) with count and reason; tokenHogs sort by tokens; a
  takeaway fires when a tool type dominates wall-clock.
- `report` — renders the three sub-parts and a takeaway; "(none)" when no failures.

## Scope guardrails (A)

Out of scope (→ B or later): cross-session rollup, cost/$, flame-graph/timeline of
time, distinguishing async subagent queue vs run time, configurable thresholds.
