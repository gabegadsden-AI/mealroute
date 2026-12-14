import { describe, expect, it } from "vitest";
import {
  fitWithin,
  isHeicFile,
  isUsableDataUrl,
  photoErrorMessage,
  preparePhoto,
  sniffHeic,
  PhotoPrepError,
  MAX_DIMENSION,
  MAX_FILE_BYTES,
  type PhotoPrepErrorCode,
} from "../lib/photo-prep";

// Regression cover for the mobile AI photo scan bug: Android camera captures
// that returned nothing usable and iPhone photos that failed preparation with
// a bare "Analysis couldn't start".

function fileOf(size: number, type = "image/jpeg", name = "photo.jpg"): File {
  const bytes = new Uint8Array(size);
  return new File([bytes], name, { type });
}

function heicHeaderBlob(brand: string): Blob {
  const head = new Uint8Array(12);
  head.set([0, 0, 0, 0x1c], 0);
  head.set([0x66, 0x74, 0x79, 0x70], 4); // "ftyp"
  head.set(Array.from(brand).map(c => c.charCodeAt(0)), 8);
  return new Blob([head], { type: "" });
}

describe("photo prep error messages", () => {
  const codes: PhotoPrepErrorCode[] = ["empty", "too-large", "heic", "decode", "encode", "timeout", "unknown"];

  it("gives every failure code its own plain-language message", () => {
    const messages = codes.map(photoErrorMessage);
    expect(new Set(messages).size).toBe(codes.length);
    for (const message of messages) {
      expect(message.length).toBeGreaterThan(40);
      // Each one names a next step rather than a technical cause.
      expect(message).toMatch(/try again|take the photo again|choose/i);
    }
  });

  it("never leaves the user without a way forward", () => {
    for (const message of codes.map(photoErrorMessage)) {
      expect(message).toMatch(/library|camera/i);
    }
  });

  it("throws a typed error carrying that message", () => {
    const error = new PhotoPrepError("heic");
    expect(error.code).toBe("heic");
    expect(error.message).toBe(photoErrorMessage("heic"));
  });
});

describe("HEIC detection", () => {
  it("detects HEIC/HEIF by MIME type", () => {
    expect(isHeicFile({ type: "image/heic", name: "IMG_0001" })).toBe(true);
    expect(isHeicFile({ type: "image/heif", name: "IMG_0001" })).toBe(true);
    expect(isHeicFile({ type: "IMAGE/HEIC", name: "x" })).toBe(true);
  });

  it("detects HEIC/HEIF by file extension when the type is missing", () => {
    // Android and iOS both hand back files with an empty or wrong MIME type.
    expect(isHeicFile({ type: "", name: "IMG_2043.HEIC" })).toBe(true);
    expect(isHeicFile({ type: undefined, name: "photo.heif" })).toBe(true);
  });

  it("does not treat ordinary photos as HEIC", () => {
    expect(isHeicFile({ type: "image/jpeg", name: "20261214_183012.jpg" })).toBe(false);
    expect(isHeicFile({ type: "image/png", name: "shot.png" })).toBe(false);
    expect(isHeicFile(null)).toBe(false);
  });

  it("sniffs the file signature so a mislabelled HEIC is still converted", async () => {
    expect(await sniffHeic(heicHeaderBlob("heic"))).toBe(true);
    expect(await sniffHeic(heicHeaderBlob("mif1"))).toBe(true);
    expect(await sniffHeic(heicHeaderBlob("avif"))).toBe(false);
    expect(await sniffHeic(new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: "image/jpeg" }))).toBe(false);
  });
});

describe("scaling", () => {
  it("fits a Samsung 4080x3060 capture inside the 1400px budget", () => {
    const fitted = fitWithin(4080, 3060);
    expect(Math.max(fitted.width, fitted.height)).toBe(MAX_DIMENSION);
    expect(fitted.width / fitted.height).toBeCloseTo(4080 / 3060, 2);
  });

  it("fits a portrait iPhone capture without stretching it", () => {
    const fitted = fitWithin(3024, 4032);
    expect(fitted).toEqual({ width: 1050, height: 1400 });
  });

  it("never upscales a small photo", () => {
    expect(fitWithin(640, 480)).toEqual({ width: 640, height: 480 });
  });

  it("survives nonsense dimensions", () => {
    expect(fitWithin(0, 0)).toEqual({ width: 1, height: 1 });
    expect(fitWithin(Number.NaN, 100)).toEqual({ width: 1, height: 100 });
  });
});

describe("data URL guard", () => {
  it("rejects the empty canvas result some Android devices return", () => {
    expect(isUsableDataUrl("data:,")).toBe(false);
    expect(isUsableDataUrl("")).toBe(false);
    expect(isUsableDataUrl(null)).toBe(false);
    expect(isUsableDataUrl("data:image/jpeg;base64,AAAA")).toBe(false); // too short to be an image
  });

  it("accepts a real JPEG data URL", () => {
    expect(isUsableDataUrl("data:image/jpeg;base64," + "A".repeat(2000))).toBe(true);
  });
});

describe("preparePhoto input guards", () => {
  it("reports an empty capture instead of doing nothing", async () => {
    await expect(preparePhoto(null)).rejects.toMatchObject({ code: "empty" });
    await expect(preparePhoto(fileOf(0))).rejects.toMatchObject({ code: "empty" });
  });

  it("reports an oversized file before touching the decoder", async () => {
    await expect(preparePhoto(fileOf(MAX_FILE_BYTES + 1))).rejects.toMatchObject({ code: "too-large" });
  });
});
