import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { slugifyCwd, resolveTranscriptPath, parseArgs } from "../src/cli.js";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("slugifyCwd", () => {
  it("maps a path to a Claude projects slug", () => {
    expect(slugifyCwd("/Users/x/Projects/context-profiler")).toBe("-Users-x-Projects-context-profiler");
  });
});

describe("parseArgs", () => {
  it("parses positional path, --latest and --top", () => {
    expect(parseArgs(["/a/b.jsonl"])).toMatchObject({ path: "/a/b.jsonl", latest: false, top: 5 });
    expect(parseArgs(["--latest", "--top", "10"])).toMatchObject({ latest: true, top: 10 });
  });

  it("clamps --top 0 to a minimum of 1", () => {
    expect(parseArgs(["--top", "0"])).toMatchObject({ top: 1 });
  });

  it("does not swallow a following flag as --top's value", () => {
    expect(parseArgs(["--top", "--latest"])).toMatchObject({ latest: true, top: 5 });
  });

  it("defaults top to 5 when --top has no value", () => {
    expect(parseArgs(["--top"])).toMatchObject({ top: 5 });
  });

  it("defaults top to 5 when --top's value is not a number", () => {
    expect(parseArgs(["--top", "abc"])).toMatchObject({ top: 5 });
  });

  it("defaults latest to false and top to 5 with no args", () => {
    expect(parseArgs([])).toMatchObject({ latest: false, top: 5 });
  });

  it("parses --all", () => {
    expect(parseArgs(["--all"]).all).toBe(true);
    expect(parseArgs([]).all).toBe(false);
  });
});

describe("resolveTranscriptPath", () => {
  let projects: string;
  beforeAll(() => {
    projects = mkdtempSync(join(tmpdir(), "cp-"));
    const dir = join(projects, "-tmp-proj");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "old.jsonl"), "{}");
    writeFileSync(join(dir, "new.jsonl"), "{}");
    // make new.jsonl newer
    const older = new Date(Date.now() - 100000);
    utimesSync(join(dir, "old.jsonl"), older, older);
  });
  afterAll(() => rmSync(projects, { recursive: true, force: true }));

  it("prefers an explicit path", () => {
    expect(resolveTranscriptPath({ path: "/explicit.jsonl", latest: false, top: 5 }, projects, "/tmp/proj")).toBe("/explicit.jsonl");
  });

  it("discovers the newest transcript for the cwd slug", () => {
    const p = resolveTranscriptPath({ latest: false, top: 5 }, projects, "/tmp/proj");
    expect(p.endsWith("new.jsonl")).toBe(true);
  });

  it("throws a clear error when nothing is found", () => {
    expect(() => resolveTranscriptPath({ latest: false, top: 5 }, projects, "/no/such/proj")).toThrow(/no transcript/i);
  });
});
