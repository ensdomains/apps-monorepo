/** Image headers just complete enough for `decodableRasterType` to read. */

function u16be(value: number): number[] {
  return [value >> 8, value & 0xff]
}

function u32be(value: number): number[] {
  return [...u16be(value >>> 16), ...u16be(value & 0xffff)]
}

export function pngBytes(
  width: number,
  height: number,
): Uint8Array<ArrayBuffer> {
  return new Uint8Array([
    ...[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    ...u32be(13),
    ...[0x49, 0x48, 0x44, 0x52],
    ...u32be(width),
    ...u32be(height),
    ...[8, 6, 0, 0, 0],
  ])
}

function u16le(value: number): number[] {
  return [value & 0xff, value >> 8]
}

/**
 * A GIF with a two-entry global color table, a graphic control extension and
 * a first frame sized `frame`, which defaults to the logical screen.
 */
export function gifBytes(
  width: number,
  height: number,
  frame: { readonly width: number; readonly height: number } = {
    width,
    height,
  },
): Uint8Array<ArrayBuffer> {
  return new Uint8Array([
    ...[0x47, 0x49, 0x46, 0x38, 0x39, 0x61],
    ...u16le(width),
    ...u16le(height),
    ...[0x80, 0, 0],
    ...[0, 0, 0, 0xff, 0xff, 0xff],
    ...[0x21, 0xf9, 4, 0, 0, 0, 0, 0],
    0x2c,
    ...u16le(0),
    ...u16le(0),
    ...u16le(frame.width),
    ...u16le(frame.height),
    0,
    ...[2, 0, 0x3b],
  ])
}

/** A marker segment: `FF <marker>`, then a length that counts itself. */
function segment(marker: number, payload: readonly number[]): number[] {
  return [0xff, marker, ...u16be(payload.length + 2), ...payload]
}

export const JPEG_SOF0 = 0xc0
export const JPEG_SOF2 = 0xc2

/** A three-component frame header. */
export function jpegFrame(
  width: number,
  height: number,
  marker = JPEG_SOF2,
): number[] {
  return segment(marker, [
    8,
    ...u16be(height),
    ...u16be(width),
    3,
    ...[1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1],
  ])
}

/**
 * A scan header plus entropy-coded data. The default data holds a stuffed zero,
 * a restart marker and a fill byte, none of which end the scan.
 */
export function jpegScan(
  data: readonly number[] = [0x12, 0xff, 0x00, 0xda, 0xff, 0xd0, 0x34, 0xff],
): number[] {
  return [...segment(0xda, [1, 1, 0, 1, 1, 0]), ...data]
}

export function jpegApp1(payload: readonly number[]): number[] {
  return segment(0xe1, payload)
}

/** SOI, the given segments, EOI. */
export function jpegBytes(
  ...segments: readonly (readonly number[])[]
): Uint8Array<ArrayBuffer> {
  return new Uint8Array([0xff, 0xd8, ...segments.flat(), 0xff, 0xd9])
}

/** A JPEG with `scans` identical scans, as a progressive encoder would emit. */
export function progressiveJpegBytes(
  width: number,
  height: number,
  scans: number,
): Uint8Array<ArrayBuffer> {
  return jpegBytes(
    jpegFrame(width, height),
    ...Array.from({ length: scans }, () => jpegScan()),
  )
}
