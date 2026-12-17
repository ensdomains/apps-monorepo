import { describe, expect, it } from 'vitest'
import { startFolder } from '../src/startFolder.ts'

describe('startFolder', () => {
  it('starts from the folder the command was typed in, not the root pnpm runs it from', () => {
    expect(
      startFolder({
        repo: undefined,
        cwd: '/repo',
        typedIn: '/repo/apps/portal',
      }),
    ).toBe('/repo/apps/portal')
  })

  it('reads a relative --repo against the folder the command was typed in', () => {
    expect(
      startFolder({
        repo: '../../other',
        cwd: '/repo',
        typedIn: '/repo/apps/portal',
      }),
    ).toBe('/repo/other')
  })

  it('keeps an absolute --repo', () => {
    expect(
      startFolder({ repo: '/elsewhere', cwd: '/repo', typedIn: '/repo/apps' }),
    ).toBe('/elsewhere')
  })

  it('falls back to the current folder when run without pnpm', () => {
    expect(
      startFolder({ repo: undefined, cwd: '/repo/src', typedIn: undefined }),
    ).toBe('/repo/src')
  })
})
