import { describe, it, expect } from "vitest";
import { documentTokens, PDF_FALLBACK_TOKENS } from "../src/documents.js";

const b64 = (s: string) => Buffer.from(s, "latin1").toString("base64");

describe("documentTokens", () => {
  it("counts /Type /Page objects (not /Pages) at 2,000 tokens each", () => {
    const pdf = "%PDF-1.4\n1 0 obj<</Type /Pages /Count 3>>endobj\n2 0 obj<</Type /Page>>endobj\n3 0 obj<</Type/Page>>endobj\n4 0 obj<</Type  /Page /Parent 1 0 R>>endobj";
    expect(documentTokens({ type: "base64", media_type: "application/pdf", data: b64(pdf) }).tokens).toBe(6000);
    expect(documentTokens({ type: "base64", media_type: "application/pdf", data: b64(pdf) }).pages).toBe(3);
  });
  it("falls back to 2,000 for garbage or missing data", () => {
    expect(documentTokens({ data: b64("not a pdf") }).tokens).toBe(PDF_FALLBACK_TOKENS);
    expect(documentTokens(undefined).tokens).toBe(2000);
    expect(documentTokens({ data: 42 }).tokens).toBe(2000);
  });
});
