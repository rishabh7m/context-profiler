# Accuracy Fixes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the profiler's numbers trustworthy on real desktop-app transcripts: real turns, real image cost, real compactions, an MCP category, and cleaner labels.

**Architecture:** All fixes live in the parse → analyze → render pipeline that already exists. A new `src/images.ts` estimates image tokens from header dimensions; `src/parser.ts` merges split assistant events, skips synthetic turns, records compaction boundaries and labels compaction summaries; `src/categories.ts` gains the MCP category and a display-name helper; `src/report.ts` gets de-duplicated call labels, a capped dead-weight list and ⚡ markers that survive downsampling.

**Tech Stack:** Node ≥18, TypeScript strict, Vitest. No new runtime dependencies (Node built-ins only).

**Spec:** `docs/superpowers/specs/2026-12-12-accuracy-fixes-design.md`

## Global Constraints

- Node built-ins only; no new dependencies.
- Do NOT run any `npm` command (user rule). Verify with `npx vitest run` and `npx tsc --noEmit`.
- Work on `main`, commit per task, end commit messages with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Image estimate: `min(ceil(w*h/750), 1600)`; fallback **1600** when dimensions are unreadable.
- Synthetic turn: `message.model === "<synthetic>"` OR input+cache_creation+cache_read === 0.
- MCP tool name pattern: `mcp__<server>__<tool>`; display as `<server> <tool>`; Category name `"MCP"`, note `"external tools via MCP"`.
- Dead weight shows top **10** by size, then `+N more (~X total)`.
- Existing tests must keep passing; any expectation changed on purpose must be named in the commit message.

## Review Focus

1. Tool results that arrive *between* two parts of the same assistant message must land in the next turn's `enteringBlocks`, not be dropped or attached to the current turn. → test in Task 2.
2. Corrupt / truncated / non-image base64 must not throw; it falls back to 1600. → test in Task 1.
3. A `compact_boundary` as the transcript's last line (no turn after it) must not produce an out-of-range compaction index. → test in Task 2.
4. A Bash command that is only `cd /path` (no `&&`) keeps `cd /path` as its key; it must not become empty. → test in Task 4.
5. Dead-weight list with ≤10 items prints no `+0 more` line. → test in Task 4.

---

### Task 1: Image token estimation

**Files:**
- Create: `src/images.ts`
- Modify: `src/parser.ts` (`resultText` and user-content handling)
- Test: `tests/images.test.ts`, `tests/parser.test.ts`

**Interfaces:**
- Produces:
  - `imageDimensions(base64: string, mediaType?: string): { width: number; height: number } | null`
  - `imageTokens(source: unknown): number` — `source` is an image block's `source` object (`{type:"base64", media_type, data}`); returns the estimate or 1600.
  - `IMAGE_FALLBACK_TOKENS = 1600` (exported const).
  - In parser: a content helper returning `{ text: string; imageTokens: number; imageCount: number }` (name it `resultParts`), replacing `resultText`. Block `chars` = `text.length`; `estTokens` = `Math.round(text.length/4) + imageTokens`. Same for `ToolCall.resultEstTokens`.

- [ ] **Step 1: Write failing tests** in `tests/images.test.ts`

