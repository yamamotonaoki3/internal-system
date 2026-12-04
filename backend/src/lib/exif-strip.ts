// 画像の Exif などのメタデータ（位置情報を含みうる）を除く（#140、security「Exif を除く」）。画素は変えず、メタデータを入れる区画だけを取り除く。
// 構造が壊れた画像は例外を投げる（握りつぶさない。呼び出し側が 422 にする）。

export type ImageContentType =
  "image/jpeg" | "image/png" | "image/gif" | "image/webp";

class BrokenImageError extends Error {
  constructor(format: string) {
    super(`${format} の構造が壊れています`);
    this.name = "BrokenImageError";
  }
}

// 位置情報を含みうるメタデータは、中身によらず入れ物ごと除く（キーワード・識別子で選り分けない）
/** JPEG：APP1（Exif・XMP）と APP13（Photoshop の IPTC） */
const JPEG_METADATA_MARKERS = new Set([0xe1, 0xed]);
/** PNG：eXIf と、テキストのチャンクすべて */
const PNG_METADATA_CHUNKS = new Set(["eXIf", "tEXt", "zTXt", "iTXt"]);
/** WebP：EXIF・XMP のチャンク。VP8X のフラグは bit3（EXIF）と bit2（XMP） */
const WEBP_METADATA_CHUNKS = new Set(["EXIF", "XMP "]);
const VP8X_METADATA_FLAGS = 0x08 | 0x04;

function startsWith(bytes: Uint8Array, offset: number, prefix: number[]) {
  return prefix.every((value, i) => bytes[offset + i] === value);
}

function concatParts(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

// #140 の添付は最初の SOS 以降をそのまま保存する。
function stripAttachmentJpeg(bytes: Uint8Array): Uint8Array {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8)
    throw new BrokenImageError("JPEG");
  const parts: Uint8Array[] = [bytes.subarray(0, 2)];
  let offset = 2;
  for (;;) {
    if (offset + 4 > bytes.length || bytes[offset] !== 0xff)
      throw new BrokenImageError("JPEG");
    const marker = bytes[offset + 1] as number;
    const length =
      ((bytes[offset + 2] as number) << 8) | (bytes[offset + 3] as number);
    const end = offset + 2 + length;
    if (length < 2 || end > bytes.length) throw new BrokenImageError("JPEG");
    if (marker === 0xda) {
      parts.push(bytes.subarray(offset));
      return concatParts(parts);
    }
    if (!JPEG_METADATA_MARKERS.has(marker))
      parts.push(bytes.subarray(offset, end));
    offset = end;
  }
}

function jpegMarkerCodeOffset(bytes: Uint8Array, markerStart: number): number {
  let offset = markerStart + 1;
  while (bytes[offset] === 0xff) offset += 1;
  return offset;
}

function nextJpegMarker(bytes: Uint8Array, offset: number): number {
  for (;;) {
    const start = bytes.indexOf(0xff, offset);
    if (start === -1) return bytes.length;
    const code = jpegMarkerCodeOffset(bytes, start);
    const marker = bytes[code];
    // 0xff00 は画像データ、RST0〜RST7 はスキャンの途中に現れる。
    if (
      marker !== 0 &&
      !(marker !== undefined && marker >= 0xd0 && marker <= 0xd7)
    )
      return start;
    offset = code + 1;
  }
}

function isJpegFrame(marker: number): boolean {
  return (
    marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)
  );
}

function jpegSegmentEnd(
  view: DataView,
  code: number,
  marker: number | undefined,
): number {
  if (
    marker === undefined ||
    marker === 0 ||
    marker === 0xd8 ||
    code + 3 > view.byteLength
  )
    throw new BrokenImageError("JPEG");
  const length = view.getUint16(code + 1);
  const end = code + 1 + length;
  if (length < 2 || end > view.byteLength) throw new BrokenImageError("JPEG");
  return end;
}

function checkJpegFrame(bytes: Uint8Array, code: number, end: number): void {
  const components = bytes[code + 8];
  const length = end - (code + 1);
  if (
    !components ||
    length !== 8 + 3 * components ||
    (bytes[code + 6] === 0 && bytes[code + 7] === 0)
  )
    throw new BrokenImageError("JPEG");
}

