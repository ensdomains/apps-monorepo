import { afterEach, describe, expect, it, vi } from 'vitest'
import { bigname, withTimeout } from './bigname'

describe('withTimeout', () => {
  it('keeps the caller able to cancel the request', () => {
    const controller = new AbortController()
    const { signal } = withTimeout({ signal: controller.signal })

    expect(signal?.aborted).toBe(false)
    controller.abort()
    expect(signal?.aborted).toBe(true)
  })

  it('adds a timeout when the caller passes no signal', () => {
    expect(withTimeout(undefined).signal).toBeInstanceOf(AbortSignal)
  })
})

describe('bigname', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('revalidates with bigname instead of reusing the browser cache', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ data: {} }))
    vi.stubGlobal('fetch', fetchMock)

    await bigname.status()

    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      expect.any(String),
      expect.objectContaining({ cache: 'no-cache' }),
    )
  })
})
