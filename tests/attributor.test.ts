import { describe, it, expect } from "vitest";
import { parseTranscript } from "../src/parser.js";
import { findSpikes } from "../src/attributor.js";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const fixture = (n: string) => join(here, "fixtures", n);

describe("findSpikes", () => {
  it("ranks the big Read as the #1 culprit with the exact delta", () => {
    const spikes = findSpikes(parseTranscript(fixture("read-spike.jsonl")));
    expect(spikes[0].turn).toBe(1);
    expect(spikes[0].deltaTokens).toBe(40000); // exact, from usage
    expect(spikes[0].culpritLabel).toBe("Read server.log");
    expect(spikes[0].estimated).toBe(false); // single entering block
  });

  it("ignores compaction drops and respects topN", () => {
    const spikes = findSpikes(parseTranscript(fixture("compaction.jsonl")), 1);
    expect(spikes).toHaveLength(1);
    expect(spikes.every((s) => s.deltaTokens > 0)).toBe(true);
  });

  it("credits a big authored file as the culprit, categorized Authoring", () => {
    const spikes = findSpikes(parseTranscript(fixture("authoring-spike.jsonl")));
    expect(spikes[0].turn).toBe(1);
    expect(spikes[0].deltaTokens).toBe(40200); // exact: (200+40000+5000) - 5000
    expect(spikes[0].culpritCategory).toBe("Authoring");
    expect(spikes[0].culpritLabel).toBe("wrote plan.md");
  });
});
