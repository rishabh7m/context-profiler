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
  renderCrossSession,
  renderTimeline,
  callLabel,
} from "../src/report.js";
import type { CrossSessionReport } from "../src/types.js";
import { parseTranscript } from "../src/parser.js";
import { buildTimeline } from "../src/timeline.js";
import { findSpikes } from "../src/attributor.js";
import { findDeadWeight } from "../src/deadweight.js";
import { computeCategoryBreakdown } from "../src/categories.js";
import { computeWindowBreakdown } from "../src/windowbreakdown.js";
import { computeInsights } from "../src/insights.js";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { homedir } from "node:os";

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

  it("renders an Untracked row with its note", () => {
    const out = renderWindowBreakdown({
      turn: 5,
      windowTokens: 30000,
      rows: [
        { label: "System & tools", tokens: 20000, pct: 67, note: "system prompt + tool schemas" },
        { label: "Untracked", tokens: 10000, pct: 33, note: "attachments, reminders, preserved messages" },
      ],
    } as any);
    expect(out).toContain("Untracked");
    expect(out).toContain("attachments, reminders, preserved messages");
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

describe("cross-session rendering", () => {
  it("renders the header, three rankings with session counts, and the heaviest leaderboard", () => {
    const report: CrossSessionReport = {
      sessionCount: 2,
      projectCount: 2,
      totalToolCalls: 2,
      totalMs: 14000,
      totalResultTokens: 3,
      slowest: [{ name: "Bash", totalMs: 14000, count: 2, sessions: 2, topTargets: [{ key: "npm test", totalMs: 14000, count: 2 }] }],
      failures: [{ name: "Bash", key: "npm test", count: 1, sessions: 1, reason: "exit 1" }],
      tokenHogs: [{ name: "Bash", key: "npm test", tokens: 3, count: 2, sessions: 2 }],
      heaviest: [{ path: join(homedir(), "projB", "b.jsonl"), peakTokens: 5000, turns: 1 }],
    };
    const out = renderCrossSession(report);
    expect(out).toContain("Across 2 sessions · 2 projects");
    expect(out).toContain("Slowest operations (all sessions)");
    expect(out).toContain("in 2 sessions");
    expect(out).toContain("Most frequent failures (all sessions)");
    expect(out).toContain("across 1 sessions");
    expect(out).toContain("Heaviest sessions");
    expect(out).toContain("~/projB/b.jsonl");
  });

  it("formats duration boundaries in the header", () => {
    const base: CrossSessionReport = {
      sessionCount: 1,
      projectCount: 1,
      totalToolCalls: 0,
      totalMs: 0,
      totalResultTokens: 0,
      slowest: [],
      failures: [],
      tokenHogs: [],
      heaviest: [],
    };
    const hourReport: CrossSessionReport = { ...base, totalMs: 3600000 };
    expect(renderCrossSession(hourReport)).toContain("1h 0m");

    const minuteReport: CrossSessionReport = { ...base, totalMs: 60000 };
    expect(renderCrossSession(minuteReport)).toContain("1m");
  });
});

describe("task 4 rendering", () => {
  it("prints a tool name once when it has no key", () => {
    expect(callLabel("Claude_Browser browser_batch", "")).toBe("Claude_Browser browser_batch");
    expect(callLabel("Bash", "npm test")).toBe("Bash npm test");
  });
  it("caps dead weight at 10 rows with a rollup line", () => {
    const items = Array.from({ length: 13 }, (_, i) => ({ label: `f${i}.jpg`, estTokens: 1000 * (i + 1), precise: false, detail: "never referenced" }));
    const out = renderDeadWeight(items as any);
    expect(out).toContain("f12.jpg");
    expect(out).not.toContain("f0.jpg");
    expect(out).toContain("+3 more (~6k total)");
  });
  it("always lists precise items first, uncapped, even without estTokens; rollup counts only hidden estimated items", () => {
    const est = Array.from({ length: 12 }, (_, i) => ({ label: `f${i}.jpg`, estTokens: 1000 * (i + 1), precise: false, detail: "never referenced" }));
    const precise = { label: "config.ts", precise: true, detail: "read 3x", kind: "redundant-reread" };
    const out = renderDeadWeight([...est, precise] as any);
    expect(out).toContain("config.ts");
    expect(out.indexOf("config.ts")).toBeLessThan(out.indexOf("f11.jpg"));
    expect(out).toContain("f2.jpg");
    expect(out).not.toContain("f1.jpg");
    expect(out).toContain("+2 more (~3k total)");
  });
  it("prints no rollup line for 10 or fewer items", () => {
    const items = Array.from({ length: 10 }, (_, i) => ({ label: `f${i}`, estTokens: 10, precise: true, detail: "" }));
    expect(renderDeadWeight(items as any)).not.toContain("more (~");
  });
  it("keeps compaction markers when the timeline is downsampled", () => {
    const series = Array.from({ length: 400 }, (_, i) => 1000 + i);
    const out = renderTimeline({ series, compactions: [201], peak: { turn: 399, tokens: 1399 }, fixedOverhead: 1000 } as any);
    expect(out).toContain("⚡");
  });
  it("renders compaction markers on their own row under the chart, leaving bars intact", () => {
    const out = renderTimeline({ series: [10, 20, 30, 10, 20], compactions: [3], peak: { turn: 2, tokens: 30 }, fixedOverhead: 10 } as any);
    const lines = out.split("\n");
    const chart = lines.slice(1, 7);
    expect(chart.every((l) => !l.includes("⚡"))).toBe(true);
    expect(chart[0]).toBe("    █  "); // top row: only the peak column filled
    expect(lines[7].indexOf("⚡")).toBe(2 + 3);
    expect(lines[8]).toContain("⚡ = compaction");
  });
  it("skips the └ line when a rollup's only target has an empty key", () => {
    const ins = { slowest: [{ name: "Claude_Browser browser_batch", totalMs: 5000, count: 2, avgMs: 2500, topTargets: [{ key: "", totalMs: 5000, count: 2 }] }], failures: [], tokenHogs: [], takeaways: [] };
    expect(renderInsights(ins as any)).not.toContain("└");
    const multi = { ...ins, slowest: [{ ...ins.slowest[0], topTargets: [{ key: "", totalMs: 3000, count: 1 }, { key: "x", totalMs: 2000, count: 1 }] }] };
    expect(renderInsights(multi as any)).toContain("└ Claude_Browser browser_batch");
    const cs = { sessionCount: 1, projectCount: 1, totalToolCalls: 1, totalMs: 1, totalResultTokens: 0, slowest: [{ name: "Tool", totalMs: 5000, count: 2, sessions: 1, topTargets: [{ key: "", totalMs: 5000, count: 2 }] }], failures: [], tokenHogs: [], heaviest: [] };
    expect(renderCrossSession(cs as any)).not.toContain("└");
  });
  it("does not pad long tool names in slowest sections", () => {
    const ins = { slowest: [{ name: "Claude_Browser browser_batch", totalMs: 5000, count: 2, avgMs: 2500, topTargets: [] }], failures: [], tokenHogs: [], takeaways: [] };
    expect(renderInsights(ins as any)).toContain("    Claude_Browser browser_batch  5s · 2 calls");
    expect(renderInsights({ ...ins, slowest: [{ ...ins.slowest[0], name: "Bash" }] } as any)).toContain("    Bash  5s");
  });
});
