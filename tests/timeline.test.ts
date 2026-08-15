import { describe, it, expect } from "vitest";
import { parseTranscript } from "../src/parser.js";
import { buildTimeline } from "../src/timeline.js";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const fixture = (n: string) => join(here, "fixtures", n);

describe("buildTimeline", () => {
  it("computes the growth series, peak, and fixed overhead with no false compaction", () => {
    const t = buildTimeline(parseTranscript(fixture("normal-growth.jsonl")));
    expect(t.series).toEqual([12000, 13500, 15600]);
    expect(t.fixedOverhead).toBe(12000);
    expect(t.peak).toEqual({ turn: 2, tokens: 15600 });
    expect(t.compactions).toEqual([]);
  });

  it("detects a compaction as a >20% drop, not a spike", () => {
    const t = buildTimeline(parseTranscript(fixture("compaction.jsonl")));
    // series: 50000 -> 60000 -> 12000 -> 14000
    expect(t.compactions).toEqual([2]);
    expect(t.peak.tokens).toBe(60000);
  });
});