function checkJpegScan(
  bytes: Uint8Array,
  code: number,
  scanStart: number,
  next: number,
  sawFrame: boolean,
): void {
  const components = bytes[code + 3];
  const length = scanStart - (code + 1);
  if (
    !sawFrame ||
    !components ||
    length !== 6 + 2 * components ||
    next === scanStart
  )
    throw new BrokenImageError("JPEG");
}

// JPEG：スキャンの間にも現れる APP1・APP13 を落とし、最初の EOI で終える。
function stripAvatarJpeg(bytes: Uint8Array): Uint8Array {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8)
    throw new BrokenImageError("JPEG");
  const parts: Uint8Array[] = [bytes.subarray(0, 2)];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let sawFrame = false;
  let sawScan = false;
  let offset = 2;
  while (offset < bytes.length) {
    if (bytes[offset] !== 0xff) throw new BrokenImageError("JPEG");
    const code = jpegMarkerCodeOffset(bytes, offset);
    const marker = bytes[code] ?? 0;
    if (marker === 0xd9) {
      if (!sawScan) throw new BrokenImageError("JPEG");
      parts.push(bytes.subarray(offset, code + 1));
      return concatParts(parts);
    }
    const end = jpegSegmentEnd(view, code, marker);
    if (isJpegFrame(marker)) {
      checkJpegFrame(bytes, code, end);
      sawFrame = true;
    }
    if (marker === 0xda) {
      const next = nextJpegMarker(bytes, end);
      checkJpegScan(bytes, code, end, next, sawFrame);
      sawScan = true;
      parts.push(bytes.subarray(offset, next));
      offset = next;
    } else {
      if (!JPEG_METADATA_MARKERS.has(marker))
        parts.push(bytes.subarray(offset, end));
      offset = end;
    }
  }
  throw new BrokenImageError("JPEG");
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function checkPngChunk(
  view: DataView,
  offset: number,
  type: string,
  length: number,
  sawData: boolean,
): void {
  if (offset === 8 || type === "IHDR") {
    if (
      offset !== 8 ||
      type !== "IHDR" ||
      length !== 13 ||
      view.getUint32(offset + 8) === 0 ||
      view.getUint32(offset + 12) === 0
    )
      throw new BrokenImageError("PNG");
  }
  if (type === "IEND" && (!sawData || length !== 0))
    throw new BrokenImageError("PNG");
}

// PNG：チャンクを順に読み、メタデータのチャンクを落とす（IEND まで）
function stripPng(bytes: Uint8Array, requireStructure: boolean): Uint8Array {
  if (!startsWith(bytes, 0, PNG_SIGNATURE)) throw new BrokenImageError("PNG");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const parts: Uint8Array[] = [bytes.subarray(0, 8)];
  let sawData = false;
  let offset = 8;
  for (;;) {
    if (offset + 12 > bytes.length) throw new BrokenImageError("PNG");
    const length = view.getUint32(offset);
    const end = offset + 12 + length;
    if (end > bytes.length) throw new BrokenImageError("PNG");
    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
    if (requireStructure) checkPngChunk(view, offset, type, length, sawData);
    if (type === "IDAT" && length > 0) sawData = true;
    if (!PNG_METADATA_CHUNKS.has(type)) parts.push(bytes.subarray(offset, end));
    offset = end;
    if (type === "IEND") return concatParts(parts);
  }
}

type WebpChunk = { type: string; data: Uint8Array; end: number };

function webpChunkAt(
  view: DataView,
  bytes: Uint8Array,
  offset: number,
  limit: number,
): WebpChunk {
  if (offset + 8 > limit) throw new BrokenImageError("WebP");
  const size = view.getUint32(offset + 4, true);
  const dataEnd = offset + 8 + size;
  const end = dataEnd + (size % 2);
  if (end > limit) throw new BrokenImageError("WebP");
  return {
    type: String.fromCharCode(...bytes.subarray(offset, offset + 4)),
    data: bytes.subarray(offset + 8, dataEnd),
    end,
  };
}

function isWebpImageChunk(type: string): boolean {
  return type === "VP8 " || type === "VP8L";
}