```ts
import { describe, it, expect } from "vitest";
import { imageDimensions, imageTokens, IMAGE_FALLBACK_TOKENS } from "../src/images.js";

const png = (w: number, h: number) => {
  const b = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8); b.write("IHDR", 12, "ascii");
  b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20);
  return b.toString("base64");
};
const jpeg = (w: number, h: number) =>
  Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, // APP0, len 4
    0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 255, w >> 8, w & 255, 0x03]).toString("base64");
const gif = (w: number, h: number) => {
  const b = Buffer.alloc(10); b.write("GIF89a", 0, "ascii"); b.writeUInt16LE(w, 6); b.writeUInt16LE(h, 8);
  return b.toString("base64");
};

describe("imageDimensions", () => {
  it("reads PNG, JPEG and GIF headers", () => {
    expect(imageDimensions(png(800, 600))).toEqual({ width: 800, height: 600 });
    expect(imageDimensions(jpeg(1024, 768))).toEqual({ width: 1024, height: 768 });
    expect(imageDimensions(gif(10, 20))).toEqual({ width: 10, height: 20 });
  });
  it("returns null for garbage or truncated data", () => {
    expect(imageDimensions("bm90IGFuIGltYWdl")).toBeNull();
    expect(imageDimensions(png(800, 600).slice(0, 12))).toBeNull();
    expect(imageDimensions("%%%not-base64")).toBeNull();
  });
});

describe("imageTokens", () => {
  it("is w*h/750 rounded up, capped at 1600", () => {
    expect(imageTokens({ type: "base64", media_type: "image/png", data: png(300, 250) })).toBe(100);
    expect(imageTokens({ type: "base64", media_type: "image/jpeg", data: jpeg(1920, 1080) })).toBe(1600);
  });
  it("falls back to 1600 when unreadable", () => {
    expect(imageTokens({ type: "base64", data: "AAAA" })).toBe(IMAGE_FALLBACK_TOKENS);
    expect(imageTokens(undefined)).toBe(IMAGE_FALLBACK_TOKENS);
  });
});
```

Add to `tests/parser.test.ts`:

```ts
it("estimates image blocks by dimensions, not base64 length", () => {
  // 300x250 PNG -> 100 tokens; padded with junk base64 so length-based estimate would be huge
  const data = pngBase64(300, 250) + "A".repeat(400_000);
  const s = parseLines([
    line({ type: "assistant", message: { usage: { input_tokens: 10, output_tokens: 1 },
      content: [{ type: "tool_use", id: "s1", name: "mcp__Claude_Browser__computer", input: {} }] } }),
    line({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "s1",
      content: [{ type: "text", text: "x".repeat(40) }, { type: "image", source: { type: "base64", media_type: "image/png", data } }] }] } }),
    line({ type: "user", message: { content: [{ type: "image", source: { type: "base64", media_type: "image/png", data } }] } }),
    line({ type: "assistant", message: { usage: { input_tokens: 500, output_tokens: 1 }, content: [{ type: "text", text: "ok" }] } }),
  ]);
  const blocks = s.turns[1].enteringBlocks.filter((b) => b.kind !== "model_output");
  expect(blocks[0].estTokens).toBe(10 + 100);           // 40 chars text + image
  expect(blocks[1]).toMatchObject({ kind: "user_text", category: "Conversation", estTokens: 100 });
  expect(s.toolCalls[0].resultEstTokens).toBe(110);
});
```
(`pngBase64` = the same PNG builder as in images.test.ts; define it locally in parser.test.ts.)

- [ ] **Step 2: Run** `npx vitest run tests/images.test.ts tests/parser.test.ts` — expected FAIL (module not found / wrong estTokens).

- [ ] **Step 3: Implement `src/images.ts`.** Decode at most the first 400,000 base64 chars (`Buffer.from(slice, "base64")`), wrap in try/catch → null. Formats:
  - PNG: signature `89 50 4E 47`, width/height = uint32 BE at bytes 16/20.
  - GIF: `GIF8`, uint16 LE at 6/8.
  - JPEG: `FF D8`; walk segments (`FF xx`, 2-byte BE length) until an SOF marker `C0–CF` excluding `C4, C8, CC`; height = uint16 BE at marker+5, width at marker+7.
  - WebP: `RIFF....WEBP`; `VP8X` → 24-bit LE (bytes 24–26)+1 width, (27–29)+1 height; `VP8L` → 14-bit fields from bytes 21–24; `VP8 ` → uint16 LE at 26/28 masked `& 0x3fff`.
  - Any out-of-range read, zero dimension, or unknown signature → null.
  `imageTokens`: dims → `Math.min(Math.ceil(w*h/750), 1600)`, else 1600.

- [ ] **Step 4: Implement `resultParts` in `src/parser.ts`.** For array content: `text` blocks contribute text; `image` blocks contribute `imageTokens(b.source)` and `imageCount++`; other non-text objects keep today's `JSON.stringify`. In user array content, also handle top-level `image` blocks as a `user_text` / Conversation block labeled `"user image"` with `chars: 0`, `estTokens: imageTokens(b.source)`. When a tool result contains images, append ` (N image[s])` to its label.

