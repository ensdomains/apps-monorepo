/**
 * Decode budgets for a raster avatar, checked from its header before resvg sees it.
 *
 * The byte cap bounds the download, not the decode: JPEG decode time grows with
 * the scan count and memory with the pixel count, and neither tracks file size.
 */

/** 3072² ≈ 9.4 MP: above the 2400² avatars cards draw today, well under 8000². */
const MAX_AVATAR_PIXELS = 3072 * 3072

/** libjpeg's progressive script emits 10 scans; each one re-walks the image. */
const MAX_JPEG_SCANS = 32

/** The raster formats satori can embed, as sniffed from the bytes. */
export type RasterAvatarType = 'image/png' | 'image/jpeg' | 'image/gif'

interface RasterHeader {
  readonly type: RasterAvatarType
  readonly width: number
  readonly height: number
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const PNG_IHDR = [0x49, 0x48, 0x44, 0x52]
const GIF87A_SIGNATURE = [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]
const GIF89A_SIGNATURE = [0x47, 0x49, 0x46, 0x38, 0x39, 0x61]

const GIF_EXTENSION = 0x21
const GIF_IMAGE_DESCRIPTOR = 0x2c

const JPEG_SOS = 0xda
const JPEG_EOI = 0xd9

function startsWith(
  view: DataView,
  at: number,
  expected: readonly number[],
): boolean {
  return (
    at + expected.length <= view.byteLength &&
    expected.every((byte, index) => view.getUint8(at + index) === byte)
  )
}

function pngHeader(view: DataView): RasterHeader | null {
  const isPng =
    startsWith(view, 0, PNG_SIGNATURE) && startsWith(view, 12, PNG_IHDR)
  if (!isPng || view.byteLength < 24) return null

  return {
    type: 'image/png',
    width: view.getUint32(16),
    height: view.getUint32(20),
  }
}

/** Offset just past the data sub-blocks at `at`, which end with an empty one. */
function skipGifSubBlocks(view: DataView, at: number): number {
  let offset = at

  while (offset < view.byteLength) {
    const size = view.getUint8(offset)
    offset += 1 + size
    if (size === 0) return offset
  }

  return view.byteLength
}

/** resvg sizes its pixmap from the first frame's descriptor, not the logical screen. */
function gifHeader(view: DataView): RasterHeader | null {
  const isGif =
    startsWith(view, 0, GIF87A_SIGNATURE) ||
    startsWith(view, 0, GIF89A_SIGNATURE)
  if (!isGif || view.byteLength < 13) return null

  // A global color table of 2^(n+1) RGB entries follows the screen descriptor.
  const packed = view.getUint8(10)
  let at = 13 + (packed & 0x80 ? 3 * 2 ** ((packed & 0x07) + 1) : 0)

  while (at < view.byteLength) {
    const block = view.getUint8(at)

    if (block === GIF_IMAGE_DESCRIPTOR) {
      if (at + 9 > view.byteLength) return null
      return {
        type: 'image/gif',
        width: view.getUint16(at + 5, true),
        height: view.getUint16(at + 7, true),
      }
    }
    if (block !== GIF_EXTENSION) return null

    at = skipGifSubBlocks(view, at + 2)
  }

  return null
}

/** SOF0–SOF15, less DHT (C4), JPG (C8) and DAC (CC). */
function isJpegFrameMarker(marker: number): boolean {
  return (
    marker >= 0xc0 &&
    marker <= 0xcf &&
    marker !== 0xc4 &&
    marker !== 0xc8 &&
    marker !== 0xcc
  )
}

/** RSTn and TEM carry no length. */
function isStandaloneMarker(marker: number): boolean {
  return (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01
}

/** Offset of the marker that ends the entropy-coded data starting at `at`. */
function skipEntropyCoded(view: DataView, at: number): number {
  let offset = at

  while (offset + 1 < view.byteLength) {
    if (view.getUint8(offset) === 0xff) {
      const next = view.getUint8(offset + 1)
      // A stuffed zero or a restart marker is still part of the scan.
      if (next === 0x00 || (next >= 0xd0 && next <= 0xd7)) {
        offset += 2
        continue
      }
      if (next !== 0xff) return offset
    }
    offset += 1
  }

  return view.byteLength
}

interface JpegWalk {
  frame: RasterHeader | null
  scans: number
}

/**
 * Reads the segment whose length starts at `at` and returns the offset of the
 * next marker, or `null` for a malformed segment, a second frame or one scan
 * too many.
 */
function readJpegSegment(
  view: DataView,
  marker: number,
  at: number,
  walk: JpegWalk,
): number | null {
  if (at + 2 > view.byteLength) return null

  const length = view.getUint16(at)
  if (length < 2) return null

  if (isJpegFrameMarker(marker)) {
    if (walk.frame || at + 7 > view.byteLength) return null
    walk.frame = {
      type: 'image/jpeg',
      height: view.getUint16(at + 3),
      width: view.getUint16(at + 5),
    }
  }

  if (marker !== JPEG_SOS) return at + length

  walk.scans += 1
  if (!walk.frame || walk.scans > MAX_JPEG_SCANS) return null

  return skipEntropyCoded(view, at + length)
}

function jpegHeader(view: DataView): RasterHeader | null {
  if (!startsWith(view, 0, [0xff, 0xd8])) return null

  const walk: JpegWalk = { frame: null, scans: 0 }
  let at: number | null = 2

  while (at !== null && at + 1 < view.byteLength) {
    if (view.getUint8(at) !== 0xff) return null

    const marker = view.getUint8(at + 1)
    if (marker === JPEG_EOI) break

    if (marker === 0xff) {
      // A fill byte before the marker.
      at += 1
    } else if (isStandaloneMarker(marker)) {
      at += 2
    } else {
      at = readJpegSegment(view, marker, at + 2, walk)
    }
  }

  return at === null ? null : walk.frame
}

/**
 * The type to embed a raster avatar as, or `null` when its header is unreadable
 * or exceeds the decode budgets. The type comes from the bytes, not the
 * server's `content-type`, since that is what resvg decodes.
 */
export function decodableRasterType(
  bytes: Uint8Array,
): RasterAvatarType | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const header = pngHeader(view) ?? gifHeader(view) ?? jpegHeader(view)
  if (!header || header.width === 0 || header.height === 0) return null

  return header.width * header.height <= MAX_AVATAR_PIXELS ? header.type : null
}
