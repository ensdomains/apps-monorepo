import { execFileSync, spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { packageDir } from '../src/paths.ts'

const RULE = 'agent/ensjs-error-cause'

const git = (root: string, args: ReadonlyArray<string>): string =>
  execFileSync(
    'git',
    [
      '-C',
      root,
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.com',
      '-c',
      'commit.gpgsign=false',
      '-c',
      'core.hooksPath=/dev/null',
      ...args,
    ],
    { encoding: 'utf8' },
  ).trim()

const write = (root: string, files: Readonly<Record<string, string>>): void => {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), content)
  }
}

// Stand-ins for ENSjs and the TaggedError factory, as their own modules.
const LIBRARIES = [
  "declare module '@ensdomains/ensjs/public' {",
  "  export type GetNameErrorType = (Error & { name: 'ReadFailed' }) | (Error & { name: 'NameNotNormalised' })",
  '  export function getName(client: unknown, parameters: { readonly address: string }): Promise<string | null>',
  '}',
  "declare module '@ens-apps/utils/neverthrow' {",
  '  export const TaggedError: <Tag extends string>(tag: Tag) => new <Args extends Record<string, unknown>>(args: { message?: string; cause?: unknown } & Args) => Error & Readonly<Args> & { readonly _tag: Tag }',
  '}',
  '',
].join('\n')

/** A module whose `fromPromise` wraps an ENSjs call into a class whose cause is `unknown`. */
const wrapper = (name: string): string =>
  [
    "import { TaggedError } from '@ens-apps/utils/neverthrow'",
    "import { getName } from '@ensdomains/ensjs/public'",
    "import { fromPromise } from 'neverthrow'",
    `class ${name}Error extends TaggedError('${name}Error')<{ cause: unknown }> {}`,
    `export const ${name.toLowerCase()} = (client: unknown) =>`,
    '  fromPromise(',
    "    getName(client, { address: '0x1' }),",
    `    (cause) => new ${name}Error({ cause }),`,
    '  )',
    '',
  ].join('\n')

/** A repo whose base holds a wrapper already, with neverthrow linked in. */
const baseRepo = (): { readonly root: string; readonly base: string } => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'agent-lint-ensjs-')))
  git(root, ['init', '--quiet'])
  write(root, {
    '.gitignore': 'node_modules\n',
    'tsconfig.json': JSON.stringify({
      compilerOptions: {
        strict: true,
        target: 'ES2022',
        module: 'ESNext',
        moduleResolution: 'bundler',
      },
      include: ['src'],
    }),
    'src/libraries.d.ts': LIBRARIES,
    'src/existing.ts': wrapper('Existing'),
  })
  git(root, ['add', '--all'])
  git(root, ['commit', '--quiet', '--message', 'base'])
  mkdirSync(join(root, 'node_modules'))
  symlinkSync(
    realpathSync(join(packageDir, 'node_modules', 'neverthrow')),
    join(root, 'node_modules', 'neverthrow'),
  )
  return { root, base: git(root, ['rev-parse', 'HEAD']) }
}

type Finding = {
  readonly path: string
  readonly rule: string
  readonly line: number
  readonly message: string
}

type Report = {
  readonly findings: ReadonlyArray<Finding>
  readonly errors: ReadonlyArray<string>
}

const reportOf = (root: string, base: string): Report => {
  const run = spawnSync(
    process.execPath,
    [
      '--experimental-strip-types',
      '--disable-warning=ExperimentalWarning',
      join(packageDir, 'src', 'cli.ts'),
      '--repo',
      root,
      '--base',
      base,
      '--json',
    ],
    { encoding: 'utf8' },
  )
  const report: Report = JSON.parse(run.stdout)
  return report
}

/** The wrapper written as the message asks: the field typed, the rejection passed on as that type. */
const FIXED = [
  "import { TaggedError } from '@ens-apps/utils/neverthrow'",
  "import { getName, type GetNameErrorType } from '@ensdomains/ensjs/public'",
  "import { fromPromise } from 'neverthrow'",
  "class NameReadError extends TaggedError('NameReadError')<{ cause: GetNameErrorType }> {}",
  'export const readName = (client: unknown) =>',
  '  fromPromise(',
  "    getName(client, { address: '0x1' }),",
  '    (error) => new NameReadError({ cause: error as GetNameErrorType }),',
  '  )',
  '',
].join('\n')

describe(`${RULE} through the command`, () => {
  it('reports an added wrapper once, and neither an untouched one nor one in a test file', () => {
    const { root, base } = baseRepo()
    write(root, {
      // A changed line elsewhere in the file leaves the wrapper's lines untouched.
      'src/existing.ts': `${wrapper('Existing')}export const touched = 1\n`,
      'src/added.ts': wrapper('Added'),
      'src/added.test.ts': wrapper('Tested'),
    })

    const found = reportOf(root, base).findings.filter(
      (finding) => finding.rule === RULE,
    )

    expect(found.map((finding) => `${finding.path}:${finding.line}`)).toEqual([
      'src/added.ts:8',
    ])
    expect(found.map((finding) => finding.message)).toEqual([
      "Type this TaggedError's cause with GetNameErrorType from @ensdomains/ensjs/public (a union if the flow can fail in several ways), not unknown, and pass the caught error on as that type in the mapper (cause as GetNameErrorType), the form the styleguide gives.",
    ])
  })

  it('passes the form its message asks for under every rule, the cast rule included', () => {
    const { root, base } = baseRepo()
    write(root, { 'src/readName.ts': FIXED })

    const report = reportOf(root, base)

    expect(report.errors).toEqual([])
    expect(
      report.findings.map(
        (finding) => `${finding.path}:${finding.line} ${finding.rule}`,
      ),
    ).toEqual([])
  })
})
