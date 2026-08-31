import { describe, it, expect } from "vitest";
import { categorizeToolResult, authoredText, computeCategoryBreakdown } from "../src/categories.js";
import type { AssistantTurn, ContentBlock, ParsedSession } from "../src/types.js";

function block(partial: Partial<ContentBlock>): ContentBlock {
  return { kind: "tool_result", category: "Other", label: "", chars: 0, estTokens: 0, ...partial };
}

function turn(partial: Partial<AssistantTurn>): AssistantTurn {
  return {
    index: 0,
    contextTokens: 0,
    usage: { input: 0, cacheCreation: 0, cacheRead: 0, output: 0 },
    toolUses: [],
    text: "",
    enteringBlocks: [],
    ...partial,
  };
}

describe("categorizeToolResult", () => {
  it("maps tool names to categories, authoring-tool results to Other, unknown to Other", () => {
    expect(categorizeToolResult("Read")).toBe("Ingestion");
    expect(categorizeToolResult("Grep")).toBe("Ingestion");
    expect(categorizeToolResult("Bash")).toBe("Execution");
    expect(categorizeToolResult("Task")).toBe("Subagent");
    expect(categorizeToolResult("Write")).toBe("Other"); // authored content counted from model output, not the result
    expect(categorizeToolResult("Skill")).toBe("Other");
    expect(categorizeToolResult(undefined)).toBe("Other");
  });
});

describe("authoredText", () => {
  it("extracts the written payload per tool", () => {
    expect(authoredText("Write", { content: "hello" })).toBe("hello");
    expect(authoredText("Edit", { new_string: "abc" })).toBe("abc");
    expect(authoredText("MultiEdit", { edits: [{ new_string: "a" }, { new_string: "bc" }] })).toBe("abc");
    expect(authoredText("Write", {})).toBe("{}"); // fallback to JSON.stringify(input)
  });
});

describe("computeCategoryBreakdown", () => {
  it("anchors authoring+reasoning to output_tokens split by char share, sums incoming by category, sorts desc", () => {
    const session: ParsedSession = {
      sessionName: "s",
      eventCount: 0,
      sidechainTurnCount: 0,
      turns: [
        // Turn authoring a big file: output=10000, reasoning text 100 chars, authored 900 chars => 10% reasoning / 90% authoring
        turn({
          index: 0,
          usage: { input: 0, cacheCreation: 0, cacheRead: 0, output: 10000 },
          text: "x".repeat(100),
          toolUses: [{ id: "w1", name: "Write", input: { file_path: "/a.md", content: "y".repeat(900) } }],
          enteringBlocks: [
            block({ kind: "tool_result", category: "Ingestion", label: "Read a.ts", estTokens: 2000 }),
            block({ kind: "user_text", category: "Conversation", label: "user message", estTokens: 500 }),
          ],
        }),
      ],
    };
    const b = computeCategoryBreakdown(session);
    const by = Object.fromEntries(b.map((r) => [r.category, r.tokens]));
    expect(by.Authoring).toBe(9000);
    expect(by.Reasoning).toBe(1000);
    expect(by.Ingestion).toBe(2000);
    expect(by.Conversation).toBe(500);
    expect(by.Execution).toBeUndefined(); // zero categories are dropped
    // sorted descending by tokens
    expect(b[0].category).toBe("Authoring");
    // percentages sum to ~100
    expect(b.reduce((s, r) => s + r.pct, 0)).toBeGreaterThanOrEqual(99);
  });

  it("puts all output into Reasoning when there is no reasoning text nor authored content", () => {
    const session: ParsedSession = {
      sessionName: "s",
      eventCount: 0,
      sidechainTurnCount: 0,
      turns: [turn({ usage: { input: 0, cacheCreation: 0, cacheRead: 0, output: 300 } })],
    };
    const b = computeCategoryBreakdown(session);
    expect(Object.fromEntries(b.map((r) => [r.category, r.tokens])).Reasoning).toBe(300);
  });
});
