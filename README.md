# context-profiler

Profile a Claude Code session transcript: see where your context grew, what caused
each spike, and what you're carrying that shows no evidence of use.

## Usage

    npx context-profiler                    # newest session for the current directory
    npx context-profiler <path/to.jsonl>    # a specific transcript
    npx context-profiler --latest           # newest session across all projects
    npx context-profiler --top 10           # show top N spikes (default 5)

## What it reports

- **Context growth timeline** — measured per-turn context size (from the API `usage`
  block: `input + cache_creation + cache_read`). Exact, not estimated.
- **Biggest spikes** — each jump attributed to the tool result that caused it. The
  total jump is exact; the per-culprit share is a `chars/4` estimate (labeled `est`).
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
- **Dead weight** — redundant re-reads (`precise`) and files read then never
  referenced again (`est`).

Transcripts live in `~/.claude/projects/<slug>/*.jsonl`. Sidechain (subagent) turns
are excluded from the timeline and counted separately.

## Development

    npm install
    npm test
    npm run build
