import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { findAllTranscripts, aggregateSessions } from "../src/crosssession.js";
import { renderCrossSession } from "../src/report.js";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

function sessionLines(cmd: string, ctxTokens: number, start: string, end: string, error: boolean): string {
  return [
    JSON.stringify({ type: "assistant", isSidechain: false, timestamp: start, message: { usage: { input_tokens: ctxTokens, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 5 }, content: [{ type: "tool_use", id: "x1", name: "Bash", input: { command: cmd } }] } }),
    JSON.stringify({ type: "user", timestamp: end, message: { content: [{ type: "tool_result", tool_use_id: "x1", ...(error ? { is_error: true } : {}), content: error ? "exit 1" : "ok" }] } }),
  ].join("\n");
}

describe("findAllTranscripts", () => {
  let root: string;
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "cp-all-"));
    mkdirSync(join(root, "projA"));
    mkdirSync(join(root, "projB"));
    writeFileSync(join(root, "projA", "a.jsonl"), "{}");
    writeFileSync(join(root, "projB", "b.jsonl"), "{}");
    writeFileSync(join(root, "projB", "notes.txt"), "ignore me");
    writeFileSync(join(root, "loose.txt"), "ignore me");
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("returns every .jsonl across project subdirs, ignoring other files", () => {
    const found = findAllTranscripts(root).sort();
    expect(found).toHaveLength(2);
    expect(found[0].endsWith("a.jsonl")).toBe(true);
    expect(found[1].endsWith("b.jsonl")).toBe(true);
  });

  it("returns [] for a missing dir", () => {
    expect(findAllTranscripts(join(root, "nope"))).toEqual([]);
  });
});

describe("aggregateSessions", () => {
  let root: string;
  let paths: string[];
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "cp-agg-"));
    mkdirSync(join(root, "projA"));
    mkdirSync(join(root, "projB"));
    const pA = join(root, "projA", "a.jsonl");
    const pB = join(root, "projB", "b.jsonl");
    // Session A: npm test that FAILS, peak 1000, 10s
    writeFileSync(pA, sessionLines("npm test", 1000, "2026-08-31T10:00:00.000Z", "2026-08-31T10:00:10.000Z", true));
    // Session B: npm test that passes, peak 5000, 4s
    writeFileSync(pB, sessionLines("npm test", 5000, "2026-08-31T11:00:00.000Z", "2026-08-31T11:00:04.000Z", false));
    paths = [pA, pB];
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("aggregates tool calls across sessions with distinct-session counts", () => {
    const rep = aggregateSessions(paths);
    expect(rep.sessionCount).toBe(2);
    expect(rep.projectCount).toBe(2);
    expect(rep.totalToolCalls).toBe(2);
    const bash = rep.slowest.find((s) => s.name === "Bash")!;
    expect(bash.sessions).toBe(2);
    expect(bash.totalMs).toBe(14000); // 10000 + 4000
    expect(bash.topTargets[0]).toMatchObject({ key: "npm test", count: 2 });
    expect(rep.failures[0]).toMatchObject({ name: "Bash", key: "npm test", count: 1, sessions: 1, reason: "exit 1" });
    expect(rep.heaviest[0].peakTokens).toBe(5000); // sorted desc
    expect(rep.heaviest[1].peakTokens).toBe(1000);
  });

  it("skips unreadable paths without throwing", () => {
    const rep = aggregateSessions([join(root, "does-not-exist.jsonl"), ...paths]);
    expect(rep.sessionCount).toBe(2);
  });

  it("runs the full discover -> aggregate -> render pipeline", () => {
    const out = renderCrossSession(aggregateSessions(findAllTranscripts(root)));
    expect(out).toContain("Across 2 sessions");
    expect(out).toContain("Slowest operations (all sessions)");
    expect(out).toContain("in 2 sessions");
  });
});
