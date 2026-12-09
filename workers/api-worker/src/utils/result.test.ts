import { err, ok } from 'neverthrow'
import { describe, expect, it } from 'vitest'
import { catchThrown } from './result.js'

describe('catchThrown', () => {
  it.each([
    ['an Ok', ok('sent')],
    ['an Err', err('provider rejected')],
  ])('returns %s unchanged', async (_, result) => {
    expect(await catchThrown(async () => result)).toEqual(result)
  })

  it.each([
    ['an Error', new Error('offline')],
    ['a non-Error', 'offline'],
  ])('turns a thrown %s into an Err that keeps its text', async (_, thrown) => {
    const result = await catchThrown(async () => {
      throw thrown
    })

    expect(result).toEqual(
      err(
        expect.objectContaining({
          _tag: 'UNEXPECTED_THROW',
          message: 'offline',
          cause: thrown,
        }),
      ),
    )
  })
})