- [ ] **Step 5: Run** `npx vitest run && npx tsc --noEmit` — expected all PASS.

- [ ] **Step 6: Commit** `feat: estimate image tokens from dimensions instead of base64 length`.

---

### Task 2: Real turns and real compactions

**Files:**
- Modify: `src/types.ts` (`ParsedSession`), `src/parser.ts`, `src/timeline.ts`
- Test: `tests/parser.test.ts`, `tests/timeline.test.ts`

**Interfaces:**
- Consumes: Task 1's `resultParts`.
- Produces: `ParsedSession.compactionTurns?: number[]` — turn indices (0-based, `< turns.length`) at which a compaction took effect. `buildTimeline` uses it when present and non-empty, else the existing 80% heuristic.

- [ ] **Step 1: Write failing tests** in `tests/parser.test.ts`

```ts
const asst = (id: string | undefined, content: unknown[], usage = { input_tokens: 100, output_tokens: 20 }, model = "claude-x") =>
  line({ type: "assistant", message: { id, model, usage, content } });

it("merges split assistant events sharing message.id into one turn; interleaved results go to the next turn", () => {
  const s = parseLines([
    asst("m1", [{ type: "text", text: "plan" }]),
    asst("m1", [{ type: "tool_use", id: "a", name: "Read", input: { file_path: "/r/a.ts" } }]),
    line({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "a", content: "A".repeat(40) }] } }),
    asst("m1", [{ type: "tool_use", id: "b", name: "Read", input: { file_path: "/r/b.ts" } }]),
    line({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "b", content: "B".repeat(80) }] } }),
    asst("m2", [{ type: "text", text: "done" }], { input_tokens: 300, output_tokens: 5 }),
  ]);
  expect(s.turns).toHaveLength(2);
  expect(s.turns[0].toolUses.map((t) => t.id)).toEqual(["a", "b"]);
  expect(s.turns[0].text).toContain("plan");
  expect(s.turns[0].enteringBlocks.some((b) => b.kind === "tool_result")).toBe(false);
  expect(s.turns[1].enteringBlocks.filter((b) => b.kind === "tool_result").map((b) => b.toolUseId)).toEqual(["a", "b"]);
  expect(s.toolCalls.map((c) => c.turn)).toEqual([0, 0]);
});

it("keeps events without message.id as separate turns", () => {
  const s = parseLines([asst(undefined, [{ type: "text", text: "a" }]), asst(undefined, [{ type: "text", text: "b" }])]);
  expect(s.turns).toHaveLength(2);
});

it("skips synthetic and zero-usage assistant events without consuming pending content", () => {
  const s = parseLines([
    asst("m1", [{ type: "text", text: "x" }]),
    line({ type: "user", message: { content: "hi there" } }),
    asst("syn", [{ type: "text", text: "No response requested." }], { input_tokens: 0, output_tokens: 0 }, "<synthetic>"),
    asst("m2", [{ type: "text", text: "y" }], { input_tokens: 120, output_tokens: 3 }),
  ]);
  expect(s.turns.map((t) => t.contextTokens)).toEqual([100, 120]);
  expect(s.turns[1].enteringBlocks.some((b) => b.label === "user message")).toBe(true);
});

it("records compact_boundary events and labels compaction summaries", () => {
  const s = parseLines([
    asst("m1", [{ type: "text", text: "x" }], { input_tokens: 300000, output_tokens: 1 }),
    line({ type: "system", subtype: "compact_boundary", compactMetadata: { preTokens: 300000, postTokens: 30000 } }),
    line({ type: "user", isCompactSummary: true, message: { content: "This session is being continued..." } }),
    asst("m2", [{ type: "text", text: "y" }], { input_tokens: 30000, output_tokens: 1 }),
    line({ type: "system", subtype: "compact_boundary" }), // trailing: no turn after it
  ]);
  expect(s.compactionTurns).toEqual([1]);
  expect(s.turns[1].enteringBlocks.find((b) => b.kind === "user_text")?.label).toBe("compaction summary");
});
```

In `tests/timeline.test.ts`:

