# Accuracy fixes — design (short)

## Why
The first real run (session 61cfafaf, desktop app) showed numbers that are wrong in ways
that would mislead anyone acting on them. The interactive HTML report comes next and must
not make wrong numbers look authoritative, so these land first.

## Findings (verified against the raw transcript)
1. **Split assistant events.** Claude Code writes one line per content block; all lines of
   one API call share `message.id` and identical `usage`. 3,343 lines = 1,664 real calls.
   Turn count and per-turn output tokens are inflated ~2×. Tool results can be written
   *between* lines of the same message (126 times in this session).
2. **Synthetic turns.** `model: "<synthetic>"` messages ("No response requested.") carry
   zero usage → fake drop to 0, fake compaction, fake +314k spike at t1502.
3. **Images counted by base64 length.** `resultText` JSON-stringifies image blocks:
   117 images ≈ 3.96M est tokens vs ≈ 187k realistic. Inflates Ingestion, MCP tools,
   dead-weight sizes, and the current-window breakdown (zeroes "System & tools").
4. **Compactions guessed.** Transcripts contain `type:"system", subtype:"compact_boundary"`
   (with `compactMetadata.preTokens/postTokens`); the 80%-drop heuristic is a fallback.
5. **Compaction summary mislabeled.** `isCompactSummary: true` user events are shown as
   "user message".
6. **MCP tools fall in Other**, which became the largest bucket.
7. **Display noise:** `browser_batch browser_batch` (key falls back to name); Bash keys
   eaten by a leading `cd /long/path &&`; dead-weight list of 55 rows; user-message image
   blocks ignored.

## Approaches (MCP categorization)
- **A — new "MCP" category, labeled by server** (e.g. `Claude_Browser`, `Shopify`). *Chosen.*
  One plainly named bucket; makes "browser screenshots cost X" obvious.
- B — map read-ish MCP tools to Ingestion, rest to Execution. Needs per-tool guessing; some wrong.
- C — leave in Other. Doesn't fix the biggest bucket being meaningless.

## Design
- **Turn = one API call.** Consecutive main-chain assistant events with the same
  `message.id` merge into one turn (concatenate text and tool uses; usage taken once).
  Tool results that arrive between parts stay pending for the *next* turn. Events with no
  `message.id` remain one turn each (keeps old fixtures valid).
- **Skip synthetic turns:** `model === "<synthetic>"` or all-zero input usage → not a turn.
- **Image tokens:** image blocks (in tool results and user messages) are estimated as
  `min(ceil(w*h/750), 1600)` from width/height read from the PNG/JPEG/GIF/WebP header in the
  base64 data; fallback 1,600 when unreadable. Text parts still chars/4. Label gets an
  "(image)" hint where helpful.
- **Compactions:** collect `compact_boundary` events → compaction at the next turn index.
  If a transcript has none, fall back to the 80% heuristic. Timeline renders ⚡ for every
  compaction even when downsampled (a sampled column shows ⚡ if any turn it covers had one).
- **Compaction summary:** `isCompactSummary` user content → category Conversation, label
  "compaction summary".
- **MCP category:** tools named `mcp__<server>__<tool>` → new Category `MCP`
  (note: "external tools via MCP"), both result and tool-use side. Labels/keys show
  `<server> <tool>` (e.g. `Claude_Browser browser_batch`).
- **Keys:** strip leading `cd <path> &&` / `cd <path>;` from Bash commands before taking 40
  chars; when no specific target exists the key is empty and renderers print the name once.
- **Dead weight:** show top 10 by size, then one line `+N more (~X total)`.

## Non-goals
Interactive HTML report and compression helpers (separate designs, next). No change to the
category model beyond adding MCP. No exact tokenizer.

## Left to the builder
Exact header-parsing code for image dimensions; fixture shapes for new tests; wording of
the MCP note. All existing tests must still pass (update expectations only where a fix
intentionally changes them, and say which).
