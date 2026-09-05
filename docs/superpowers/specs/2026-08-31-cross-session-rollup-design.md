# Context Profiler — Cross-Session Rollup (Feature 5, sub-project B)

**Date:** 2026-08-31
**Status:** Approved for planning
**Builds on:** 2026-08-31-session-insights-design.md (sub-project A). Reuses the
parser's `ToolCall` records and the insight-ranking approach, aggregated across every
session.

## Purpose

A `--all` mode that scans **every** transcript in `~/.claude/projects` and rolls up
actionable insights across the user's whole history:
- **Slowest operations across all sessions** — where wall-clock goes overall.
- **Most frequent failures across all sessions** — what fails *constantly*.
- **Biggest token consumers across all sessions.**
- **Heaviest sessions leaderboard** — drill-in pointers to the worst offenders.

Each ranking carries an **"in N sessions"** count so pervasive problems stand out
from one-off spikes.

## Data volume (verified)

~350 transcripts, ~82 MB, 12 projects, largest ~14 MB. Parsed sequentially (one file
at a time, released after extraction) — a few seconds. Unreadable/malformed files are
skipped; an empty session (no turns, no tool calls) is ignored.

## Architecture

| Unit | Change |
|---|---|
| `types.ts` | Add `CrossToolRollup`, `CrossFailureGroup`, `CrossTokenGroup`, `SessionSummary`, `CrossSessionReport`. |
| `crosssession.ts` (**new**) | `findAllTranscripts(projectsDir): string[]`; `aggregateSessions(paths): CrossSessionReport` (parse each via `parseTranscript`, `buildTimeline` for peak, merge `ToolCall`s with a per-session id for distinct-session counts). |
| `report.ts` | `renderCrossSession(report): string`; a `formatDurationLong` (h/m/s) and a home-relative path helper. |
| `cli.ts` | Add `--all` to `parseArgs`; in `main`, when set, run the cross-session path and return. |

Reuses `parseTranscript`, `buildTimeline`, `ToolCall`, `formatTokens`. No change to
the single-session report path.

### Types
```
CrossToolRollup   { name; totalMs; count; sessions; topTargets: {key; totalMs; count}[] }
CrossFailureGroup { name; key; count; sessions; reason }
CrossTokenGroup   { name; key; tokens; count; sessions }
SessionSummary    { path; peakTokens; turns }
CrossSessionReport{ sessionCount; projectCount; totalToolCalls; totalMs;
                    totalResultTokens; slowest; failures; tokenHogs; heaviest }
```

### Aggregation
- Loop paths with a numeric session id. Parse (skip on throw); skip empty sessions.
- `projectCount` = distinct parent-dir names of the parsed sessions.
- Per `ToolCall`: `totalToolCalls++`, `totalResultTokens += resultEstTokens`.
  - **slowest** (only `durationMs != null`): group by `name` → sum `totalMs`, `count`,
    add session id to a `Set`, and nested targets grouped by `key`. `totalMs +=` too.
  - **failures** (only `isError`): group by `${name}::${key}` → `count`, session-id set,
    `reason` (first non-empty).
  - **tokenHogs** (only `resultEstTokens > 0`): group by `${name}::${key}` → `tokens`,
    `count`, session-id set.
- Finalize: `sessions` = set size. slowest sorted by `totalMs` desc, top 8 (top-3
  targets each); failures by `count` desc, top 10; tokenHogs by `tokens` desc, top 10;
  heaviest by `peakTokens` desc, top 10.

## Output

```
Across 312 sessions · 12 projects · 3,204 tool calls · 9h 12m tool time · ~4.1M tool-result tokens

Slowest operations (all sessions)
  Agent    6h 40m · 420 calls · in 31 sessions
    └ (subagent dispatch)   6h 40m · 420×
  Bash     1h 05m · 900 calls · in 140 sessions
    └ npm test              18m · 62×
    └ npm run build          9m · 40×

Most frequent failures (all sessions)
  Bash  npm test    31× across 18 sessions  "exit 1"
  Edit  auth.ts     24× across 11 sessions  "string not found"

Biggest token consumers (all sessions)
  Agent  subagent results   1.2M · in 31 sessions
  Bash   npm test output     380k · in 140 sessions

Heaviest sessions (drill in: context-profiler <path>)
  1.  412k peak ·  890 turns   ~/.claude/projects/-Users-…-video-gen/769aa540….jsonl
  2.  305k peak ·  640 turns   ~/.claude/projects/-Users-…-agent-trainer/1053841c….jsonl
```

Wall-clock via `formatDurationLong` (h/m/s); tokens via `formatTokens`; heaviest
paths shown home-relative (`~/…`) so they are copy-pasteable into `context-profiler`.

## CLI

```bash
npx context-profiler --all            # scan all sessions across all projects
npx context-profiler --all --top 10   # (top applies to single-session spikes; --all uses its own fixed caps)
```
`--all` takes precedence over path/discovery: it ignores a positional path.

## Edge cases

- **No transcripts** → clear error ("no transcripts found in ~/.claude/projects").
- **Unreadable/malformed file** → skipped; the scan continues.
- **Empty session** → skipped (not counted).
- **Calls with null duration** → excluded from time rollups (still counted for tokens/
  failures/totalToolCalls).

## Testing (TDD)

- `findAllTranscripts` — a temp projects dir with two project subdirs containing
  `.jsonl` files → returns all paths; ignores non-`.jsonl` and non-dirs; missing dir →
  `[]`.
- `aggregateSessions` — two temp `.jsonl` sessions each with a `Bash npm test` call
  (one failing) → `sessionCount` 2; the Bash rollup shows `sessions: 2`; the failure
  group `count`/`sessions` aggregate across both; heaviest sorted by peak.
- `report` — `renderCrossSession` renders the header, all three rankings with
  "in/across N sessions", and the heaviest leaderboard with home-relative paths.

## Scope guardrails

Out of scope: `--project` filter, date-range filter, caching/incremental scan,
per-project sub-rollups, cost/$.
