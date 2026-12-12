import { describe, it, expect } from "vitest";
import { parseLines } from "../src/parser.js";

function line(obj: unknown): string {
  return JSON.stringify(obj);
}

describe("parseLines", () => {
  it("builds main-chain turns with measured context size and entering blocks", () => {
    const lines = [
      line({ type: "user", message: { content: "explain this repo" } }),
      line({
        type: "assistant",
        isSidechain: false,
        message: {
          usage: { input_tokens: 100, cache_creation_input_tokens: 50, cache_read_input_tokens: 0, output_tokens: 10 },
          content: [
            { type: "text", text: "Reading it." },
            { type: "tool_use", id: "t1", name: "Read", input: { file_path: "/repo/server.log" } },
          ],
        },
      }),
      line({
        type: "user",
        message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "x".repeat(400) }] },
      }),
      line({
        type: "assistant",
        isSidechain: false,
        message: {
          usage: { input_tokens: 20, cache_creation_input_tokens: 0, cache_read_input_tokens: 200, output_tokens: 5 },
          content: [{ type: "text", text: "Done." }],
        },
      }),
    ];

    const s = parseLines(lines, "demo");

    expect(s.sessionName).toBe("demo");
    expect(s.turns).toHaveLength(2);
    expect(s.turns[0].contextTokens).toBe(150); // 100 + 50 + 0
    expect(s.turns[0].toolUses[0]).toMatchObject({ id: "t1", name: "Read" });
    expect(s.turns[1].contextTokens).toBe(220); // 20 + 0 + 200
    // the Read result entered context before turn index 1 (turn 0's "Reading it." text
    // also prepends a Reasoning model_output block ahead of it, per the attribution fix)
    const blk = s.turns[1].enteringBlocks.find((b) => b.kind === "tool_result")!;
    expect(blk.kind).toBe("tool_result");
    expect(blk.toolName).toBe("Read");
    expect(blk.toolUseId).toBe("t1");
    expect(blk.label).toBe("Read server.log");
    expect(blk.estTokens).toBe(100); // 400 chars / 4
  });

  it("skips sidechain turns, malformed lines, and usage-less assistant turns", () => {
    const lines = [
      "not json",
      line({ type: "queue-operation" }),
      line({ type: "assistant", isSidechain: true, message: { usage: { input_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 1 }, content: [] } }),
      line({ type: "assistant", isSidechain: false, message: { content: [{ type: "text", text: "no usage" }] } }),
      line({ type: "assistant", isSidechain: false, message: { usage: { input_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 1 }, content: [] } }),
    ];
    const s = parseLines(lines);
    expect(s.turns).toHaveLength(1);
    expect(s.sidechainTurnCount).toBe(1);
  });

  it("does not leak sidechain user tool_result content into main-chain enteringBlocks", () => {
    const lines = [
      line({
        type: "user",
        isSidechain: true,
        message: { content: [{ type: "tool_result", tool_use_id: "sub1", content: "sidechain result text" }] },
      }),
      line({
        type: "assistant",
        isSidechain: false,
        message: {
          usage: { input_tokens: 20, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 5 },
          content: [{ type: "text", text: "main chain turn" }],
        },
      }),
    ];

    const s = parseLines(lines, "demo");

    expect(s.turns).toHaveLength(1);
    expect(s.turns[0].enteringBlocks).toHaveLength(0);
  });

  it("measures array-form tool_result content by extracted text, not JSON stringification", () => {
    const lines = [
      line({
        type: "assistant",
        isSidechain: false,
        message: {
          usage: { input_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 1 },
          content: [{ type: "tool_use", id: "t1", name: "Read", input: { file_path: "/repo/foo.txt" } }],
        },
      }),
      line({
        type: "user",
        message: {
          content: [{ type: "tool_result", tool_use_id: "t1", content: [{ type: "text", text: "x".repeat(400) }] }],
        },
      }),
      line({
        type: "assistant",
        isSidechain: false,
        message: {
          usage: { input_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 1 },
          content: [{ type: "text", text: "done" }],
        },
      }),
    ];

    const s = parseLines(lines, "demo");

    const blk = s.turns[1].enteringBlocks[0];
    expect(blk.chars).toBe(400);
    expect(blk.estTokens).toBe(100);
  });
});

