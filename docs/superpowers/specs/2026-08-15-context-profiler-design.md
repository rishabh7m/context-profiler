# Context Profiler — Design

**Date:** 2026-08-15
**Status:** Approved for planning

## Purpose

A CLI that reads a real Claude Code session transcript (`.jsonl`) and tells the user
two practical things:

1. **Where did my context grow, and what caused it?** — a turn-by-turn growth
   timeline with the biggest spikes attributed to specific culprits (the 38k-token
   `Read`, the giant `Bash` dump).
2. **What am I carrying that shows no evidence of being used?** — a "dead weight"
   report of wasted context (redundant re-reads, files read then never referenced
   again).

Design principle: **only surface information that changes what the user does.**
Every number is labeled `precise` or `estimated` so output is never misleading.

## The data model (why this works)

Every `assistant` event in the transcript carries a `usage` block from the API:

```
usage.input_tokens                 # uncached prompt tokens this turn
usage.cache_creation_input_tokens  # newly cached this turn
usage.cache_read_input_tokens      # context replayed from cache
usage.output_tokens
```

The full context-window occupancy at a turn is **measured, not estimated**:

```
context_at_turn = input_tokens + cache_creation_input_tokens + cache_read_input_tokens
```

- When this value **jumps**, new content entered context since the previous turn.
  The tool results + user messages added in that gap are the culprits.
- When it **drops**, a compaction / `/clear` happened.

**Honest caveat:** the *total* per-turn jump is exact. Splitting a jump across
multiple new blocks in the same gap uses a character-based token estimate
(`chars / 4`) to apportion. So "turn 12 grew 45k tokens" is exact; "~38k of it was
`foo.log`" is an estimate, and is labeled as such.

## Transcript facts (verified against real files)

- Events have a top-level `type`. Only `user`, `assistant`, `system` matter; the
  rest (`queue-operation`, `attachment`, `worktree-state`, `mode`, `last-prompt`,
  `custom-title`, `frame-link`, `relocated`) are filtered out by the parser.
- `assistant` events: `message.usage` (as above), `message.content` is a list of
  blocks including `text` and `tool_use`.
- `tool_use` block: `{ id, name, input, caller }` — `name` is the tool (`Read`,
  `Bash`, `Edit`, ...); `input` holds args (`file_path`, `command`, ...).
- `tool_result` block (inside `user` events): `{ tool_use_id, content, is_error }`
  — links back to its `tool_use` via `tool_use_id`.
- `isSidechain: true` marks subagent turns — **excluded** from the main timeline in
  v1 (counted in summary only).
- The transcript does **not** contain the available-tool list, so "tools loaded but
  never invoked" is not computable and is **out of scope**.

## Architecture — 5 small, independently-testable units

| Unit | Job | Depends on |
|---|---|---|
| `parser` | Stream `.jsonl`, filter to relevant events, yield typed records (assistant-with-usage, tool_use, tool_result, user-text). Pair each `tool_result` to its `tool_use` by id. | fs only |
| `timeline` | Build the per-turn `context_at_turn` series; detect drops (compactions). | parser output |
| `attributor` | For each turn, diff new content since previous turn; estimate tokens per new block (`chars/4`), apportion the exact measured delta, rank culprits (tool name + file/cmd + est. tokens). | parser output |
| `deadweight` | Compute wastage proxies: (a) redundant re-reads — same `file_path` `Read` 2+ times with no `Edit`/`Write` to it in between (**precise**); (b) read-then-never-referenced — a Read/tool_result whose file path or distinctive content never appears in any later assistant text or tool_use input (**estimated**). | parser output |
| `report` | Render the three growth blocks (ASCII timeline, spike table, summary) plus the dead-weight section. Tag every derived number `precise`/`est`. | timeline + attributor + deadweight |
| `cli` | Arg parsing, session auto-discovery, wiring. | all above |

Each unit is a pure function over parsed data (except `parser` doing I/O and `cli`
doing arg/discovery). No network. Fast.

## CLI interface

```bash
npx context-profiler                   # latest session in the current project dir
npx context-profiler <path/to.jsonl>   # a specific transcript
npx context-profiler --latest          # newest session across all projects
npx context-profiler --top 10          # top N spikes (default 5)
```

Session auto-discovery maps the current working directory to the
`~/.claude/projects/<slugified-cwd>/` folder and picks the most recently modified
`.jsonl`.

## Output shape

```
Session: llm-check · 1805 events · 214 turns · peak 118k tokens

Context growth (tokens per turn)
 118k ┤                              ╭──────╴
  60k ┤              ╭────────╯   ⚡    ⚡
  12k ┼─────╯          (⚡ = compaction / drop)
      └────────────────────────────────────────
      t1        t40        t90       t150   t214

Biggest context spikes
  #  turn   +Δ tokens   culprit
  1  t92     +45,200    Read  server.log         (~38k est)
  2  t145    +22,800    Bash  "npm test" output  (~21k est)
  3  t60     +18,400    Read  bundle.min.js
  ...

Dead weight (context with no evidence of use)
  precise  Read package.json ×3        redundant re-reads (turns 4, 40, 96)
  est      Read server.log  ~38k       never referenced after turn 92
  est      Bash "npm test"  ~21k       output never referenced again

Summary
  Peak context ....... 118k tokens (turn 158)
  Biggest culprit .... Read server.log (+45k, turn 92)   [est]
  Compactions ........ 2 (turns 70, 130)
  Fixed overhead ..... ~24k tokens (system + tools, turn 1)   [measured baseline]
  Sidechains ......... 3 subagent runs (excluded from timeline)
```

## Edge cases

- **Compaction / `/clear`** — `context_at_turn` drops; mark on timeline, never
  report as a negative spike.
- **Sidechains** (`isSidechain: true`) — excluded from timeline; counted in summary.
- **Missing `usage`** (interrupted/streaming rows) — skipped gracefully.
- **First turn** — reported as "fixed overhead" baseline.
- **Empty / malformed lines** — skipped; a malformed line never aborts the run.
- **No transcript found** — clear error telling the user to pass a path.

## Testing (TDD)

Small hand-crafted `.jsonl` fixtures, pure-function assertions, no network:

1. **normal-growth** — monotonically rising context → assert timeline series + no
   false compactions.
2. **compaction** — a mid-session drop → assert the drop is detected and not
   ranked as a spike.
3. **read-spike** — one big `Read` → assert it is the #1 attributed culprit.
4. **redundant-reread** — same file read 3× with no edit → assert the precise
   dead-weight entry.
5. **read-then-unreferenced** — a Read never mentioned again → assert the estimated
   dead-weight entry; and a Read that *is* later Edited → assert it is NOT flagged.

## Scope guardrails (v1 = exactly this)

Out of scope (possible later, not now): HTML report, live/watch TUI, cross-session
aggregation, a real tokenizer dependency, tools-loaded-but-never-invoked, semantic
"was this actually helpful" judgments, `--include-sidechains`.

## Stack

Node + TypeScript. Ships as an `npx`-runnable CLI. No runtime network dependency.
User runs all `npm` commands themselves.
