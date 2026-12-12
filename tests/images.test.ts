import { describe, it, expect } from "vitest";
import { imageDimensions, imageTokens, IMAGE_FALLBACK_TOKENS } from "../src/images.js";

const png = (w: number, h: number) => {
  const b = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8); b.write("IHDR", 12, "ascii");
  b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20);
  return b.toString("base64");
};
const jpeg = (w: number, h: number) =>
  Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, // APP0, len 4
    0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 255, w >> 8, w & 255, 0x03]).toString("base64");
const gif = (w: number, h: number) => {
  const b = Buffer.alloc(10); b.write("GIF89a", 0, "ascii"); b.writeUInt16LE(w, 6); b.writeUInt16LE(h, 8);
  return b.toString("base64");
};

describe("imageDimensions", () => {
  it("reads PNG, JPEG and GIF headers", () => {
    expect(imageDimensions(png(800, 600))).toEqual({ width: 800, height: 600 });
    expect(imageDimensions(jpeg(1024, 768))).toEqual({ width: 1024, height: 768 });
    expect(imageDimensions(gif(10, 20))).toEqual({ width: 10, height: 20 });
  });
  it("reads WebP VP8X, VP8L and VP8 headers", () => {
    const x = Buffer.alloc(30); x.write("RIFF", 0); x.write("WEBP", 8); x.write("VP8X", 12);
    x.writeUIntLE(499, 24, 3); x.writeUIntLE(299, 27, 3);
    expect(imageDimensions(x.toString("base64"))).toEqual({ width: 500, height: 300 });
    const l = Buffer.alloc(30); l.write("RIFF", 0); l.write("WEBP", 8); l.write("VP8L", 12);
    l[20] = 0x2f; l.writeUInt32LE((99 | (49 << 14)) >>> 0, 21);
    expect(imageDimensions(l.toString("base64"))).toEqual({ width: 100, height: 50 });
    const v = Buffer.alloc(30); v.write("RIFF", 0); v.write("WEBP", 8); v.write("VP8 ", 12);
    v.writeUInt16LE(64, 26); v.writeUInt16LE(32, 28);
    expect(imageDimensions(v.toString("base64"))).toEqual({ width: 64, height: 32 });
  });
  it("returns null for garbage or truncated data", () => {
    expect(imageDimensions("bm90IGFuIGltYWdl")).toBeNull();
    expect(imageDimensions(png(800, 600).slice(0, 12))).toBeNull();
    expect(imageDimensions("%%%not-base64")).toBeNull();
  });
});

describe("imageTokens", () => {
  it("is w*h/750 rounded up, capped at 1600", () => {
    expect(imageTokens({ type: "base64", media_type: "image/png", data: png(300, 250) })).toBe(100);
    expect(imageTokens({ type: "base64", media_type: "image/jpeg", data: jpeg(1920, 1080) })).toBe(1600);
  });
  it("falls back to 1600 when unreadable", () => {
    expect(imageTokens({ type: "base64", data: "AAAA" })).toBe(IMAGE_FALLBACK_TOKENS);
    expect(imageTokens(undefined)).toBe(IMAGE_FALLBACK_TOKENS);
  });
});