describe("model output enters the next turn's context", () => {
  it("prepends the previous turn's reasoning and authored content, categorized, to enteringBlocks", () => {
    const lines = [
      JSON.stringify({
        type: "assistant",
        isSidechain: false,
        message: {
          usage: { input_tokens: 100, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 10 },
          content: [
            { type: "text", text: "I will write the file" },
            { type: "tool_use", id: "w1", name: "Write", input: { file_path: "/repo/plan.md", content: "Z".repeat(4000) } },
          ],
        },
      }),
      JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "w1", content: "File created successfully" }] } }),
      JSON.stringify({
        type: "assistant",
        isSidechain: false,
        message: {
          usage: { input_tokens: 50, cache_creation_input_tokens: 0, cache_read_input_tokens: 200, output_tokens: 5 },
          content: [{ type: "text", text: "done" }],
        },
      }),
    ];
    const s = parseLines(lines);
    const blocks = s.turns[1].enteringBlocks;
    const authoring = blocks.find((b) => b.category === "Authoring");
    const reasoning = blocks.find((b) => b.category === "Reasoning");
    expect(authoring).toBeDefined();
    expect(authoring!.kind).toBe("model_output");
    expect(authoring!.label).toBe("wrote plan.md");
    expect(authoring!.estTokens).toBe(1000); // 4000 chars / 4
    expect(reasoning).toBeDefined();
    expect(reasoning!.kind).toBe("model_output");
    // the tiny "File created" tool_result is Other, not Authoring
    expect(blocks.find((b) => b.category === "Other")).toBeDefined();
  });

  it("first turn has no previous output prepended", () => {
    const lines = [
      JSON.stringify({ type: "user", message: { content: "hi" } }),
      JSON.stringify({
        type: "assistant",
        isSidechain: false,
        message: { usage: { input_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 5 }, content: [{ type: "text", text: "ok" }] },
      }),
    ];
    const s = parseLines(lines);
    expect(s.turns[0].enteringBlocks.every((b) => b.kind !== "model_output")).toBe(true);
  });
});

describe("output blocks attribute by activity", () => {
  it("emits a Subagent block for a Task dispatch and no block for a lone Read", () => {
    const lines = [
      JSON.stringify({ type: "assistant", isSidechain: false, message: { usage: { input_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 5 }, content: [{ type: "tool_use", id: "t1", name: "Task", input: { description: "review", prompt: "p".repeat(400) } }] } }),
      JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "result" }] } }),
      JSON.stringify({ type: "assistant", isSidechain: false, message: { usage: { input_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 50, output_tokens: 5 }, content: [{ type: "tool_use", id: "r1", name: "Read", input: { file_path: "/x.ts" } }] } }),
      JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "r1", content: "src" }] } }),
      JSON.stringify({ type: "assistant", isSidechain: false, message: { usage: { input_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 60, output_tokens: 5 }, content: [{ type: "text", text: "done" }] } }),
    ];
    const s = parseLines(lines);
    // turn 1 carries turn 0's output: a Subagent block for the Task dispatch
    expect(s.turns[1].enteringBlocks.some((b) => b.kind === "model_output" && b.category === "Subagent")).toBe(true);
    // turn 2 carries turn 1's output: turn 1 was a lone Read (Ingestion) -> filtered, no model_output block
    expect(s.turns[2].enteringBlocks.some((b) => b.kind === "model_output")).toBe(false);
  });
});