function checkWebpImage({ type, data }: WebpChunk): void {
  if (type === "VP8L") {
    if (data.length <= 5 || data[0] !== 0x2f || ((data[4] ?? 0) & 0xe0) !== 0)
      throw new BrokenImageError("WebP");
  } else if (
    data.length <= 10 ||
    ((data[0] ?? 1) & 1) !== 0 ||
    !startsWith(data, 3, [0x9d, 0x01, 0x2a])
  ) {
    throw new BrokenImageError("WebP");
  }
}

function checkWebpFrame({ data }: WebpChunk): void {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let images = 0;
  // ANMF のフレームヘッダーの後には、VP8 または VP8L が1つ必要。
  for (let offset = 16; offset < data.length;) {
    const chunk = webpChunkAt(view, data, offset, data.length);
    if (isWebpImageChunk(chunk.type)) {
      checkWebpImage(chunk);
      images += 1;
    }
    offset = chunk.end;
  }
  if (images !== 1) throw new BrokenImageError("WebP");
}

function webpCanvasIsAnimated(chunk: WebpChunk, index: number): boolean {
  if (index !== 0 || chunk.data.length !== 10)
    throw new BrokenImageError("WebP");
  return ((chunk.data[0] ?? 0) & 2) !== 0;
}

function checkWebpStructure(chunks: WebpChunk[]): void {
  let animated = false;
  let sawAnimationHeader = false;
  let frames = 0;
  let images = 0;
  for (const [index, chunk] of chunks.entries()) {
    if (chunk.type === "VP8X") {
      animated = webpCanvasIsAnimated(chunk, index);
    } else if (chunk.type === "ANIM") {
      if (!animated || sawAnimationHeader || chunk.data.length !== 6)
        throw new BrokenImageError("WebP");
      sawAnimationHeader = true;
    } else if (chunk.type === "ANMF") {
      if (!sawAnimationHeader) throw new BrokenImageError("WebP");
      checkWebpFrame(chunk);
      frames += 1;
    } else if (isWebpImageChunk(chunk.type)) {
      checkWebpImage(chunk);
      images += 1;
    }
  }
  if (animated ? frames === 0 || images !== 0 : images !== 1)
    throw new BrokenImageError("WebP");
}

// WebP：RIFF のチャンクを順に読み、EXIF・XMP を落とし、RIFF のサイズと VP8X のフラグ（bit3・bit2）を直す
function stripWebp(bytes: Uint8Array, requireStructure: boolean): Uint8Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (offset: number) =>
    String.fromCharCode(...bytes.subarray(offset, offset + 4));
  if (bytes.length < 12 || tag(0) !== "RIFF" || tag(8) !== "WEBP")
    throw new BrokenImageError("WebP");
  const riffEnd = 8 + view.getUint32(4, true);
  if (riffEnd > bytes.length) throw new BrokenImageError("WebP");
  const parts: Uint8Array[] = [];
  const chunks: WebpChunk[] = [];
  let offset = 12;
  while (offset < riffEnd) {
    const info = webpChunkAt(view, bytes, offset, riffEnd);
    const { type, end } = info;
    if (requireStructure) chunks.push(info);
    if (type === "VP8X") {
      const chunk = bytes.slice(offset, end);
      chunk[8] = (chunk[8] as number) & ~VP8X_METADATA_FLAGS;
      parts.push(chunk);
    } else if (!WEBP_METADATA_CHUNKS.has(type)) {
      parts.push(bytes.subarray(offset, end));
    }
    offset = end;
  }
  if (requireStructure) checkWebpStructure(chunks);
  const body = concatParts(parts);
  const out = new Uint8Array(12 + body.length);
  out.set(bytes.subarray(0, 12));
  new DataView(out.buffer).setUint32(4, 4 + body.length, true);
  out.set(body, 12);
  return out;
}

export function stripExif(
  bytes: Uint8Array,
  contentType: ImageContentType,
  { requireStructure = false }: { requireStructure?: boolean } = {},
): Uint8Array {
  switch (contentType) {
    case "image/jpeg":
      return requireStructure
        ? stripAvatarJpeg(bytes)
        : stripAttachmentJpeg(bytes);
    case "image/png":
      return stripPng(bytes, requireStructure);
    case "image/webp":
      return stripWebp(bytes, requireStructure);
    case "image/gif":
      // GIF は Exif を持たない
      return bytes;
  }
}
