import { spawnSync } from 'node:child_process'
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, extname, join, matchesGlob } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { afterAll, describe, expect, it } from 'vitest'
import { parseBiomeReport } from '../src/biome.ts'
import { biomeBin, biomeConfig, fixturesDir, packageDir } from '../src/paths.ts'
import { runtimeBiomeConfig } from '../src/runtimeConfig.ts'

// A GritQL pattern that reads a variable its branch never bound makes the
// engine log a line for every node it tries. Biome hides those lines unless
// --verbose is given, but counts them against the findings it prints, so a
// whole-file run can print none of its findings. Every plugin runs here, with
// the runtime config, over two sets of code, and none may log: generated code
// of every form, placed where each plugin's scope reaches, and the plugins'
// own test cases, which exercise the forms each plugin looks for.

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

type PluginEntry = {
  readonly path: string
  readonly included: ReadonlyArray<string>
  readonly excluded: ReadonlyArray<string>
}

/** A plugin path of the config, which is relative to the config's folder. */
const inConfigFolder = (path: string): string =>
  join(dirname(biomeConfig), path)

/** Every plugin with its scope; a plugin with no scope runs everywhere. */
const pluginEntries = (): ReadonlyArray<PluginEntry> => {
  const { config, error } = ts.parseConfigFileTextToJson(
    biomeConfig,
    readFileSync(biomeConfig, 'utf8'),
  )
  if (error !== undefined) throw new Error(`could not parse ${biomeConfig}`)
  const plugins: ReadonlyArray<unknown> =
    isRecord(config) && Array.isArray(config.plugins) ? config.plugins : []
  return plugins.flatMap((plugin): ReadonlyArray<PluginEntry> => {
    if (typeof plugin === 'string') {
      return [{ path: inConfigFolder(plugin), included: ['**'], excluded: [] }]
    }
    if (!isRecord(plugin) || typeof plugin.path !== 'string') return []
    const globs: ReadonlyArray<string> = Array.isArray(plugin.includes)
      ? plugin.includes.filter(
          (glob: unknown): glob is string => typeof glob === 'string',
        )
      : ['**']
    return [
      {
        path: inConfigFolder(plugin.path),
        included: globs.filter((glob) => !glob.startsWith('!')),
        excluded: globs
          .filter((glob) => glob.startsWith('!'))
          .map((glob) => glob.slice(1)),
      },
    ]
  })
}

const ANY_FILE = [
  'ts',
  'tsx',
  'mts',
  'cts',
  'd.ts',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'css',
] as const

/** A glob segment with `**` and `*` replaced by a generated name. */
const named = (segment: string): string =>
  segment.replaceAll('**', 'generated').replaceAll('*', 'generated')

/** The file names a glob's last segment matches. */
const namesFor = (last: string): ReadonlyArray<string> => {
  if (last === '**')
    return ANY_FILE.map((extension) => `generated.${extension}`)
  if (last.endsWith('.*')) {
    return ['ts', 'tsx'].map(
      (extension) => `${named(last.slice(0, -2))}.${extension}`,
    )
  }
  return [named(last)]
}

