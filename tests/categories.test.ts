import { describe, it, expect } from "vitest";
import { categorizeToolResult, categorizeToolUse, displayToolName, labelFor, authoredText, outputComponents, computeCategoryBreakdown } from "../src/categories.js";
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

describe("labelFor cd stripping", () => {
  it("strips a leading cd prefix from Bash command labels", () => {
    expect(labelFor("Bash", { command: "cd /a/b && npm test" })).toBe('Bash "npm test"');
  });
});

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

describe("categorizeToolUse", () => {
  it("maps an invoked tool to its activity category", () => {
    expect(categorizeToolUse("Task")).toBe("Subagent");
    expect(categorizeToolUse("Agent")).toBe("Subagent");
    expect(categorizeToolUse("Bash")).toBe("Execution");
    expect(categorizeToolUse("Read")).toBe("Ingestion");
    expect(categorizeToolUse("Write")).toBe("Authoring");
    expect(categorizeToolUse("TodoWrite")).toBe("Other");
  });
});

describe("outputComponents", () => {
  it("splits a turn's output into reasoning, authoring, and subagent components", () => {
    const comps = outputComponents("thinking about it", [
      { id: "w", name: "Write", input: { file_path: "/a.md", content: "hello" } },
      { id: "t", name: "Task", input: { description: "review task 4", prompt: "do the review" } },
    ]);
    const byCat = Object.fromEntries(comps.map((c) => [c.category, c]));
    expect(byCat.Reasoning.chars).toBe("thinking about it".length);
    expect(byCat.Authoring.chars).toBe(5); // "hello"
    expect(byCat.Authoring.label).toBe("wrote a.md");
    expect(byCat.Subagent.label).toContain("review task 4");
    expect(byCat.Subagent.chars).toBeGreaterThan(0);
  });
});

describe("computeCategoryBreakdown activity split", () => {
  it("attributes output dominated by a Task prompt to Subagent, not Reasoning", () => {
    const bigPrompt = "x".repeat(2000);
    const session: ParsedSession = {
      sessionName: "s",
      eventCount: 0,
      sidechainTurnCount: 0,
      toolCalls: [],
      turns: [
        turn({
          usage: { input: 0, cacheCreation: 0, cacheRead: 0, output: 10000 },
          text: "go",
          toolUses: [{ id: "t1", name: "Task", input: { description: "d", prompt: bigPrompt } }],
        }),
      ],
    };
    const by = Object.fromEntries(computeCategoryBreakdown(session).map((r) => [r.category, r.tokens]));
    expect(by.Subagent).toBeGreaterThan(9000); // the prompt dominates the output
    expect(by.Reasoning ?? 0).toBeLessThan(100);
  });
});

describe("computeCategoryBreakdown", () => {
  it("anchors authoring+reasoning to output_tokens split by char share, sums incoming by category, sorts desc", () => {
    const session: ParsedSession = {
      sessionName: "s",
      eventCount: 0,
      sidechainTurnCount: 0,
      toolCalls: [],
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
      toolCalls: [],
      turns: [turn({ usage: { input: 0, cacheCreation: 0, cacheRead: 0, output: 300 } })],
    };
    const b = computeCategoryBreakdown(session);
    expect(Object.fromEntries(b.map((r) => [r.category, r.tokens])).Reasoning).toBe(300);
  });
});

describe("MCP category", () => {
  it("puts MCP tools in their own category with a readable name", () => {
    expect(categorizeToolResult("mcp__Claude_Browser__computer")).toBe("MCP");
    expect(categorizeToolUse("mcp__Shopify__graphql_query")).toBe("MCP");
    expect(displayToolName("mcp__Claude_Browser__browser_batch")).toBe("Claude_Browser browser_batch");
    expect(displayToolName("Read")).toBe("Read");
    expect(displayToolName("mcp__x")).toBe("mcp__x");
    expect(labelFor("mcp__Claude_Browser__computer", {})).toBe("Claude_Browser computer");
  });
  it("includes MCP in the category breakdown with its note", () => {
    const session: ParsedSession = {
      sessionName: "s",
      eventCount: 0,
      sidechainTurnCount: 0,
      toolCalls: [],
      turns: [
        turn({
          enteringBlocks: [
            block({ kind: "tool_result", category: "MCP", label: "x", chars: 400, estTokens: 100 }),
          ],
        }),
      ],
    };
    expect(computeCategoryBreakdown(session)).toContainEqual(
      expect.objectContaining({ category: "MCP", tokens: 100, note: "external tools via MCP" }),
    );
  });
});

describe("thinking attribution", () => {
  it("counts thinking chars toward Reasoning, not tool inputs", () => {
    const comps = outputComponents("", [], "x".repeat(300));
    expect(comps).toEqual([{ category: "Reasoning", label: "planning & explanation", chars: 300 }]);
    const t = turn({
      thinking: "t".repeat(300),
      usage: { input: 0, cacheCreation: 0, cacheRead: 0, output: 110 },
      toolUses: [{ id: "a", name: "Bash", input: { command: "c".repeat(30) } }],
    });
    const by = Object.fromEntries(computeCategoryBreakdown({ sessionName: "s", eventCount: 1, sidechainTurnCount: 0, toolCalls: [], turns: [t] }).map((r) => [r.category, r.tokens]));
    expect(by.Reasoning).toBeGreaterThanOrEqual(94);
    expect(by.Reasoning).toBeLessThanOrEqual(100);
    expect(by.Execution).toBeGreaterThanOrEqual(10);
    expect(by.Execution).toBeLessThanOrEqual(16);
  });
});
