import { describe, it, expect } from "vitest";
import { toolKey } from "../src/insights.js";

describe("toolKey", () => {
  it("normalizes an identity per tool", () => {
    expect(toolKey("Bash", { command: "npm   test\n--watch" })).toBe("npm test --watch");
    expect(toolKey("Read", { file_path: "/repo/src/auth.ts" })).toBe("auth.ts");
    expect(toolKey("Edit", { file_path: "/x/config.ts" })).toBe("config.ts");
    expect(toolKey("Task", { description: "review Task 4", subagent_type: "general" })).toBe("review Task 4");
    expect(toolKey("Agent", { subagent_type: "explore" })).toBe("explore");
    expect(toolKey("TodoWrite", {})).toBe("TodoWrite");
  });
});
