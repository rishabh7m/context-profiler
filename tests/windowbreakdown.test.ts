import { describe, it, expect } from "vitest";
import { computeWindowBreakdown } from "../src/windowbreakdown.js";
import type { AssistantTurn, Category, ContentBlock, ParsedSession, Timeline } from "../src/types.js";

function block(category: Category, estTokens: number): ContentBlock {
  return { kind: "tool_result", category, label: "", chars: estTokens * 4, estTokens };
}

function turn(index: number, contextTokens: number, enteringBlocks: ContentBlock[]): AssistantTurn {
  return {
    index,
    contextTokens,
    usage: { input: 0, cacheCreation: 0, cacheRead: 0, output: 0 },
    toolUses: [],
    text: "",
    enteringBlocks,
  };
}

function session(turns: AssistantTurn[]): ParsedSession {
  return { sessionName: "s", eventCount: 0, sidechainTurnCount: 0, turns, toolCalls: [] };
}

function timeline(series: number[], compactions: number[]): Timeline {
  const peakTokens = Math.max(0, ...series);
  return { series, compactions, peak: { turn: 0, tokens: peakTokens }, fixedOverhead: series[0] ?? 0 };
}

describe("computeWindowBreakdown", () => {
  it("sums live content and puts the remainder in a System & tools row that makes it total the measured window", () => {
    const s = session([
      turn(0, 20000, [block("Conversation", 500)]),
      turn(1, 30000, [block("Ingestion", 4000), block("Reasoning", 2000)]),
    ]);
    const wb = computeWindowBreakdown(s, timeline([20000, 30000], []))!;
    expect(wb.turn).toBe(1);
    expect(wb.windowTokens).toBe(30000);
    const by = Object.fromEntries(wb.rows.map((r) => [r.label, r.tokens]));
    expect(by.Conversation).toBe(500);
    expect(by.Ingestion).toBe(4000);
    expect(by.Reasoning).toBe(2000);
    expect(by["System & tools"]).toBe(20000); // capped at turn-0 context (fixedOverhead)
    expect(by.Untracked).toBe(3500); // 30000 - 6500 content - 20000 system
    expect(wb.rows.find((r) => r.label === "Untracked")!.note).toBe("attachments, reminders, preserved messages");
    expect(wb.rows.reduce((sum, r) => sum + r.tokens, 0)).toBe(30000); // rows total the window
    expect(wb.rows[0].label).toBe("System & tools"); // sorted desc
  });

  it("starts the segment after the last compaction, excluding pre-compaction content", () => {
    const s = session([
      turn(0, 50000, [block("Ingestion", 9999)]), // pre-compaction, excluded
      turn(1, 12000, [block("Conversation", 1000)]), // compaction drop at turn 1
      turn(2, 15000, [block("Execution", 2000)]),
    ]);
    const wb = computeWindowBreakdown(s, timeline([50000, 12000, 15000], [1]))!;
    const by = Object.fromEntries(wb.rows.map((r) => [r.label, r.tokens]));
    expect(by.Ingestion).toBeUndefined(); // pre-compaction content dropped
    expect(by.Conversation).toBe(1000);
    expect(by.Execution).toBe(2000);
    expect(by["System & tools"]).toBe(12000); // 15000 - 3000
    expect(by.Untracked).toBeUndefined(); // residual fits under fixedOverhead
  });

  it("scales content down to fit when estimates exceed the measured window", () => {
    const s = session([turn(0, 1000, [block("Reasoning", 3000)])]);
    const wb = computeWindowBreakdown(s, timeline([1000], []))!;
    const by = Object.fromEntries(wb.rows.map((r) => [r.label, r.tokens]));
    expect(by["System & tools"]).toBeUndefined(); // baseline 0, filtered out
    expect(by.Reasoning).toBe(1000); // 3000 scaled to fit 1000
    expect(wb.rows.reduce((sum, r) => sum + r.tokens, 0)).toBe(1000);
  });

  it("returns null for an empty session", () => {
    expect(computeWindowBreakdown(session([]), timeline([], []))).toBeNull();
  });
});

describe("computeWindowBreakdown MCP", () => {
  it("produces an MCP row", () => {
    const s = session([turn(0, 10000, [block("MCP", 700)])]);
    const wb = computeWindowBreakdown(s, timeline([10000], []))!;
    expect(wb.rows.find((r) => r.label === "MCP")?.tokens).toBe(700);
  });
});