/** Files a glob matches, as relative paths. */
const placesFor = (glob: string): ReadonlyArray<string> => {
  const segments = glob.replace(/^\*\*\//u, '').split('/')
  const folders = segments.slice(0, -1).map(named)
  return namesFor(segments.at(-1) ?? '**').map((name) =>
    [...folders, name].join('/'),
  )
}

/** A file's kind: its extension, or `.d.ts` for a declaration file. */
const kindOf = (place: string): string =>
  place.endsWith('.d.ts') ? '.d.ts' : extname(place)

/** A sibling of `place` that its scope still matches: a label after the first part of its name. */
const beside = (place: string, label: string): string => {
  const name = basename(place)
  const dot = name.indexOf('.')
  return join(
    dirname(place),
    `${name.slice(0, dot)}-${label}${name.slice(dot)}`,
  )
}

const MODULES = [
  './generated-local',
  '../generated-parent/item',
  '@generated-scope/kit',
  'valibot',
  'neverthrow',
  'xstate',
  'react',
  '@tanstack/react-query',
  'viem',
  'drizzle-orm',
  'hono',
] as const

const LIBRARY_NAMES = [
  'parse',
  'parseAsync',
  'assert',
  'parser',
  'safeParse',
  'db',
  'ok',
  'err',
  'Result',
  'fromPromise',
  'assign',
  'useQuery',
  'useEffect',
  'useState',
  'createPublicClient',
  'eq',
] as const

/** Imports and exports of every form, for each module. */
const moduleLines = (typed: boolean): ReadonlyArray<string> => [
  ...MODULES.flatMap((source, index) => [
    `import defaultItem${index} from '${source}'`,
    `import * as spaceItem${index} from '${source}'`,
    `import { shortItem${index} } from '${source}'`,
    `import { originalItem${index} as localItem${index} } from '${source}'`,
    `import mixedDefault${index}, { mixedItem${index}, mixedOther${index} as mixedLocal${index} } from '${source}'`,
    `import pairDefault${index}, * as pairSpace${index} from '${source}'`,
    `import { 'quoted-name-${index}' as quotedItem${index} } from '${source}'`,
    `import '${source}'`,
    `export { againItem${index} } from '${source}'`,
    `export { againOriginal${index} as againLocal${index}, default as againDefault${index} } from '${source}'`,
    `export * as againSpace${index} from '${source}'`,
    ...(index === 0 ? [`export * from '${source}'`] : []),
    ...(typed
      ? [
          `import type { TypeItem${index} } from '${source}'`,
          `import { type InlineType${index}, valueItem${index} } from '${source}'`,
          `import type TypeDefault${index} from '${source}'`,
          `import type * as TypeSpace${index} from '${source}'`,
          `export type { AgainType${index} } from '${source}'`,
        ]
      : []),
  ]),
  ...LIBRARY_NAMES.map(
    (name, index) =>
      `import { ${name} } from '${MODULES[index % MODULES.length] ?? ''}'`,
  ),
  ...LIBRARY_NAMES.map(
    (name, index) =>
      `import { ${name} as ${name}Renamed } from '${MODULES[(index + 3) % MODULES.length] ?? ''}'`,
  ),
  ...LIBRARY_NAMES.map(
    (name, index) =>
      `export { ${name} as ${name}Again } from '${MODULES[(index + 5) % MODULES.length] ?? ''}'`,
  ),
]

/** Uses of every imported name: calls, members, shadowing, namespaces, local exports. */
const referenceLines = (): ReadonlyArray<string> => [
  ...MODULES.flatMap((_, index) => [
    `defaultItem${index}(shortItem${index}, localItem${index}, quotedItem${index})`,
    `spaceItem${index}.call(mixedItem${index}, mixedLocal${index}, mixedDefault${index})`,
    `pairSpace${index}.parse(pairDefault${index})`,
    `export const loaded${index} = await import('${MODULES[index] ?? ''}')`,
    `export const required${index} = require('${MODULES[index] ?? ''}')`,
  ]),
  ...LIBRARY_NAMES.flatMap((name) => [
    `${name}(${name}Renamed)`,
    `export const ${name}Held = [${name}, ${name}Renamed]`,
  ]),
  'export function shadowing(parse) { return parse(db) }',
  'export const lifted = () => fromPromise(parseAsync(spaceItem3), (error) => error)',
  'const localValue = 1',
  'const otherLocal = 2',
  'export { localValue, otherLocal as renamedLocal, quotedItem0 as "quoted-out" }',
]

// Writes a template placeholder into the generated code.
const DOLLAR = '$'

const sharedBody = (typed: boolean): ReadonlyArray<string> => {
  const type = (text: string): string => (typed ? text : '')
  return [
    `export const LIMIT_COUNT = 10${type(' as const')}`,
    `export let counter${type(': number')} = 0`,
    "export var legacyValue = 'value'",
    `export async function fetchValue(input${type(': string')})${type(': Promise<string>')} {`,
    '  try {',
    '    const response = await fetch(input)',
    '    if (!response.ok) throw new Error(String(response.status))',
    '    return await response.text()',
    '  } catch (error) {',
    '    console.error(error)',
    '    return JSON.parse(input)',
    '  } finally {',
    '    counter += 1',
    '  }',
    '}',
    `export function* stepper(limit${type(': number')}) {`,
    '  for (let step = 0; step < limit; step++) yield step',
    '}',
    `export async function* streamer(source${type(': AsyncIterable<number>')}) {`,
    '  for await (const item of source) yield* [item]',
    '}',
    `export const arrow = (value${type(': unknown')}) => value ?? null`,
    `export class Holder${type('<TValue>')} extends Object {`,
    `  ${type('readonly ')}label${type(': string')} = 'holder'`,
    `  #secret${type(': number')} = 1`,
    '  static created = 0',
    '  static { Holder.created += 1 }',
    `  constructor(${type('private ')}value${type(': TValue')}) { super(); this.value = value }`,
    '  get size() { return this.#secret }',
    '  set size(next) { this.#secret = next }',
    `  describe() { return \`${DOLLAR}{this.label}:${DOLLAR}{String(this.value)}\` }`,
    '}',
    'export class TaggedFailure extends Error {',
    "  name = 'TaggedFailure'",
    '}',
    '@generatedMark',
    'export class DecoratedHolder {',
    '  @generatedField() accessor tracked = 1',
    '  static accessor shared = 2',
    '  @generatedMethod({ option: true }) run() { return this.tracked }',
    '  @generatedMark get current() { return this.tracked }',
    '}',
    'export const settings = {',
    '  mode: "plain",',
    '  nested: { deep: [1, 2, 3] },',
    '  method() { return this.mode },',
    '  ...defaultItem0,',
    '}',
    'const { mode, nested: { deep } } = settings',
    'const [first, ...rest] = deep',
    'export const chained = settings?.nested?.deep?.[0]',
    'export const optionalCall = settings.method?.()',
    'export const total = rest.map((item) => item * 2).filter(Boolean).reduce((sum, item) => sum + item, first)',
    `export const tagged = generatedTag\`text ${DOLLAR}{counter} more\``,
    `export const raw = String.raw\`raw ${DOLLAR}{first}\``,
    'switch (mode) {',
    "  case 'plain':",
    '    counter = 2',
    '    break',
    '  default:',
    '    counter = 3',
    '}',
    'outer: for (const key in settings) { if (key) continue outer }',
    'while (counter < 0) counter++',
    'do { counter-- } while (counter > 100)',
    'export const created = new Holder(new Map([[1, "one"]]))',
    'export const matched = /generated-(\\d+)/u.exec(legacyValue)',
    'export const posted = fetch("https://example.invalid/generated", { method: "POST", body: JSON.stringify(settings) })',
    'export const wrapped = generatedWrap(fetch("https://example.invalid/generated", { method: "GET" }), fetch(legacyValue))',
    'export const env = import.meta.env.VITE_GENERATED_VALUE',
    'export const queryKey = ["generated", counter]',
    'export const emitted = (() => { void 0; delete settings.mode; return typeof settings })()',
    'if (mode === "plain") { counter = 4 } else if (mode) { counter = 5 } else { counter = 6 }',
    'export function withResource() { using handle = generatedOpen(); return handle }',
    'export async function withLaterResource() { await using handle = generatedOpen(); return handle }',
  ]
}

const typeLines: ReadonlyArray<string> = [
  "import requiredModule = require('./generated-required')",
  'import aliasItem = GeneratedSpace.inner',
  'export interface GeneratedShape { id: string; count: number; nested: { flag: boolean } }',
  'export interface Indexed { [key: string]: number; readonly [index: number]: number }',
  'export type GeneratedUnion = "first" | "second" | "third"',
  'export type GeneratedMapped<T> = { readonly [K in keyof T]?: T[K] }',
  'export type Unwrapped<T> = T extends Promise<infer TInner> ? TInner : T',
  'export type GeneratedTuple = [first: string, second?: number, ...rest: boolean[]]',
  'export type GeneratedCall = (value: number, other?: string) => void',
  'export enum GeneratedKind { First = "first", Second = "second" }',
  'export const enum GeneratedConstKind { One = 1 }',
  'export declare const declaredValue: GeneratedShape',
  'export namespace GeneratedSpace { export const inner = 1 }',
  "declare module 'generated-ambient' { export const ambientValue: number }",
  'declare global { interface GeneratedWindow { generatedFlag: boolean } }',
  'export function overloaded(value: string): string',
  'export function overloaded(value: number): number',
  'export function overloaded(value: unknown) { return value }',
  'export const asserted = declaredValue as unknown as GeneratedShape',
  'export const nonNull = declaredValue!.id',
  'export const satisfied = { id: "x", count: 1, nested: { flag: true } } satisfies GeneratedShape',
  'export function generic<TFirst, TSecond extends TFirst>(first: TFirst, second: TSecond): [TFirst, TSecond] { return [first, second] }',
  'export abstract class AbstractHolder { abstract run(): void; protected value?: number }',
  'export const amount: bigint = 10n',
  `export const address: \`0x${DOLLAR}{string}\` = "0x${'0'.repeat(40)}"`,
  'export const used = [requiredModule, aliasItem]',
]

const jsxLines = (typed: boolean): ReadonlyArray<string> => [
  typed
    ? 'export const GeneratedPanel = ({ title, items, onPick }: { title: string; items: ReadonlyArray<string>; onPick: (item: string) => void }) => {'
    : 'export const GeneratedPanel = ({ title, items, onPick }) => {',
  '  const [open, setOpen] = useState(false)',
  '  useEffect(() => { fetchValue(title) }, [title])',
  '  const query = useQuery({ queryKey: ["generated", title], queryFn: () => fetchValue(title) })',
  '  if (query.isLoading || query.isError) return null',
  '  return (',
  '    <>',
  '      <section className="flex gap-2 outline-none" style={{ color: "red" }} {...settings}>',
  '        <h2>{title}</h2>',
  '        <button type="button" onClick={() => setOpen(!open)}><span aria-hidden="true">x</span></button>',
  '        {open && items.map((item, index) => <GeneratedRow key={index} label={item} onPick={() => onPick(item)} />)}',
  '        {open ? <p>open</p> : <p>closed</p>}',
  '        <GeneratedSpace.Member value={title}>text</GeneratedSpace.Member>',
  '        <input value={title} onChange={(event) => onPick(event.target.value)} />',
  '      </section>',
  '    </>',
  '  )',
  '}',
  typed
    ? 'const GeneratedRow = (props: { label: string; onPick: () => void }) => <li onClick={props.onPick}>{props.label}</li>'
    : 'const GeneratedRow = (props) => <li onClick={props.onPick}>{props.label}</li>',
  'export default function GeneratedPage() { return <GeneratedPanel title="x" items={[]} onPick={() => undefined} /> }',
]

const commonJsLines: ReadonlyArray<string> = [
  "const requiredItem = require('./generated-required')",
  "const { parse, db } = require('valibot')",
  'function helperFunction(value) {',
  '  try { return parse(value) } catch (error) { return db(error) }',
  '}',
  'class CommonHolder { run() { return requiredItem() } }',
  'exports.helperFunction = helperFunction',
  'module.exports = { helperFunction, CommonHolder }',
  '',
]

const commonTypeScriptLines: ReadonlyArray<string> = [
  "import requiredItem = require('./generated-required')",
  "import type { TypeItem } from './generated-types'",
  'const settings: { item: unknown; shape?: TypeItem } = { item: requiredItem }',
  'export = settings',
  '',
]

const declarationLines: ReadonlyArray<string> = [
  "import type { TypeItem } from './generated-types'",
  "declare module 'generated-ambient' { export const ambientValue: TypeItem }",
  'declare global { interface GeneratedWindow { generatedFlag: boolean } }',
  'declare namespace GeneratedDeclared { const inner: number }',
  'export declare function overloaded(value: string): string',
  'export declare function overloaded(value: number): number',
  'export declare class DeclaredHolder { readonly label: string; run(): void }',
  'export interface DeclaredShape { [key: string]: unknown }',
  'export type DeclaredUnion = "first" | "second"',
  'export {}',
  '',
]

const STYLESHEET = [
  ':root { --generated-color: #123456; }',
  '.generated-box { outline: none; color: var(--generated-color); }',
  '.generated-box:focus { outline: 0; }',
  '@media (min-width: 40rem) { .generated-box { display: flex; } }',
  '.generated-other { @apply flex gap-2 outline-none; }',
  '',
].join('\n')

const typeScript = [
  ...moduleLines(true),
  ...referenceLines(),
  ...sharedBody(true),
  ...typeLines,
]
const javaScript = [
  ...moduleLines(false),
  ...referenceLines(),
  ...sharedBody(false),
]

const SOURCES: Readonly<Record<string, string>> = {
  '.ts': [...typeScript, 'export { settings as default }', ''].join('\n'),
  '.mts': [...typeScript, 'export default settings', ''].join('\n'),
  '.tsx': [...typeScript, ...jsxLines(true), ''].join('\n'),
  '.js': [...javaScript, 'export default class GeneratedDefault {}', ''].join(
    '\n',
  ),
  '.mjs': [...javaScript, 'export default settings', ''].join('\n'),
  '.jsx': [...javaScript, ...jsxLines(false), ''].join('\n'),
  '.cjs': commonJsLines.join('\n'),
  '.cts': commonTypeScriptLines.join('\n'),
  '.d.ts': declarationLines.join('\n'),
  '.css': STYLESHEET,
}

// Words that cannot stand as an imported or called name.
const RESERVED = new Set(
  'await break case catch class const continue debugger default delete do else enum export extends false finally for from function if implements import in instanceof interface let new null of package private protected public return static super switch this throw true try type typeof var void while with yield'.split(
    ' ',
  ),
)

/** A plugin's text without its comment lines. */
const pluginText = (plugin: PluginEntry): string =>
  readFileSync(plugin.path, 'utf8')
    .split('\n')
    .filter((line) => !line.trim().startsWith('//'))
    .join('\n')

/** Each code snippet of a plugin, its metavariables filled in. */
const pluginSnippets = (plugin: PluginEntry): ReadonlyArray<string> =>
  [...pluginText(plugin).matchAll(/`([^`]+)`/gu)].map(
    ([, body = '']) =>
      `${body
        .replaceAll('$...', 'generatedRest')
        .replaceAll(/\$[A-Za-z_]\w*/gu, 'generatedHole')}\n`,
  )

/** Each name a plugin's regular expressions list, imported, called and called as a member. */
const pluginNamesText = (plugin: PluginEntry): string => {
  const names = [
    ...new Set(
      [...pluginText(plugin).matchAll(/r"((?:[^"\\]|\\.)*)"/gu)].flatMap(
        ([, body = '']) => body.match(/[A-Za-z_]\w{2,}/gu) ?? [],
      ),
    ),
  ].filter((name) => !RESERVED.has(name))
  return [
    ...names.flatMap((name, index) => [
      `import { ${name} } from 'generated-names'`,
      `import { ${name} as renamedName${index} } from 'generated-names'`,
    ]),
    ...names.flatMap((name, index) => [
      `${name}(generatedValue, renamedName${index})`,
      `generatedHolder.${name}(generatedValue)`,
    ]),
    '',
  ].join('\n')
}

/** A plugin finding carries its `[id]`; a log line keeps the bare category. */
const logLines = (cwd: string, files: ReadonlyArray<string>) => {
  const result = spawnSync(
    biomeBin,
    [
      'lint',
      `--config-path=${config.path}`,
      '--reporter=json',
      '--verbose',
      '--max-diagnostics=none',
      '--colors=off',
      '--',
      ...files,
    ],
    { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 },
  )
  const run = parseBiomeReport(result.stdout)
  return {
    errors: run.errors,
    logs: [
      ...new Set(
        run.diagnostics
          .filter((diagnostic) => diagnostic.rule === 'plugin')
          .map((diagnostic) => `${diagnostic.path}: ${diagnostic.message}`),
      ),
    ],
    pluginFindings: run.diagnostics.filter((diagnostic) =>
      diagnostic.rule.startsWith('plugin/'),
    ).length,
  }
}

/** The text of a string expression the TypeScript parser can read without running it. */
const constantText = (node: ts.Node): string | undefined => {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text
  }
  // A placeholder becomes a generated name.
  if (ts.isTemplateExpression(node)) {
    return [
      node.head.text,
      ...node.templateSpans.map((span) => `generated${span.literal.text}`),
    ].join('')
  }
  if (
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    node.expression.name.text === 'join' &&
    ts.isArrayLiteralExpression(node.expression.expression)
  ) {
    const parts = node.expression.expression.elements.map(constantText)
    const [separatorNode] = node.arguments
    const separator =
      separatorNode === undefined ? ',' : constantText(separatorNode)
    const texts = parts.filter((part): part is string => part !== undefined)
    return separator === undefined || texts.length !== parts.length
      ? undefined
      : texts.join(separator)
  }
  return undefined
}

/** Every string expression in a source file, the outermost one where they nest. */
const constantTexts = (node: ts.Node): ReadonlyArray<string> => {
  const text = constantText(node)
  if (text !== undefined) return [text]
  return node.getChildren().flatMap(constantTexts)
}

/**
 * The code the package's plugin tests hold inline: every string they build
 * without running, in each test file that runs Biome, that reads like code.
 */
const inlineCases = (): ReadonlyArray<string> => {
  const testDir = join(packageDir, 'test')
  const own = basename(fileURLToPath(import.meta.url))
  return [
    ...new Set(
      readdirSync(testDir)
        .filter((file) => file.endsWith('.test.ts') && file !== own)
        .map((file) => ({
          file,
          text: readFileSync(join(testDir, file), 'utf8'),
        }))
        .filter(({ text }) => text.includes('runBiome('))
        .flatMap(({ file, text }) =>
          constantTexts(
            ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true),
          ),
        )
        .filter((text) => text.length >= 8 && /[(){};=<]/u.test(text)),
    ),
  ]
}

const plugins = pluginEntries()
const places = [
  ...new Set(plugins.flatMap((plugin) => plugin.included.flatMap(placesFor))),
].sort()

/** Whether a plugin's scope takes a file. */
const covers = (plugin: PluginEntry, place: string): boolean =>
  plugin.included.some((glob) => matchesGlob(place, glob)) &&
  !plugin.excluded.some((glob) => matchesGlob(place, glob))

/** Which plugins' scopes take a file. */
const scopeOf = (place: string): string =>
  plugins.map((plugin) => (covers(plugin, place) ? '1' : '0')).join('')

const CODE_KINDS = ['.ts', '.tsx', '.mts', '.js', '.jsx', '.mjs']

/**
 * Code each plugin itself names, so that a plugin that matches a specific
 * call or name is tried on it: its names once for each kind of code file its
 * scope takes, and each of its snippets alone in a TypeScript or TSX file,
 * so that one that does not parse leaves the others whole.
 */
const pluginFormFiles = (): ReadonlyArray<readonly [string, string]> =>
  plugins.flatMap((plugin, index) => {
    const placeOf = (kind: string): string | undefined =>
      places.find(
        (candidate) => kindOf(candidate) === kind && covers(plugin, candidate),
      )
    const names = pluginNamesText(plugin)
    const named = CODE_KINDS.flatMap((kind) => {
      const place = placeOf(kind)
      return place === undefined
        ? []
        : [[beside(place, `plugin-names-${index}`), names] as const]
    })
    const snippets = pluginSnippets(plugin).flatMap((snippet, at) => {
      const place = placeOf(/<[A-Za-z>]/u.test(snippet) ? '.tsx' : '.ts')
      return place === undefined
        ? []
        : [[beside(place, `plugin-snippet-${index}-${at}`), snippet] as const]
    })
    return [...named, ...snippets]
  })

/** One place of each kind for each set of plugins that runs there. */
const distinctPlaces = (kinds: ReadonlyArray<string>): ReadonlyArray<string> =>
  places
    .filter((place) => kinds.includes(kindOf(place)))
    .map((place) => ({ place, key: `${kindOf(place)} ${scopeOf(place)}` }))
    .filter(
      ({ key }, index, all) =>
        all.findIndex((other) => other.key === key) === index,
    )
    .map(({ place }) => place)

const root = mkdtempSync(join(tmpdir(), 'agent-lint-plugin-logs-'))
const config = runtimeBiomeConfig()
afterAll(() => {
  rmSync(root, { recursive: true, force: true })
  rmSync(config.dir, { recursive: true, force: true })
})

const writeAll = (folder: string, files: ReadonlyMap<string, string>): void => {
  for (const [path, text] of files) {
    mkdirSync(dirname(join(folder, path)), { recursive: true })
    writeFileSync(join(folder, path), text)
  }
}

describe('the GritQL plugins', () => {
  it('have generated code for every kind of file their scopes name', () => {
    expect(places.length).toBeGreaterThan(0)
    expect(
      places.filter((place) => SOURCES[kindOf(place)] === undefined),
    ).toEqual([])
  })

  it('log nothing on generated code of every form', () => {
    const files = new Map([
      ...places.map((place) => [place, SOURCES[kindOf(place)] ?? ''] as const),
      ...pluginFormFiles(),
    ])
    const folder = join(root, 'generated')
    writeAll(folder, files)
    const run = logLines(folder, [...files.keys()])
    expect(run.errors).toEqual([])
    expect(run.logs).toEqual([])
    // A guard against a run that reached no plugin at all.
    expect(run.pluginFindings).toBeGreaterThan(0)
  })

  it("log nothing on the plugins' own fixtures and inline test cases", () => {
    const folder = join(root, 'own-cases')
    // The fixtures, each plugin's folder copied out as test/plugins.test.ts does.
    for (const plugin of readdirSync(fixturesDir)) {
      cpSync(join(fixturesDir, plugin), join(folder, plugin), {
        recursive: true,
      })
    }
    const fixtures = readdirSync(folder, {
      recursive: true,
      withFileTypes: true,
    })
      .filter((entry) => entry.isFile())
      .map((entry) =>
        join(entry.parentPath, entry.name).slice(folder.length + 1),
      )
    // The tests hold no path for most inline cases, so each goes to one
    // TypeScript and one TSX place for every set of plugins that runs there.
    const cases = inlineCases()
    const inline = new Map(
      cases.flatMap((text, index) =>
        distinctPlaces(['.ts', '.tsx']).map(
          (place) => [beside(place, `inline-${index}`), text] as const,
        ),
      ),
    )
    writeAll(folder, inline)
    expect(fixtures.length).toBeGreaterThan(0)
    expect(cases.length).toBeGreaterThan(0)
    const run = logLines(folder, [...fixtures, ...inline.keys()])
    expect(run.errors).toEqual([])
    expect(run.logs).toEqual([])
    expect(run.pluginFindings).toBeGreaterThan(0)
  })
})
