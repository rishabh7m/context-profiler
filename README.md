# context-profiler

Profile a Claude Code session transcript: see where your context grew, what caused
each spike, and what you're carrying that shows no evidence of use.

## Usage

    npx context-profiler                    # newest session for the current directory
    npx context-profiler <path/to.jsonl>    # a specific transcript
    npx context-profiler --latest           # newest session across all projects
    npx context-profiler --top 10           # show top N spikes (default 5)
    npx context-profiler --all              # roll up insights across ALL your sessions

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
  (your messages), MCP (calls to MCP server tools, labeled by server), Other. The split of the model's output is anchored to its
  measured output tokens; incoming content is a `chars/4` estimate (all labeled
  `est`). Spike culprits are labeled with their category, e.g.
  `Authoring — wrote plan.md` or `Subagent — dispatched Agent: review task 4`.
- **Current context window** — a snapshot of what is in the window *right now* (the
  last turn), broken down by the same categories, plus a **System & tools** baseline
  row (the fixed system prompt + tool schemas). Unlike "Token spend by category"
  (cumulative — everything ever introduced), this sums to the measured current window,
  so it answers "what's eating my limit right now." Content rows are estimates; the
  window total and baseline are measured/derived from it.
- **Insights** — actionable "top offenders" for the session: **slowest operations**
  by wall-clock (tool type rollup + the specific commands/files/subagents within),
  **repeated failures** grouped with their error reason and turn numbers, and the
  **biggest token consumers** by operation. Leads with a one-line takeaway when one
  clearly applies (e.g. "Subagents are 80% of your wall-clock").
- **Dead weight** — redundant re-reads (`precise`) and files read then never
  referenced again (`est`).
- **Cross-session rollup (`--all`)** — scans every transcript in `~/.claude/projects`
  and rolls up the insights across your whole history: slowest operations, most
  frequent failures, and biggest token consumers (each with an "in N sessions" count
  so pervasive problems stand out), plus a **heaviest sessions** leaderboard with
  copy-pasteable paths to drill into the worst offenders.

A turn is one API call; compactions are read from the transcript's own markers. Images are
estimated from their dimensions (~1.6k tokens max), not their base64 size.

Transcripts live in `~/.claude/projects/<slug>/*.jsonl`. Sidechain (subagent) turns
are excluded from the timeline and counted separately.

## Development

    npm install
    npm test
    npm run build

## License

MIT — see [LICENSE](LICENSE).
