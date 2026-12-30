import { join } from 'node:path'
import { RuleTester } from '@typescript-eslint/rule-tester'
import { afterAll, describe, it } from 'vitest'
import { noVagueNames } from '../../rules/noVagueNames.ts'

// RuleTester takes the test runner's hooks through static fields.
RuleTester.afterAll = afterAll
RuleTester.describe = describe
RuleTester.it = it
RuleTester.itOnly = it.only

const ruleTester = new RuleTester({
  languageOptions: {
    parserOptions: {
      projectService: true,
      tsconfigRootDir: join(import.meta.dirname, '..', 'rule-fixtures'),
    },
  },
})

ruleTester.run('no-vague-names', noVagueNames, {
  valid: [
    'export const response = await fetch("https://example.com")',
    'export const encode = (label: string) => label.trim()',
    // A domain object called a check is the domain's word; only a function named check is vague.
    'declare const checks: ReadonlyArray<{ readonly status: string }>; export const failing = checks.filter((check) => check.status === "fail")',
    // A name destructured from an object is the object's.
    'declare const row: { readonly str: string; readonly res: number }; export const { str, res } = row',
    'export const pick = ({ val }: { readonly val: number }) => val',
    // An import is named by its module.
    'import { fn } from "./other"; export const run = () => fn',
    // Longer words that start like a vague one.
    'export const strength = 1; export const numbers = [1]; export const results = [2]',
    // Properties are named by their object's type.
    'export const options = { fn: () => 1, res: 2 }',
    // One letter in a tiny scope: used within three lines of its declaration.
    `export const read = (load: () => number) => {
  try { return load() } catch (e) {
    return String(e)
  }
}`,
    `export const pair = ([_, second]: readonly [number, number]) => {
  const doubled = second * 2


  return [doubled, _]
}`,
    `export function identity<T>(value: T): T {
  const kept: T = value


  return kept
}`,
    `export const sum = (values: readonly number[]) => {
  let total = 0
  for (let i = 0; i < values.length; i += 1) {
    total += values[i] ?? 0


    total += values[i] ?? 0
  }
  return total
}`,
    `export const rows = (labels: readonly string[]) => labels.map((label, i) => ({
  label,
  first: i === 0,


  position: i,
}))`,
    `export const byIndex = (labels: readonly string[]) => labels.reduce((total, label, k) => {
  const weight = label.length


  return total + weight * k
}, 0)`,
    `export const distance = (x: number, y: number) => {
  const squared = x * x


  return Math.sqrt(squared + y * y)
}`,
    `declare const point: { readonly x: number; readonly y: number }
export const spot = () => {
  const { x, y } = point
  const scale = 2


  return (x + y) * scale
}`,
    `export const cell = (column: number, row: number) => {
  const x = column * 8
  const y = row * 8
  const z = 0


  return [x, y, z]
}`,
    `declare const app: { get: (path: string, handler: (c: { json: (value: unknown) => unknown }) => unknown) => void }
app.get('/health', (c) => {
  const status = 'ok'


  return c.json({ status })
})`,
    `declare const createMiddleware: (handler: (c: unknown, next: () => Promise<void>) => Promise<void>) => unknown
export const requireUser = createMiddleware(async (c, next) => {
  const context = c

  await next()
  return void c
})`,
    `import type { Context } from 'hono'
export const origin = (c: Context): string => {
  const url = new URL(c.req.url)


  return url.origin + c.req.path
}`,
    `import type { Context } from 'hono'
type AppContext = Context<{ Bindings: { readonly origin: string } }>
export const origin = (c: AppContext): string => {
  const fallback = 'https://example.com'


  return c.env.origin || fallback
}`,
    // A name the code does not choose: destructured from a library's object, or imported.
    `declare const useLingui: () => { readonly t: (text: string) => string }
export const useTitle = () => {
  const { t } = useLingui()
  const title = 'Title'


  return t(title)
}`,
    `import { t } from '@lingui/core/macro'
export const title = () => {
  const text = 'Title'


  return t(text)
}`,
  ],
  invalid: [
    {
      code: 'export const res = await fetch("https://example.com")',
      errors: [{ messageId: 'vague', data: { name: 'res' } }],
    },
    {
      code: 'export const length = (str: string) => str.length',
      errors: [{ messageId: 'vague', data: { name: 'str' } }],
    },
    {
      code: 'export const later = (cb: () => void) => setTimeout(cb, 1)',
      errors: [{ messageId: 'vague', data: { name: 'cb' } }],
    },
    {
      code: 'export function check() { return true }',
      errors: [{ messageId: 'vague', data: { name: 'check' } }],
    },
    {
      code: 'export const check = async () => true',
      errors: [{ messageId: 'vague', data: { name: 'check' } }],
    },
    {
      code: 'declare const load: () => number; export const data2 = load()',
      errors: [{ messageId: 'vague', data: { name: 'data2' } }],
    },
    {
      // Renamed while destructured: the name is the code's own.
      code: 'declare const row: { readonly text: string }; export const { text: tmp } = row',
      errors: [{ messageId: 'vague', data: { name: 'tmp' } }],
    },
    {
      code: 'declare const load: () => number; export const read = () => { try { return load() } catch (obj) { return obj } }',
      errors: [{ messageId: 'vague', data: { name: 'obj' } }],
    },
    {
      code: 'export const pairs = [1, 2].map((val, index) => [val, index])',
      errors: [{ messageId: 'vague', data: { name: 'val' } }],
    },
    {
      code: `export const read = (load: () => number) => {
  try { return load() } catch (e) {
    const message = 'failed'


    return message + String(e)
  }
}`,
      errors: [{ messageId: 'oneLetter', data: { name: 'e', span: '4' } }],
    },
    {
      // A one-letter name that is neither an index nor a counter.
      code: `export const doubled = (labels: readonly string[]) => labels.map((i) => {
  const length = i.length


  return length * 2 + i.length
})`,
      errors: [{ messageId: 'oneLetter', data: { name: 'i', span: '4' } }],
    },
    {
      code: `export const total = (values: readonly number[]) => {
  let sum = 0
  for (const i of values) {
    sum += i


    sum += i
  }
  return sum
}`,
      errors: [{ messageId: 'oneLetter', data: { name: 'i', span: '4' } }],
    },
    {
      // An entry's key is no index.
      code: `export const keys = (record: Record<string, string>) => Object.entries(record).map(([k, value]) => {
  const label = value.trim()


  return k + label
})`,
      errors: [{ messageId: 'oneLetter', data: { name: 'k', span: '4' } }],
    },
    {
      // A coordinate without its partner.
      code: `export const fromLeft = (x: number) => {
  const offset = 8


  return x + offset
}`,
      errors: [{ messageId: 'oneLetter', data: { name: 'x', span: '4' } }],
    },
    {
      code: `export const describe = (c: { readonly name: string }) => {
  const name = c.name


  return name + c.name
}`,
      errors: [{ messageId: 'oneLetter', data: { name: 'c', span: '4' } }],
    },
    {
      // A Context that is not Hono's.
      code: `import type { Context } from 'react'
export const read = (c: Context<string>) => {
  const value = String(c)


  return value + String(c)
}`,
      errors: [{ messageId: 'oneLetter', data: { name: 'c', span: '4' } }],
    },
    {
      // An event is written out too: the tiny scope is the allowance.
      code: `import type { KeyboardEvent } from 'react'
export const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
  const key = e.key


  return key === 'Enter' && e.shiftKey
}`,
      errors: [{ messageId: 'oneLetter', data: { name: 'e', span: '4' } }],
    },
    {
      code: `export const Button = () => (
  <button type="button" onClick={(e) => {
    const target = e.currentTarget


    return target === e.target
  }} />
)`,
      filename: 'react.tsx',
      errors: [{ messageId: 'oneLetter', data: { name: 'e', span: '4' } }],
    },
    {
      // A comparator's pair is written out too: what the two things are.
      code: `export const byName = (names: readonly string[]) => [...names].sort((a, b) => {
  const first = a.toLowerCase()


  return first.localeCompare(b.toLowerCase()) || a.length - b.length
})`,
      errors: [
        { messageId: 'oneLetter', data: { name: 'a', span: '4' } },
        { messageId: 'oneLetter', data: { name: 'b', span: '4' } },
      ],
    },
    {
      // A Hono context through two aliases is not followed.
      code: `import type { Context } from 'hono'
type AppContext = Context<{ Bindings: { readonly origin: string } }>
type RouteContext = AppContext
export const origin = (c: RouteContext): string => {
  const fallback = 'https://example.com'


  return c.env.origin || fallback
}`,
      errors: [{ messageId: 'oneLetter', data: { name: 'c', span: '4' } }],
    },
    {
      // An error is no event.
      code: `export const describeError = (e: unknown) => {
  const text = String(e)


  return text + String(e)
}`,
      errors: [{ messageId: 'oneLetter', data: { name: 'e', span: '4' } }],
    },
    {
      // Two compared values beside a third parameter.
      code: `export const blend = (a: number, b: number, weight: number) => {
  const share = 1 - weight


  return a * share + b * weight
}`,
      errors: [
        { messageId: 'oneLetter', data: { name: 'a', span: '4' } },
        { messageId: 'oneLetter', data: { name: 'b', span: '4' } },
      ],
    },
    {
      // Renamed while destructured: the name is the code's own.
      code: `declare const useLingui: () => { readonly t: (text: string) => string }
export const useTitle = () => {
  const { t: translate } = useLingui()
  const t = translate
  const title = 'Title'


  return t(title)
}`,
      errors: [{ messageId: 'oneLetter', data: { name: 't', span: '4' } }],
    },
  ],
})