```ts
it("uses recorded compaction turns when present instead of the drop heuristic", () => {
  const session = { sessionName: "s", eventCount: 0, sidechainTurnCount: 0, toolCalls: [],
    turns: [100, 200, 190, 50].map((c, i) => ({ index: i, contextTokens: c, usage: { input: c, cacheCreation: 0, cacheRead: 0, output: 0 }, toolUses: [], text: "", enteringBlocks: [] })),
    compactionTurns: [2] };
  expect(buildTimeline(session).compactions).toEqual([2]);
});
```
(The existing "detects a compaction as a >20% drop" test covers the fallback and must still pass.)

- [ ] **Step 2: Run** `npx vitest run tests/parser.test.ts tests/timeline.test.ts` — expected FAIL.

- [ ] **Step 3: Implement in `src/parser.ts`:**
  - Handle `type === "system" && subtype === "compact_boundary"` before the RELEVANT filter: push `turns.length` into `compactionTurns` (dedupe). After the loop, drop entries `>= turns.length`.
  - Assistant: skip (no count, no turn, `pending` untouched) when synthetic per Global Constraints.
  - Track `lastMsgId`. If `ev.message.id` is truthy and equals `lastMsgId`, merge into `turns[turns.length-1]`: append text and tool uses, overwrite `usage`/`contextTokens` with this event's values, recompute `prevOutputBlocks` from the merged text + tool uses, and leave `pending` alone. Tool-use `callStart.turn` = the merged turn's index.
  - User with `isCompactSummary: true`: its text (string or text blocks) becomes one `user_text` / Conversation block labeled `"compaction summary"`.
- [ ] **Step 4: Implement in `src/timeline.ts`:** `compactions = session.compactionTurns?.length ? [...session.compactionTurns] : heuristic`.

- [ ] **Step 5: Run** `npx vitest run && npx tsc --noEmit` — expected all PASS.

- [ ] **Step 6: Commit** `feat: merge split assistant events, skip synthetic turns, use real compaction markers`.

---

### Task 3: MCP category

**Files:**
- Modify: `src/types.ts` (`Category`), `src/categories.ts`, `src/windowbreakdown.ts` (`CATEGORIES`), `src/parser.ts` (ToolCall name)
- Test: `tests/categories.test.ts`, `tests/windowbreakdown.test.ts`

**Interfaces:**
- Produces:
  - `Category` gains `"MCP"`.
  - `isMcpTool(name: string): boolean`
  - `displayToolName(name: string): string` — `mcp__Claude_Browser__browser_batch` → `Claude_Browser browser_batch`; non-MCP names unchanged; a malformed `mcp__x` stays as-is.
  - `categorizeToolResult` / `categorizeToolUse` return `"MCP"` for MCP tools.
  - `labelFor` uses `displayToolName`. Parser stores `ToolCall.name = displayToolName(name)`.

- [ ] **Step 1: Write failing tests** in `tests/categories.test.ts`

```ts
it("puts MCP tools in their own category with a readable name", () => {
  expect(categorizeToolResult("mcp__Claude_Browser__computer")).toBe("MCP");
  expect(categorizeToolUse("mcp__Shopify__graphql_query")).toBe("MCP");
  expect(displayToolName("mcp__Claude_Browser__browser_batch")).toBe("Claude_Browser browser_batch");
  expect(displayToolName("Read")).toBe("Read");
  expect(labelFor("mcp__Claude_Browser__computer", {})).toBe("Claude_Browser computer");
});
it("includes MCP in the category breakdown with its note", () => {
  // session: one turn whose entering block is an MCP tool_result of 400 chars
  // expect a row { category: "MCP", tokens: 100, note: "external tools via MCP" }
});
```
(Build the session for the second test the same way existing breakdown tests in this file do.) In `tests/windowbreakdown.test.ts`, add one case asserting an MCP block produces an `MCP` row.

- [ ] **Step 2: Run** `npx vitest run tests/categories.test.ts tests/windowbreakdown.test.ts` — expected FAIL.
- [ ] **Step 3: Implement** per Interfaces; add `MCP: 0` to every `Record<Category, number>` and `"MCP"` to `CATEGORIES` (before `"Other"`). Update the `Other` note to `"skills, prompts, etc."` unchanged.
- [ ] **Step 4: Run** `npx vitest run && npx tsc --noEmit` — expected PASS.
- [ ] **Step 5: Commit** `feat: MCP category labeled by server`.

