import { describe, expect, it } from 'vitest'
import { isRasterAvatar, reencodeAvatar } from './avatarImage'

describe('isRasterAvatar', () => {
  it.each([
    ['image/png', true],
    ['image/jpeg', true],
    ['image/webp', true],
    ['image/svg+xml', false],
    ['IMAGE/SVG+XML', false],
  ])('%s -> %s', (contentType, expected) => {
    expect(isRasterAvatar(contentType)).toBe(expected)
  })
})

describe('reencodeAvatar', () => {
  it('caps the longest edge at 280px and outputs a single-frame PNG', async () => {
    const calls: { transform: ImageTransform[]; output: ImageOutputOptions[] } =
      { transform: [], output: [] }
    const transformer: ImageTransformer = {
      transform(options) {
        calls.transform.push(options)
        return transformer
      },
      draw: () => transformer,
      async output(options) {
        calls.output.push(options)
        return {
          contentType: () => 'image/png',
          image: () =>
            new Response(new Uint8Array([1])).body ?? new ReadableStream(),
          response: () => new Response(),
        }
      },
    }

    await reencodeAvatar({ input: () => transformer }, new Uint8Array([9]))

    expect(calls.transform).toEqual([
      { width: 280, height: 280, fit: 'scale-down' },
    ])
    expect(calls.output).toEqual([{ format: 'image/png', anim: false }])
  })
})