const abbreviation = (name: string, word: string) => ({
  messageId: 'abbreviation' as const,
  data: { name, word },
})

const libraryTester = new RuleTester({
  languageOptions: {
    parserOptions: {
      projectService: true,
      tsconfigRootDir: join(
        import.meta.dirname,
        '..',
        'rule-fixtures',
        'no-vague-names',
      ),
    },
  },
})

libraryTester.run('no-vague-names: abbreviations', noVagueNames, {
  valid: [
    // Idioms and the words written out.
    'export const total = (values: readonly number[]) => values.reduce((acc, value) => acc + value, 0)',
    'export const focus = (el: HTMLElement) => el.focus()',
    'export const run = (ctx: { readonly id: string }) => ctx.id',
    'export const at = (labels: readonly string[], index: number) => labels[index]',
    'export const show = (message: string) => message.trim()',
    // `desc` is a descending sort order.
    "export const direction = (desc: boolean) => (desc ? 'desc' : 'asc')",
    // Longer words that start like an abbreviation.
    'export const request = 1; export const description = 2; export const options = 3; export const lengths = [4]',
    // An import is named by its module.
    `import { desc } from 'drizzle-orm'
export const newestFirst = desc('createdAt')`,
    // A property of a value the code does not shape.
    `import type { Context } from 'hono'
export const path = (context: Context) => context.req.url`,
    // Destructured under the name its source gives it.
    `import type { Context } from 'hono'
export const path = ({ req }: Context) => req.url`,
    `import type { Context } from 'hono'
export const path = (context: Context) => {
  const { req } = context
  return req.url
}`,
    `declare const event: { readonly msg: string; readonly idx: number }
export const { msg, idx } = event`,
    // A variable named for the property it reads.
    `import type { Context } from 'hono'
export const handle = (c: Context) => {
  const req = c.req
  return req.url
}`,
    `import type { Context } from 'hono'
export const handle = (c?: Context) => {
  const req = c?.req
  return req?.url
}`,
    `import { onLine } from 'logger'
export const watch = (): void =>
  onLine((line: { readonly msg: string }) => {
    const msg = line.msg
    if (msg.startsWith('fatal')) console.error(msg)
  })`,
    // The old list keeps the same spare: the name is the property's.
    'declare const c: { readonly res: Response }; export const res = c.res',
    // A handler keeps the names its type gives: Node's and a router's (req, res).
    `import { get } from 'router'
get('/', (req, response) => response.send(req.url))`,
    // A callee without types: what it names its parameters is unknown.
    `import { register } from 'ts-source-lib'
register((req, opts) => {
  if (opts.verbose) console.log(req.url)
})`,
    // The code's own declaration of an outside module repeats its names.
    `declare module 'legacy-signer' {
  export function sign(msg: string, opts?: { readonly hex: boolean }): string
  export const cfg: { readonly hex: boolean }
}`,
    // A parameter named as a library's declared signature names it.
    `import { createServer } from 'node:http'
export const server = createServer((req, response) => response.end(req.url ?? ''))`,
    `import type { RequestListener } from 'node:http'
export const listener: RequestListener = (req, response) => response.end(req.url ?? '')`,
    `import type { Handler } from 'worker'
export default {
  fetch: async (req, opts) => new Response(opts.cache ? req.url : ''),
} satisfies Handler`,
    `import type { Handler } from 'worker'
export default {
  async fetch(req, opts) {
    return new Response(opts.cache ? req.url : '')
  },
} satisfies Handler`,
    `import type { Handler } from 'worker'
export class Worker implements Handler {
  async fetch(req: Request, opts: { readonly cache: boolean }) {
    return new Response(opts.cache ? req.url : '')
  }
}`,
    `import { Entrypoint } from 'worker'
export class Worker extends Entrypoint {
  override async fetch(req: Request) {
    return new Response(req.url)
  }
}`,
  ],
  invalid: [
    {
      code: 'export const idx = 0',
      errors: [abbreviation('idx', 'index')],
    },
    {
      code: 'export const read = (opts: { readonly id: string }) => opts.id',
      errors: [abbreviation('opts', 'options')],
    },
    {
      code: 'export function send(msg: string, cfg: { readonly retries: number }) { return msg.repeat(cfg.retries) }',
      errors: [abbreviation('msg', 'message'), abbreviation('cfg', 'config')],
    },
    {
      code: `declare const load: () => { readonly button: HTMLButtonElement }
export const { button: btn } = load()`,
      errors: [abbreviation('btn', 'button')],
    },
    {
      code: 'export const read = () => { try { return 1 } catch (evt) { return evt } }',
      errors: [abbreviation('evt', 'event')],
    },
    {
      code: 'export const size = (elem: HTMLElement, resp: Response, len = 0) => elem.clientWidth + resp.status + len',
      errors: [
        abbreviation('elem', 'element'),
        abbreviation('resp', 'response'),
        abbreviation('len', 'length'),
      ],
    },
    {
      // The array's own signature names the second parameter `index`.
      code: 'export const positions = (labels: readonly string[]) => labels.map((label, idx) => label + idx)',
      errors: [abbreviation('idx', 'index')],
    },
    {
      // The library names the second parameter `res`.
      code: `import { createServer } from 'node:http'
export const server = createServer((request, opts) => opts.end(request.url ?? ''))`,
      errors: [abbreviation('opts', 'options')],
    },
    {
      // Typed by the library, which names the second parameter `res`.
      code: `import type { RequestListener } from 'node:http'
export const listener: RequestListener = (request, opts) => opts.end(request.url ?? '')`,
      errors: [abbreviation('opts', 'options')],
    },
    {
      // The code's own type alias chose the name: reported there, taken over where it is used.
      code: `type Read = (req: { readonly url: string }) => string
export const read: Read = (req) => req.url`,
      errors: [abbreviation('req', 'request')],
    },
    {
      // Read from a property of another name: the code chose this one.
      code: 'declare const line: { readonly message: string }; export const msg = line.message',
      errors: [abbreviation('msg', 'message')],
    },
    {
      // A callback whose callee names no such parameter: the code chose the name.
      code: `import { useCallback } from 'ui-hooks'
export const onClick = useCallback((evt: MouseEvent) => evt.preventDefault(), [])`,
      errors: [abbreviation('evt', 'event')],
    },
    {
      code: `import { match } from 'ts-pattern'
declare const state: { readonly kind: 'idle' } | { readonly kind: 'done' }
export const label = match(state)
  .with({ kind: 'idle' }, (opts) => opts.kind)
  .otherwise(() => 'done')`,
      errors: [abbreviation('opts', 'options')],
    },
    {
      code: `import { PRESETS } from 'presets'
export const labels = PRESETS.map((years, idx) => years + idx)`,
      errors: [abbreviation('idx', 'index')],
    },
    {
      code: `import { client } from 'api-worker'
client((msg: string) => msg.trim())`,
      errors: [abbreviation('msg', 'message')],
    },
    {
      code: `export const api = {
  run(opts: { readonly id: string }) {
    return opts.id
  },
}`,
      errors: [abbreviation('opts', 'options')],
    },
    {
      code: `import type { Handler } from 'worker'
export class Worker implements Handler {
  async fetch(req: Request, cfg: { readonly cache: boolean }) {
    return new Response(cfg.cache ? req.url : '')
  }
}`,
      errors: [abbreviation('cfg', 'config')],
    },
    {
      code: `export class Store {
  read(req: { readonly url: string }) {
    return req.url
  }
}`,
      errors: [abbreviation('req', 'request')],
    },
  ],
})

const untypedTester = new RuleTester({
  languageOptions: { parserOptions: { projectService: false } },
})

untypedTester.run('no-vague-names: abbreviations without types', noVagueNames, {
  valid: [
    // Without types, a parameter of a function a library's type may shape is left alone.
    'export const positions = (labels: readonly string[]) => labels.map((label, idx) => label + idx)',
    `export class Worker extends Entrypoint {
  async fetch(req: Request) {
    return new Response(req.url)
  }
}`,
    `export const handle = (c: { readonly req: { readonly url: string } }): string => {
  const req = c.req
  return req.url
}`,
  ],
  invalid: [
    {
      code: 'export const read = (opts: { readonly id: string }) => opts.id',
      errors: [abbreviation('opts', 'options')],
    },
    {
      code: 'export function at(idx: number) { return idx }',
      errors: [abbreviation('idx', 'index')],
    },
    {
      code: 'export const msg = "sent"',
      errors: [abbreviation('msg', 'message')],
    },
  ],
})
