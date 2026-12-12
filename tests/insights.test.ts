import { describe, it, expect } from "vitest";
import { toolKey, computeInsights } from "../src/insights.js";
import type { ParsedSession, ToolCall } from "../src/types.js";

describe("toolKey", () => {
  it("strips leading cd prefixes from Bash keys", () => {
    expect(toolKey("Bash", { command: "cd /Users/me/proj && npm test" })).toBe("npm test");
    expect(toolKey("Bash", { command: "cd /a; cd b && git status" })).toBe("git status");
    expect(toolKey("Bash", { command: "cd /Users/me/proj" })).toBe("cd /Users/me/proj");
  });
  it("normalizes an identity per tool", () => {
    expect(toolKey("Bash", { command: "npm   test\n--watch" })).toBe("npm test --watch");
    expect(toolKey("Read", { file_path: "/repo/src/auth.ts" })).toBe("auth.ts");
    expect(toolKey("Edit", { file_path: "/x/config.ts" })).toBe("config.ts");
    expect(toolKey("Task", { description: "review Task 4", subagent_type: "general" })).toBe("review Task 4");
    expect(toolKey("Agent", { subagent_type: "explore" })).toBe("explore");
    expect(toolKey("TodoWrite", {})).toBe("");
  });
});

function call(partial: Partial<ToolCall>): ToolCall {
  return { name: "Bash", key: "cmd", turn: 0, durationMs: 1000, isError: false, errorReason: "", resultEstTokens: 0, ...partial };
}
function sessionWith(toolCalls: ToolCall[]): ParsedSession {
  return { sessionName: "s", eventCount: 0, sidechainTurnCount: 0, turns: [], toolCalls };
}

describe("computeInsights", () => {
  it("ranks slowest tools with nested top targets and an avg", () => {
    const ins = computeInsights(sessionWith([
      call({ name: "Agent", key: "review", durationMs: 100000 }),
      call({ name: "Agent", key: "review", durationMs: 140000 }),
      call({ name: "Bash", key: "npm test", durationMs: 12000 }),
    ]));
    expect(ins.slowest[0].name).toBe("Agent");
    expect(ins.slowest[0].totalMs).toBe(240000);
    expect(ins.slowest[0].count).toBe(2);
    expect(ins.slowest[0].avgMs).toBe(120000);
    expect(ins.slowest[0].topTargets[0]).toMatchObject({ key: "review", count: 2, totalMs: 240000 });
  });

  it("groups repeated failures by name+key with count, reason, and turns", () => {
    const ins = computeInsights(sessionWith([
      call({ name: "Edit", key: "auth.ts", isError: true, errorReason: "string not found", turn: 40 }),
      call({ name: "Edit", key: "auth.ts", isError: true, errorReason: "string not found", turn: 52 }),
      call({ name: "Read", key: "ok.ts", isError: false }),
    ]));
    expect(ins.failures[0]).toMatchObject({ name: "Edit", key: "auth.ts", count: 2, reason: "string not found" });
    expect(ins.failures[0].turns).toEqual([40, 52]);
  });

  it("ranks token consumers and emits a takeaway when a tool dominates wall-clock", () => {
    const ins = computeInsights(sessionWith([
      call({ name: "Agent", key: "review", durationMs: 200000, resultEstTokens: 11000 }),
      call({ name: "Bash", key: "npm test", durationMs: 5000, resultEstTokens: 6000 }),
    ]));
    expect(ins.tokenHogs[0]).toMatchObject({ name: "Agent", key: "review", tokens: 11000 });
    expect(ins.takeaways.some((t) => t.includes("Agent") && t.includes("%"))).toBe(true);
  });
});
