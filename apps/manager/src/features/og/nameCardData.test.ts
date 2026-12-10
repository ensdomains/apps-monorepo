import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AvatarImages } from './avatarImage'

const mockGetRecords = vi.fn()

vi.mock('@ensdomains/ensjs/public', () => ({
  getRecords: (...args: unknown[]) => mockGetRecords(...args),
}))

vi.mock('@/lib/wagmi', () => ({
  publicClient: {},
}))

const { fetchNameOgCard } = await import('./nameCardData')

const AVATAR_MAX_BYTES = 2 * 1024 * 1024
const CHUNK_BYTES = 64 * 1024

/**
 * A response body delivered lazily, in chunks.
 *
 * `pull` rather than a pre-filled `start`, with `highWaterMark: 0` so the stream
 * reads ahead by nothing: `pulled` is then exactly what the consumer asked for,
 * which is what makes the memory bound observable rather than merely checking
 * that an oversized avatar gets dropped.
 */
function chunkedBody(totalBytes: number) {
  const state = { cancelled: false, pulled: 0 }

  const stream = new ReadableStream<Uint8Array>(
    {
      cancel() {
        state.cancelled = true
      },
      pull(controller) {
        const remaining = totalBytes - state.pulled
        if (remaining <= 0) {
          controller.close()
          return
        }

        const size = Math.min(CHUNK_BYTES, remaining)
        state.pulled += size
        controller.enqueue(new Uint8Array(size))
      },
    },
    { highWaterMark: 0 },
  )

  return { state, stream }
}

/** An avatar response, omitting `content-length` unless asked for one. */
function avatarResponse(
  stream: ReadableStream<Uint8Array>,
  declaredLength?: number,
) {
  const headers = new Headers({ 'content-type': 'image/png' })
  if (declaredLength !== undefined) {
    headers.set('content-length', String(declaredLength))
  }

  return new Response(stream, { headers })
}

const REENCODED = new Uint8Array([7, 7, 7])

/** An Images binding that returns {@link REENCODED}, or throws when asked to fail. */
function reencodingImages(outputType: string, fail = false): AvatarImages {
  const transformer: ImageTransformer = {
    transform: () => transformer,
    draw: () => transformer,
    async output() {
      if (fail) throw new Error('IMAGES_TRANSFORM_ERROR 9412')

      return {
        contentType: () => outputType,
        image: () => new Response(REENCODED).body ?? new ReadableStream(),
        response: () => new Response(REENCODED),
      }
    },
  }

  return { input: () => transformer }
}

const images = reencodingImages('image/png')

describe('fetchNameOgCard avatar cap', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    mockGetRecords.mockResolvedValue({
      texts: [{ key: 'avatar', value: 'https://example.test/a.png' }],
    })
  })

  it('embeds an avatar that fits under the cap', async () => {
    const { state, stream } = chunkedBody(4 * 1024)
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(avatarResponse(stream))

    const card = await fetchNameOgCard('test.eth', images)

    expect(card.avatar).toMatch(/^data:image\/png;base64,/)
    expect(state.pulled).toBe(4 * 1024)
  })

  it('drops an oversized avatar that never declares its length', async () => {
    const oversized = AVATAR_MAX_BYTES * 4
    const { state, stream } = chunkedBody(oversized)
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(avatarResponse(stream))

    const card = await fetchNameOgCard('test.eth', images)

    expect(card.avatar).toBeNull()
    // The point of the fix: the body is abandoned at the cap rather than being
    // allocated in full and rejected afterwards.
    expect(state.pulled).toBeLessThanOrEqual(AVATAR_MAX_BYTES + CHUNK_BYTES)
    expect(state.pulled).toBeLessThan(oversized)
    expect(state.cancelled).toBe(true)
  })

  it('rejects a declared oversized length without reading the body', async () => {
    const { state, stream } = chunkedBody(AVATAR_MAX_BYTES * 4)
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      avatarResponse(stream, AVATAR_MAX_BYTES + 1),
    )

    const card = await fetchNameOgCard('test.eth', images)

    expect(card.avatar).toBeNull()
    expect(state.pulled).toBe(0)
  })

  it('drops an SVG avatar without reading the body', async () => {
    const { state, stream } = chunkedBody(4 * 1024)
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(stream, { headers: { 'content-type': 'image/svg+xml' } }),
    )

    const card = await fetchNameOgCard('test.eth')

    expect(card.avatar).toBeNull()
    expect(state.pulled).toBe(0)
  })

  it('builds the avatar URI from the bare media type, not the raw header', async () => {
    const { stream } = chunkedBody(4 * 1024)
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(stream, {
        headers: { 'content-type': 'IMAGE/PNG; charset=binary' },
      }),
    )

    const card = await fetchNameOgCard('test.eth')

    expect(card.avatar).toMatch(/^data:image\/png;base64,[A-Za-z0-9+/]+=*$/)
  })

  it('still returns a themed card when the avatar fetch fails', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('upstream down'))
    mockGetRecords.mockResolvedValue({
      texts: [
        { key: 'avatar', value: 'https://example.test/a.png' },
        { key: 'theme', value: '#E72A96' },
      ],
    })

    const card = await fetchNameOgCard('test.eth', images)

    expect(card).toEqual({
      avatar: null,
      name: 'test.eth',
      themeColor: '#E72A96',
    })
  })

  it('reads no coin records, since the card never shows an address', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('upstream down'))

    await fetchNameOgCard('test.eth', images)

    expect(mockGetRecords).toHaveBeenCalledWith(expect.anything(), {
      name: 'test.eth',
      texts: ['avatar', 'theme'],
    })
  })
})

describe('fetchNameOgCard avatar re-encoding', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    mockGetRecords.mockResolvedValue({
      texts: [{ key: 'avatar', value: 'https://example.test/a.png' }],
    })
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      const { stream } = chunkedBody(4 * 1024)
      return avatarResponse(stream)
    })
  })

  it('embeds the re-encoded bytes, never the fetched ones', async () => {
    const card = await fetchNameOgCard(
      'test.eth',
      reencodingImages('image/png'),
    )

    expect(card.avatar).toBe(
      `data:image/png;base64,${btoa(String.fromCharCode(...REENCODED))}`,
    )
  })

  it('labels the avatar with the type the binding produced', async () => {
    const card = await fetchNameOgCard(
      'test.eth',
      reencodingImages('image/jpeg'),
    )

    expect(card.avatar).toMatch(/^data:image\/jpeg;base64,/)
  })

  it('embeds a vector avatar as fetched, since there is no raster to decode', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      async () =>
        new Response('<svg/>', {
          headers: { 'content-type': 'image/svg+xml' },
        }),
    )

    const card = await fetchNameOgCard('test.eth', undefined)

    expect(card.avatar).toBe(`data:image/svg+xml;base64,${btoa('<svg/>')}`)
  })

  it('renders without an avatar when no binding is configured', async () => {
    const card = await fetchNameOgCard('test.eth', undefined)

    expect(card.avatar).toBeNull()
  })

  it('renders without an avatar when the binding rejects the input', async () => {
    const card = await fetchNameOgCard(
      'test.eth',
      reencodingImages('image/png', true),
    )

    expect(card.avatar).toBeNull()
  })
})
