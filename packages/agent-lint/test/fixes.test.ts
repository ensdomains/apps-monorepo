import { describe, expect, it } from 'vitest'
import { selfFixes, shellWord } from '../src/fixes.ts'

describe('shellWord', () => {
  it('leaves a plain path as it is', () => {
    expect(shellWord('/repo/apps/portal/src/a.tsx')).toBe(
      '/repo/apps/portal/src/a.tsx',
    )
  })

  it('quotes a route path with $ so the shell does not expand it', () => {
    expect(shellWord('/repo/src/routes/$name/index.tsx')).toBe(
      "'/repo/src/routes/$name/index.tsx'",
    )
  })

  it('keeps a single quote inside a quoted word', () => {
    expect(shellWord("/repo/it's.tsx")).toBe("'/repo/it'\\''s.tsx'")
  })
})

describe('selfFixes', () => {
  const input = {
    biome: '/repo/node_modules/.bin/biome',
    config: '/tmp/agent-lint-config-abc/biome.jsonc',
    root: '/repo',
    isCleanAtBase: () => true,
  }

  it('gives one command for every class-order finding, each file once, by absolute path', () => {
    expect(
      selfFixes({
        ...input,
        findings: [
          { rule: 'lint/nursery/useSortedClasses', path: 'src/a.tsx' },
          { rule: 'lint/nursery/useSortedClasses', path: 'src/a.tsx' },
          {
            rule: 'lint/nursery/useSortedClasses',
            path: 'src/routes/$name.tsx',
          },
          { rule: 'lint/style/useConst', path: 'src/b.ts' },
        ],
      }),
    ).toEqual([
      {
        rule: 'lint/nursery/useSortedClasses',
        command:
          "/repo/node_modules/.bin/biome lint --write --only=nursery/useSortedClasses --config-path=/tmp/agent-lint-config-abc/biome.jsonc /repo/src/a.tsx '/repo/src/routes/$name.tsx'",
        findings: 3,
        paths: ['src/a.tsx', 'src/routes/$name.tsx'],
      },
    ])
  })

  it('leaves out of the command a file whose base already had a class-order finding', () => {
    expect(
      selfFixes({
        ...input,
        isCleanAtBase: (_rule, path) => path !== 'src/old.tsx',
        findings: [
          { rule: 'lint/nursery/useSortedClasses', path: 'src/a.tsx' },
          { rule: 'lint/nursery/useSortedClasses', path: 'src/old.tsx' },
        ],
      }),
    ).toEqual([
      {
        rule: 'lint/nursery/useSortedClasses',
        command:
          '/repo/node_modules/.bin/biome lint --write --only=nursery/useSortedClasses --config-path=/tmp/agent-lint-config-abc/biome.jsonc /repo/src/a.tsx',
        findings: 1,
        paths: ['src/a.tsx'],
      },
    ])
  })

  it('gives no command when every file with the finding had one at the base', () => {
    expect(
      selfFixes({
        ...input,
        isCleanAtBase: () => false,
        findings: [
          { rule: 'lint/nursery/useSortedClasses', path: 'src/old.tsx' },
        ],
      }),
    ).toEqual([])
  })

  it('gives no command when no finding fixes itself', () => {
    expect(
      selfFixes({
        ...input,
        findings: [{ rule: 'lint/style/useConst', path: 'src/b.ts' }],
      }),
    ).toEqual([])
  })
})
