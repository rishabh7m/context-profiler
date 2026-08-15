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
    // the Read result entered context before turn index 1
    const blk = s.turns[1].enteringBlocks[0];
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