---

### Task 4: Clean keys, capped dead weight, visible ⚡, README

**Files:**
- Modify: `src/insights.ts` (`toolKey`), `src/report.ts` (`renderInsights`, `renderCrossSession`, `renderDeadWeight`, `renderTimeline`), `README.md`
- Test: `tests/insights.test.ts`, `tests/report.test.ts`

**Interfaces:**
- Consumes: Task 3's display names in `ToolCall.name`.
- Produces:
  - `toolKey` returns `""` when there is no specific target (was: the tool name). Bash: strip leading `cd <path> && ` or `cd <path>; ` (repeatedly) before collapsing whitespace and taking 40 chars; a command that is *only* `cd <path>` is kept.
  - `callLabel(name: string, key: string): string` exported from `report.ts` → `key ? \`${name} ${key}\` : name`; used in every `name.padEnd(..) key` line of `renderInsights` and `renderCrossSession`.
  - `DEAD_WEIGHT_LIMIT = 10`.

- [ ] **Step 1: Write failing tests.** In `tests/insights.test.ts` change the existing expectation `toolKey("TodoWrite", {})` from `"TodoWrite"` to `""` (intentional) and add:

```ts
it("strips leading cd prefixes from Bash keys", () => {
  expect(toolKey("Bash", { command: "cd /Users/me/proj && npm test" })).toBe("npm test");
  expect(toolKey("Bash", { command: "cd /a; cd b && git status" })).toBe("git status");
  expect(toolKey("Bash", { command: "cd /Users/me/proj" })).toBe("cd /Users/me/proj");
});
```

In `tests/report.test.ts`:

```ts
it("prints a tool name once when it has no key", () => {
  expect(callLabel("Claude_Browser browser_batch", "")).toBe("Claude_Browser browser_batch");
  expect(callLabel("Bash", "npm test")).toBe("Bash npm test");
});
it("caps dead weight at 10 rows with a rollup line", () => {
  const items = Array.from({ length: 13 }, (_, i) => ({ label: `f${i}.jpg`, estTokens: 1000 * (i + 1), precise: false, detail: "never referenced" }));
  const out = renderDeadWeight(items as any);
  expect(out).toContain("f12.jpg");          // largest shown
  expect(out).not.toContain("f0.jpg");       // smallest hidden
  expect(out).toContain("+3 more (~6k total)");
});
it("prints no rollup line for 10 or fewer items", () => {
  const items = Array.from({ length: 10 }, (_, i) => ({ label: `f${i}`, estTokens: 10, precise: true, detail: "" }));
  expect(renderDeadWeight(items as any)).not.toContain("more (~");
});
it("keeps compaction markers when the timeline is downsampled", () => {
  const series = Array.from({ length: 400 }, (_, i) => 1000 + i);
  const out = renderTimeline({ series, compactions: [201], peak: { turn: 399, tokens: 1399 }, fixedOverhead: 1000 });
  expect(out).toContain("⚡");
});
```
(Hidden items sum 1000+2000+3000 = 6000; `formatTokens(6000)` = `"6k"`. `DeadWeightItem.estTokens` is optional — treat missing as 0 when sorting and summing.)

- [ ] **Step 2: Run** `npx vitest run tests/insights.test.ts tests/report.test.ts` — expected FAIL.
- [ ] **Step 3: Implement.** `renderDeadWeight`: sort by `estTokens` desc, render first 10, then `  +N more (~X total)` with X = `formatTokens` of the hidden items' sum. `renderTimeline`: a sampled column is a compaction column if any turn in `[i, i+step)` is in `compactions`.
- [ ] **Step 4: Update `README.md`:** add MCP to the category list, one line that images are estimated from their dimensions (~1.6k max), one line that a turn = one API call and compactions come from the transcript's markers.
- [ ] **Step 5: Run** `npx vitest run && npx tsc --noEmit` — expected all PASS.
- [ ] **Step 6: Commit** `feat: cleaner call labels, capped dead weight, compaction markers survive downsampling` (mention the changed `toolKey("TodoWrite")` expectation in the body).