describe("tool call capture", () => {
  it("records duration, failure, key, and turn per tool call", () => {
    const lines = [
      JSON.stringify({ type: "assistant", isSidechain: false, timestamp: "2026-08-31T10:00:00.000Z", message: { usage: { input_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 5 }, content: [{ type: "tool_use", id: "b1", name: "Bash", input: { command: "npm test" } }] } }),
      JSON.stringify({ type: "user", timestamp: "2026-08-31T10:00:12.000Z", message: { content: [{ type: "tool_result", tool_use_id: "b1", content: "ok" }] } }),
      JSON.stringify({ type: "assistant", isSidechain: false, timestamp: "2026-08-31T10:00:20.000Z", message: { usage: { input_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 50, output_tokens: 5 }, content: [{ type: "tool_use", id: "e1", name: "Edit", input: { file_path: "/repo/auth.ts" } }] } }),
      JSON.stringify({ type: "user", timestamp: "2026-08-31T10:00:22.000Z", message: { content: [{ type: "tool_result", tool_use_id: "e1", is_error: true, content: "String to replace not found in file" }] } }),
    ];
    const s = parseLines(lines);
    expect(s.toolCalls).toHaveLength(2);
    const bash = s.toolCalls.find((c) => c.name === "Bash")!;
    expect(bash.key).toBe("npm test");
    expect(bash.durationMs).toBe(12000);
    expect(bash.isError).toBe(false);
    expect(bash.turn).toBe(0);
    const edit = s.toolCalls.find((c) => c.name === "Edit")!;
    expect(edit.key).toBe("auth.ts");
    expect(edit.isError).toBe(true);
    expect(edit.errorReason).toContain("String to replace not found");
    expect(edit.turn).toBe(1);
  });
});

function pngBase64(w: number, h: number): string {
  const b = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8); b.write("IHDR", 12, "ascii");
  b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20);
  return b.toString("base64");
}

describe("image estimation", () => {
  it("estimates image blocks by dimensions, not base64 length", () => {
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
    expect(blocks[0].estTokens).toBe(10 + 100);
    expect(blocks[1]).toMatchObject({ kind: "user_text", category: "Conversation", estTokens: 100 });
    expect(s.toolCalls[0].resultEstTokens).toBe(110);
  });
});

describe("parseLines real-transcript shapes", () => {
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
      line({ type: "system", subtype: "compact_boundary" }),
    ]);
    expect(s.compactionTurns).toEqual([1]);
    expect(s.turns[1].enteringBlocks.find((b) => b.kind === "user_text")?.label).toBe("compaction summary");
  });
});

describe("pdf document estimation", () => {
  it("estimates document blocks by page count, not base64 length", () => {
    const pdf = "%PDF-1.4 <</Type /Pages>> <</Type /Page>> <</Type /Page>> <</Type /Page>>";
    const data = Buffer.from(pdf, "latin1").toString("base64") + "A".repeat(400_000);
    const s = parseLines([
      line({ type: "assistant", message: { usage: { input_tokens: 10, output_tokens: 1 },
        content: [{ type: "tool_use", id: "p1", name: "Read", input: { file_path: "/r/a.pdf" } }] } }),
      line({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "p1",
        content: [{ type: "text", text: "x".repeat(40) }, { type: "document", source: { type: "base64", media_type: "application/pdf", data } }] }] } }),
      line({ type: "user", message: { content: [{ type: "document", source: { type: "base64", media_type: "application/pdf", data } }] } }),
      line({ type: "assistant", message: { usage: { input_tokens: 500, output_tokens: 1 }, content: [{ type: "text", text: "ok" }] } }),
    ]);
    const blocks = s.turns[1].enteringBlocks.filter((b) => b.kind !== "model_output");
    expect(blocks[0].estTokens).toBe(10 + 6000);
    expect(blocks[0].label).toContain("(PDF, 3 pages)");
    expect(blocks[1]).toMatchObject({ kind: "user_text", category: "Conversation", estTokens: 6000 });
    expect(s.toolCalls[0].resultEstTokens).toBe(6010);
  });
});

describe("thinking blocks", () => {
  it("collects thinking text per turn, merging split parts, without adding a model_output block", () => {
    const s = parseLines([
      line({ type: "assistant", message: { id: "m1", usage: { input_tokens: 10, output_tokens: 50 }, content: [{ type: "thinking", thinking: "abc" }] } }),
      line({ type: "assistant", message: { id: "m1", usage: { input_tokens: 10, output_tokens: 60 }, content: [{ type: "thinking", thinking: "def" }, { type: "text", text: "hi" }] } }),
      line({ type: "user", message: { content: "next" } }),
      line({ type: "assistant", message: { id: "m2", usage: { input_tokens: 20, output_tokens: 5 }, content: [{ type: "text", text: "ok" }] } }),
    ]);
    expect(s.turns[0].thinking).toBe("abc\ndef\n");
    const out = s.turns[1].enteringBlocks.filter((b) => b.kind === "model_output");
    expect(out).toHaveLength(1);
    expect(out[0].chars).toBe(2); // only "hi", thinking not carried forward
  });
});
