import { describe, it, expect } from "vitest";
import {
  formatTokens,
  renderSpikeTable,
  renderDeadWeight,
  renderSummary,
  renderReport,
  renderCategoryBreakdown,
  renderWindowBreakdown,
  renderInsights,
} from "../src/report.js";
import { parseTranscript } from "../src/parser.js";
import { buildTimeline } from "../src/timeline.js";
import { findSpikes } from "../src/attributor.js";
import { findDeadWeight } from "../src/deadweight.js";
import { computeCategoryBreakdown } from "../src/categories.js";
import { computeWindowBreakdown } from "../src/windowbreakdown.js";
import { computeInsights } from "../src/insights.js";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const fixture = (n: string) => join(here, "fixtures", n);

describe("formatTokens", () => {
  it("formats magnitudes", () => {
    expect(formatTokens(118000)).toBe("118k");
    expect(formatTokens(9700)).toBe("9.7k");
    expect(formatTokens(800)).toBe("800");
  });
});

describe("render blocks", () => {
  it("spike table shows delta and culprit, tagging estimated shares", () => {
    const spikes = findSpikes(parseTranscript(fixture("read-spike.jsonl")));
    const table = renderSpikeTable(spikes);
    expect(table).toContain("Read server.log");
    expect(table).toContain("+40k");
  });

  it("dead-weight block tags precise vs est", () => {
    const items = findDeadWeight(parseTranscript(fixture("redundant-reread.jsonl")));
    const block = renderDeadWeight(items);
    expect(block).toContain("precise");
    expect(block).toContain("config.ts");
  });

  it("summary reports peak and fixed overhead", () => {
    const s = parseTranscript(fixture("compaction.jsonl"));
    const summary = renderSummary(s, buildTimeline(s));
    expect(summary).toContain("Peak context");
    expect(summary).toContain("60k");
    expect(summary).toContain("Compactions");
  });

  it("renderReport composes all sections without throwing on empty input", () => {
    const s = parseTranscript(fixture("normal-growth.jsonl"));
    const tl = buildTimeline(s);
    const out = renderReport(
      s,
      tl,
      computeWindowBreakdown(s, tl),
      computeInsights(s),
      findSpikes(s),
      computeCategoryBreakdown(s),
      findDeadWeight(s),
    );
    expect(out).toContain("Context growth");
    expect(out).toContain("Current context window");
    expect(out).toContain("Insights");
    expect(out).toContain("Summary");
  });
});

describe("insights rendering", () => {
  it("renders slowest, failures, token consumers, and a takeaway", () => {
    const s = parseTranscript(fixture("authoring-spike.jsonl"));
    const out = renderInsights(computeInsights(s));
    expect(out).toContain("Insights");
    expect(out).toContain("Slowest operations");
    expect(out).toContain("Repeated failures");
    expect(out).toContain("Biggest token consumers");
  });
});

describe("current window rendering", () => {
  it("renders the window section with a System & tools row and a measured total", () => {
    const s = parseTranscript(fixture("authoring-spike.jsonl"));
    const tl = buildTimeline(s);
    const out = renderWindowBreakdown(computeWindowBreakdown(s, tl));
    expect(out).toContain("Current context window");
    expect(out).toContain("System & tools");
    expect(out).toContain("in context now (measured)");
  });

  it("renders empty string for a null window breakdown", () => {
    expect(renderWindowBreakdown(null)).toBe("");
  });
});

describe("category breakdown rendering", () => {
  it("renders ranked categories with est tag, percent, and a total line", () => {
    const s = parseTranscript(fixture("authoring-spike.jsonl"));
    const out = renderCategoryBreakdown(computeCategoryBreakdown(s));
    expect(out).toContain("Token spend by category (est)");
    expect(out).toContain("Authoring");
    expect(out).toContain("%");
    expect(out).toContain("total introduced");
  });

  it("spike culprit is prefixed with its category", () => {
    const s = parseTranscript(fixture("authoring-spike.jsonl"));
    const spikes = findSpikes(s);
    const table = renderSpikeTable(spikes);
    expect(table).toContain("Authoring — wrote plan.md");
  });
});
