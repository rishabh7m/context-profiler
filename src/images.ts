export const IMAGE_FALLBACK_TOKENS = 1600;
const MAX_B64_CHARS = 400_000;

export interface Dimensions {
  width: number;
  height: number;
}

function dims(width: number, height: number): Dimensions | null {
  return width > 0 && height > 0 ? { width, height } : null;
}

function jpegDims(b: Buffer): Dimensions | null {
  let i = 2;
  while (i + 3 < b.length) {
    if (b[i] !== 0xff) return null;
    const m = b[i + 1];
    if (m === 0xff) { i++; continue; }
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      if (i + 9 > b.length) return null;
      return dims(b.readUInt16BE(i + 7), b.readUInt16BE(i + 5));
    }
    i += 2 + b.readUInt16BE(i + 2);
  }
  return null;
}

function webpDims(b: Buffer): Dimensions | null {
  const kind = b.toString("ascii", 12, 16);
  if (kind === "VP8X") {
    if (b.length < 30) return null;
    return dims(b.readUIntLE(24, 3) + 1, b.readUIntLE(27, 3) + 1);
  }
  if (kind === "VP8L") {
    if (b.length < 25) return null;
    const bits = b.readUInt32LE(21);
    return dims((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
  }
  if (kind === "VP8 ") {
    if (b.length < 30) return null;
    return dims(b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff);
  }
  return null;
}

export function imageDimensions(base64: string, _mediaType?: string): Dimensions | null {
  try {
    const b = Buffer.from(base64.slice(0, MAX_B64_CHARS), "base64");
    if (b.length >= 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
      return dims(b.readUInt32BE(16), b.readUInt32BE(20));
    }
    if (b.length >= 10 && b.toString("ascii", 0, 4) === "GIF8") {
      return dims(b.readUInt16LE(6), b.readUInt16LE(8));
    }
    if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) return jpegDims(b);
    if (b.length >= 16 && b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP") {
      return webpDims(b);
    }
    return null;
  } catch {
    return null;
  }
}

export function imageTokens(source: unknown): number {
  const s = source as { data?: unknown; media_type?: unknown } | null | undefined;
  if (!s || typeof s.data !== "string") return IMAGE_FALLBACK_TOKENS;
  const d = imageDimensions(s.data, typeof s.media_type === "string" ? s.media_type : undefined);
  return d ? Math.min(Math.ceil((d.width * d.height) / 750), IMAGE_FALLBACK_TOKENS) : IMAGE_FALLBACK_TOKENS;
}
