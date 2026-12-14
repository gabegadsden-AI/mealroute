// ─────────────────────────────────────────────────────────────────────
// Photo preparation for AI meal scanning.
//
// Mobile camera files are the messiest input MealRoute receives:
//   • Samsung and iPhone camera apps can hand back HEIC/HEIF even when the
//     file is named ".jpg" and reports an empty or wrong MIME type.
//   • Android Chrome sometimes never fires `load` or `error` for a very
//     large decode, which used to leave the scan sheet on "Preparing
//     photo…" forever with no explanation.
//   • Some Android WebViews return "data:," from canvas.toDataURL when the
//     canvas is too big, producing a silent failure instead of an error.
//
// This module removes every silent-failure path: it sniffs the real format,
// tries several decoders, always resolves or rejects within a deadline, and
// maps every failure to a message a person can act on.
// ─────────────────────────────────────────────────────────────────────

export const MAX_DIMENSION = 1400;
export const JPEG_QUALITY = 0.78;
/** Give up on a stuck decode instead of hanging the scan screen forever. */
export const PREPARE_TIMEOUT_MS = 20_000;
/** Anything bigger than this is not a normal phone photo. */
export const MAX_FILE_BYTES = 40 * 1024 * 1024;

export type PhotoPrepErrorCode =
  | "empty"
  | "too-large"
  | "heic"
  | "decode"
  | "encode"
  | "timeout"
  | "unknown";

export class PhotoPrepError extends Error {
  code: PhotoPrepErrorCode;
  constructor(code: PhotoPrepErrorCode, message = photoErrorMessage(code)) {
    super(message);
    this.name = "PhotoPrepError";
    this.code = code;
  }
}

/**
 * Every preparation failure gets a plain-language message that names the
 * next step. Tests assert on these strings, so keep them stable.
 */
export function photoErrorMessage(code: PhotoPrepErrorCode): string {
  switch (code) {
    case "empty":
      return "That photo came through empty, so there was nothing to analyze. Take the photo again, or choose one from your library.";
    case "too-large":
      return "This photo is too large for your phone to prepare. Take it again, or choose a smaller photo from your library.";
    case "heic":
      return "This photo is in an Apple HEIF format MealRoute couldn't convert on this device. Take the photo again, or choose a JPG or PNG from your library.";
    case "decode":
      return "This photo couldn't be opened on this device. Take it again, or choose a different photo from your library.";
    case "encode":
      return "This photo couldn't be prepared on your phone. Try again, or choose a smaller photo from your library.";
    case "timeout":
      return "Preparing this photo took too long and was stopped. Try again, or choose a photo from your library.";
    case "unknown":
    default:
      return "Something went wrong while preparing this photo. Try again, or choose a photo from your library.";
  }
}

/** True when the file *claims* to be HEIC/HEIF by MIME type or file name. */
export function isHeicFile(file: { type?: string; name?: string } | null | undefined): boolean {
  if (!file) return false;
  return /image\/hei[cf]/i.test(file.type || "") || /\.hei[cf]$/i.test(file.name || "");
}

/** Scale a source image down to fit inside `max`, never upscaling. */
export function fitWithin(width: number, height: number, max = MAX_DIMENSION): { width: number; height: number } {
  const safeWidth = Number.isFinite(width) && width > 0 ? width : 1;
  const safeHeight = Number.isFinite(height) && height > 0 ? height : 1;
  const scale = Math.min(1, max / Math.max(safeWidth, safeHeight));
  return {
    width: Math.max(1, Math.round(safeWidth * scale)),
    height: Math.max(1, Math.round(safeHeight * scale)),
  };
}

/**
 * HEIC/HEIF detection by file signature, not just by MIME type. iOS and
 * Android both lie about the type often enough that the magic bytes are the
 * only reliable signal.
 */
export async function sniffHeic(blob: Blob): Promise<boolean> {
  try {
    const head = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
    if (head.length < 12) return false;
    // ISO base media file format: bytes 4..7 are "ftyp".
    const ftyp = String.fromCharCode(head[4], head[5], head[6], head[7]);
    if (ftyp !== "ftyp") return false;
    const brand = String.fromCharCode(head[8], head[9], head[10], head[11]).toLowerCase();
    return ["heic", "heix", "hevc", "hevx", "heim", "heis", "hevm", "hevs", "mif1", "msf1"].includes(brand);
  } catch {
    return false;
  }
}

export type PreparedPhoto = {
  /** Compressed JPEG data URL that gets sent to /api/analyze-food. */
  dataUrl: string;
  /** Object URL for the preview frame. The caller owns revoking it. */
  previewUrl: string;
  width: number;
  height: number;
  /** True when the original file had to be converted from HEIC/HEIF. */
  convertedFromHeic: boolean;
};

type DecodedImage = { source: CanvasImageSource; width: number; height: number; release: () => void };

function withDeadline<T>(work: Promise<T>, ms = PREPARE_TIMEOUT_MS): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new PhotoPrepError("timeout")), ms);
    work.then(
      value => { clearTimeout(timer); resolve(value); },
      error => { clearTimeout(timer); reject(error); },
    );
  });
}

async function decodeWithBitmap(blob: Blob): Promise<DecodedImage | null> {
  if (typeof createImageBitmap !== "function") return null;
  try {
    const bitmap = await createImageBitmap(blob, { imageOrientation: "from-image" } as ImageBitmapOptions);
    return {
      source: bitmap,
      width: bitmap.width,
      height: bitmap.height,
      release: () => { try { bitmap.close(); } catch { /* already closed */ } },
    };
  } catch {
    return null;
  }
}

