export const PDF_TOKENS_PER_PAGE = 2000;
export const PDF_FALLBACK_TOKENS = 2000;
const MAX_B64_CHARS = 8_000_000;

export interface DocumentEstimate {
  tokens: number;
  pages: number; // 0 when unknown
}

// Estimate a `document` block's source by page count (~2,000 tokens/page), never base64 length.
export function documentTokens(source: unknown): DocumentEstimate {
  const s = source as { data?: unknown } | null | undefined;
  if (!s || typeof s.data !== "string") return { tokens: PDF_FALLBACK_TOKENS, pages: 0 };
  try {
    const decoded = Buffer.from(s.data.slice(0, MAX_B64_CHARS), "base64").toString("latin1");
    const pages = (decoded.match(/\/Type\s*\/Page(?!s)/g) ?? []).length;
    return pages > 0 ? { tokens: pages * PDF_TOKENS_PER_PAGE, pages } : { tokens: PDF_FALLBACK_TOKENS, pages: 0 };
  } catch {
    return { tokens: PDF_FALLBACK_TOKENS, pages: 0 };
  }
}
