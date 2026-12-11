import { describe, expect, it } from 'vitest'
import { decodableRasterType } from './avatarImage'
import {
  gifBytes,
  JPEG_SOF0,
  jpegApp1,
  jpegBytes,
  jpegFrame,
  jpegScan,
  pngBytes,
  progressiveJpegBytes,
} from './avatarImage.fixture'

describe('decodableRasterType', () => {
  it.each([
    ['a PNG', pngBytes(2400, 2400), 'image/png'],
    ['a GIF', gifBytes(400, 400), 'image/gif'],
    [
      'a baseline JPEG',
      jpegBytes(jpegFrame(704, 704, JPEG_SOF0), jpegScan()),
      'image/jpeg',
    ],
    [
      'a progressive JPEG with a libjpeg scan script',
      progressiveJpegBytes(960, 960, 10),
      'image/jpeg',
    ],
  ])('embeds %s, typed from its bytes', (_, bytes, expected) => {
    expect(decodableRasterType(bytes)).toBe(expected)
  })

  it.each([
    ['PNG', pngBytes(8000, 8000)],
    ['GIF', gifBytes(4000, 4000)],
    ['JPEG', progressiveJpegBytes(4000, 4000, 1)],
  ])('drops a %s whose decoded size is over the pixel budget', (_, bytes) => {
    expect(decodableRasterType(bytes)).toBeNull()
  })

  it('budgets a GIF by its first frame, not its logical screen', () => {
    expect(
      decodableRasterType(gifBytes(1, 1, { width: 400, height: 400 })),
    ).toBe('image/gif')
    expect(
      decodableRasterType(gifBytes(1, 1, { width: 8000, height: 8000 })),
    ).toBeNull()
  })

  it('drops a JPEG that repeats scans past the budget', () => {
    expect(decodableRasterType(progressiveJpegBytes(1024, 1024, 32))).toBe(
      'image/jpeg',
    )
    expect(decodableRasterType(progressiveJpegBytes(1024, 1024, 33))).toBeNull()
  })

  it('does not count scan markers inside a metadata segment', () => {
    const thumbnail = Array.from({ length: 40 }, () => [0xff, 0xda]).flat()

    expect(
      decodableRasterType(
        jpegBytes(jpegApp1(thumbnail), jpegFrame(704, 704), jpegScan()),
      ),
    ).toBe('image/jpeg')
  })

  it('counts a scan whose data hides marker-like bytes once', () => {
    const scan = jpegScan(
      Array.from({ length: 40 }, () => [0xff, 0x00, 0xda, 0xff, 0xd3]).flat(),
    )

    expect(
      decodableRasterType(
        jpegBytes(
          jpegFrame(704, 704),
          ...Array.from({ length: 32 }, () => scan),
        ),
      ),
    ).toBe('image/jpeg')
  })

  it.each([
    [
      'a second frame',
      jpegBytes(jpegFrame(16, 16), jpegFrame(16, 16), jpegScan()),
    ],
    ['a scan before its frame', jpegBytes(jpegScan(), jpegFrame(16, 16))],
    ['a zero-height frame', jpegBytes(jpegFrame(16, 0), jpegScan())],
    ['a truncated segment', jpegBytes(jpegFrame(16, 16)).subarray(0, 8)],
    ['a zero-width PNG', pngBytes(0, 16)],
    ['a GIF with no frame', gifBytes(16, 16).subarray(0, 27)],
    ['a WebP', new TextEncoder().encode('RIFF\0\0\0\0WEBPVP8 ')],
    ['no recognisable header', new Uint8Array(64)],
  ])('drops %s', (_, bytes) => {
    expect(decodableRasterType(bytes)).toBeNull()
  })
})
