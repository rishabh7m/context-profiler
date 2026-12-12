import { describe, it, expect } from "vitest";
import { parseTranscript } from "../src/parser.js";
import { findDeadWeight } from "../src/deadweight.js";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const fixture = (n: string) => join(here, "fixtures", n);

describe("findDeadWeight", () => {
  it("flags a file read 3x with no edit in between as a precise redundant re-read", () => {
    const items = findDeadWeight(parseTranscript(fixture("redundant-reread.jsonl")));
    const reread = items.find((i) => i.kind === "redundant-reread");
    expect(reread).toBeDefined();
    expect(reread!.precise).toBe(true);
    expect(reread!.label).toBe("config.ts");
    expect(reread!.detail).toContain("3×");
    expect(reread!.estTokens).toBeGreaterThan(0); // sum of the 2 repeated reads
  });

  it("flags a read never referenced again (estimated) but NOT one later edited", () => {
    const items = findDeadWeight(parseTranscript(fixture("read-then-unreferenced.jsonl")));
    const flagged = items.filter((i) => i.kind === "read-then-unreferenced").map((i) => i.label);
    expect(flagged).toContain("orphan.log"); // read once, never mentioned again
    expect(flagged).not.toContain("edited.ts"); // read then Edited later => used
  });
});