async function decodeWithImageElement(blob: Blob): Promise<DecodedImage | null> {
  if (typeof document === "undefined") return null;
  const url = URL.createObjectURL(blob);
  try {
    const image = document.createElement("img");
    image.decoding = "async";
    image.src = url;
    // `decode()` resolves only once the bitmap is ready, and rejects on bad
    // data — unlike load/error listeners, which some Android builds never fire.
    if (typeof image.decode === "function") {
      await image.decode();
    } else {
      await new Promise<void>((resolve, reject) => {
        image.onload = () => resolve();
        image.onerror = () => reject(new Error("decode failed"));
      });
    }
    const width = image.naturalWidth || image.width;
    const height = image.naturalHeight || image.height;
    if (!width || !height) return null;
    return { source: image, width, height, release: () => URL.revokeObjectURL(url) };
  } catch {
    URL.revokeObjectURL(url);
    return null;
  }
}

async function decodeImage(blob: Blob): Promise<DecodedImage> {
  const bitmap = await decodeWithBitmap(blob);
  if (bitmap) return bitmap;
  const element = await decodeWithImageElement(blob);
  if (element) return element;
  throw new PhotoPrepError("decode");
}

/** canvas.toDataURL silently returns "data:," on some Android devices. */
async function encodeCanvas(canvas: HTMLCanvasElement): Promise<string> {
  let dataUrl = "";
  try {
    dataUrl = canvas.toDataURL("image/jpeg", JPEG_QUALITY);
  } catch {
    dataUrl = "";
  }
  if (isUsableDataUrl(dataUrl)) return dataUrl;

  // Fallback: toBlob + FileReader handles the canvases toDataURL refuses.
  const blob = await new Promise<Blob | null>(resolve => {
    try { canvas.toBlob(resolve, "image/jpeg", JPEG_QUALITY); } catch { resolve(null); }
  });
  if (!blob) throw new PhotoPrepError("encode");
  const encoded = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new PhotoPrepError("encode"));
    reader.readAsDataURL(blob);
  });
  if (!isUsableDataUrl(encoded)) throw new PhotoPrepError("encode");
  return encoded;
}

export function isUsableDataUrl(value: string | null | undefined): boolean {
  return typeof value === "string" && value.startsWith("data:image/") && value.length > 1024;
}

async function convertHeic(file: File): Promise<Blob> {
  try {
    const { heicTo } = await import("heic-to/csp");
    const converted = await heicTo({ blob: file, type: "image/jpeg", quality: 0.86 });
    if (converted && converted.size > 0) return converted;
  } catch {
    // Fall through: the browser itself may still be able to decode it.
  }
  return file;
}

/**
 * Turn a camera/gallery file into a JPEG data URL the analysis API accepts.
 * Always resolves or rejects within PREPARE_TIMEOUT_MS.
 */
export async function preparePhoto(file: File | null | undefined): Promise<PreparedPhoto> {
  if (!file || !file.size) throw new PhotoPrepError("empty");
  if (file.size > MAX_FILE_BYTES) throw new PhotoPrepError("too-large");

  return withDeadline((async () => {
    const claimedHeic = isHeicFile(file);
    const actuallyHeic = claimedHeic || await sniffHeic(file);
    let blob: Blob = file;
    let convertedFromHeic = false;

    if (actuallyHeic) {
      blob = await convertHeic(file);
      convertedFromHeic = blob !== file;
      if (!convertedFromHeic) {
        // The converter failed. Try the original anyway — iOS 17+ and some
        // Android builds decode HEIF natively — then report a clear error.
        let native: DecodedImage | null = null;
        try {
          native = await decodeImage(file);
        } catch {
          native = null;
        }
        if (!native) throw new PhotoPrepError("heic");
        try {
          const canvas = drawScaled(native);
          const dataUrl = await encodeCanvas(canvas);
          return {
            dataUrl,
            previewUrl: await previewUrlFor(canvas, dataUrl),
            ...fitWithin(native.width, native.height),
            convertedFromHeic: false,
          };
        } finally {
          native.release();
        }
      }
    }

    let decoded: DecodedImage;
    try {
      decoded = await decodeImage(blob);
    } catch (error) {
      if (actuallyHeic) throw new PhotoPrepError("heic");
      throw error instanceof PhotoPrepError ? error : new PhotoPrepError("decode");
    }

    try {
      const canvas = drawScaled(decoded);
      const dataUrl = await encodeCanvas(canvas);
      return {
        dataUrl,
        previewUrl: await previewUrlFor(canvas, dataUrl),
        ...fitWithin(decoded.width, decoded.height),
        convertedFromHeic,
      };
    } finally {
      decoded.release();
    }
  })());
}

function drawScaled(decoded: DecodedImage): HTMLCanvasElement {
  const { width, height } = fitWithin(decoded.width, decoded.height);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new PhotoPrepError("encode");
  context.drawImage(decoded.source, 0, 0, width, height);
  return canvas;
}

async function previewUrlFor(canvas: HTMLCanvasElement, dataUrl: string): Promise<string> {
  try {
    const blob = await new Promise<Blob | null>(resolve => {
      try { canvas.toBlob(resolve, "image/jpeg", JPEG_QUALITY); } catch { resolve(null); }
    });
    if (blob) return URL.createObjectURL(blob);
  } catch {
    // fall through
  }
  return dataUrl;
}
