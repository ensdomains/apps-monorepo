import { join } from 'node:path'
import { RuleTester } from '@typescript-eslint/rule-tester'
import { afterAll, describe, it } from 'vitest'
import { noSilentFallback } from '../../rules/noSilentFallback.ts'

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

const declared = `
declare const read: () => number
declare const format: (value: number) => string
declare const toast: { error: (message: string) => void }
declare const logger: { warn: (message: string) => void }
declare const analytics: { fail: (step: string) => void }
declare const retryChunk: () => Promise<void>
declare const setUploadError: (message: string) => void
declare const setStatus: (status: string) => void
declare const err: (error: Error) => unknown
declare const finish: () => void
declare const logout: () => void
declare const logWarning: (message: string) => void
declare const context: { json: (body: unknown, status?: number) => unknown }
declare class ParseError extends Error {}
`

ruleTester.run('no-silent-fallback, widened', noSilentFallback, {
  valid: [
    // The error is read, or rethrown.
    `${declared} export const a = () => { try { return format(read()) } catch (error) { logger.warn(String(error)); return '' } }`,
    `${declared} export const b = () => { try { return format(read()) } catch { finish(); throw new ParseError() } }`,
    // A call that shows, logs, records or retries the failure.
    `${declared} export const c = () => { try { return format(read()) } catch { toast.error('Could not format'); return '-' } }`,
    `${declared} export const d = () => { try { return format(read()) } catch { setUploadError('Upload failed'); return '-' } }`,
    `${declared} export const e = () => { try { return format(read()) } catch { analytics.fail('format'); return '-' } }`,
    `${declared} export const f = async () => { try { await retryChunk() } catch { await retryChunk() } }`,
    `${declared} export const g = () => { try { return format(read()) } catch { console.error('format'); return '-' } }`,
    `${declared} export const p = () => { try { return format(read()) } catch { logWarning('format'); return '-' } }`,
    // An HTTP error status tells the client of the failure.
    `${declared} export const q = () => { try { return context.json(format(read())) } catch { return context.json({ message: 'Not found' }, 404) } }`,
    `${declared} export const r = () => { try { return new Response(format(read())) } catch { return new Response('Bad request', { status: 400 }) } }`,
    `${declared} declare const reply: { text: (body: string, status?: number) => unknown; status: (status: number) => void }; export const s = () => { try { return reply.text(format(read())) } catch { return reply.text('Unavailable', 503) } }`,
    `${declared} declare const reply: { status: (status: number) => void }; export const t = () => { try { finish() } catch { reply.status(500) } }`,
    // A function of the code's own whose declared parameter at that position is the status.
    `${declared} declare const respond: (reply: typeof context, body: unknown, status: number) => unknown; export const v = (raw: string) => { try { return respond(context, { name: decodeURIComponent(raw) }, 200) } catch { return respond(context, { message: 'Not found' }, 404) } }`,
    `${declared} declare function answer(body: unknown, statusCode: number): unknown; export const w = (raw: string) => { try { return answer(decodeURIComponent(raw), 200) } catch { return answer(null, 503) } }`,
    // A failure value: an error, a failure flag, or text that names the failure.
    `${declared} export const h = () => { try { return format(read()) } catch { return err(new ParseError()) } }`,
    `${declared} export const i = () => { try { return { success: true, text: format(read()) } } catch { return { success: false } } }`,
    `${declared} export const j = () => { try { return { type: 'name', text: format(read()) } } catch { return { type: 'invalid' } } }`,
    `${declared} export const k = () => { try { setStatus('ok') } catch { setStatus('error') } }`,
    // A rejection reason the function returns as its failure value.
    `${declared} export const u = (raw: string): 'malformed' | null => { try { decodeURIComponent(raw); return null } catch { return 'malformed' } }`,
    // A reason comment inside the catch.
    `${declared} export const l = () => { try { return format(read()) } catch { /* an unformattable value is shown raw */ return String(read()) } }`,
    // An empty catch is no-empty-catch's.
    `${declared} export const m = () => { try { finish() } catch {} }`,
    // A named default is a deliberate choice.
    `${declared} const FALLBACK_TEXT = '-'; export const n = () => { try { return format(read()) } catch { return FALLBACK_TEXT } }`,
    // A throw in a function the catch only defines does not count, but the catch above still reads its error.
    `${declared} export const o = () => { try { return format(read()) } catch (error) { return () => { throw error } } }`,
  ],
  invalid: [
    {
      // A substitute that is not an empty value.
      code: `${declared} export const a = () => { try { return format(read()) } catch { return '—' } }`,
      errors: [{ messageId: 'dropped' }],
    },
    {
      // More than one statement, none of them handling the failure.
      code: `${declared} export const b = () => { try { return format(read()) } catch { finish(); return 'later' } }`,
      errors: [{ messageId: 'dropped' }],
    },
    {
      // An unused error variable is not read.
      code: `${declared} export const c = (raw: string) => { try { return decodeURIComponent(raw) } catch (error) { return raw } }`,
      errors: [{ messageId: 'dropped' }],
    },
    {
      // A throw inside a nested function does not rethrow.
      code: `${declared} export const d = () => { try { return format(read()) } catch { return () => { throw new ParseError() } } }`,
      errors: [{ messageId: 'dropped' }],
    },
    {
      // A short comment is not a reason.
      code: `${declared} export const e = () => { try { return format(read()) } catch { /* nope */ finish() } }`,
      errors: [{ messageId: 'dropped' }],
    },
    {
      // The empty-value form keeps its own message.
      code: `${declared} export const f = () => { try { return format(read()) } catch { return '' } }`,
      errors: [{ messageId: 'silent' }],
    },
    {
      // Logging out is not logging.
      code: `${declared} export const g = () => { try { return format(read()) } catch { logout(); return 'later' } }`,
      errors: [{ messageId: 'dropped' }],
    },
    {
      // A success status hides the failure.
      code: `${declared} export const h = () => { try { return context.json(format(read())) } catch { return context.json({ items: [] }, 200) } }`,
      errors: [{ messageId: 'dropped' }],
    },
    {
      code: `${declared} export const i = () => { try { return new Response(format(read())) } catch { return new Response(null, { status: 204 }) } }`,
      errors: [{ messageId: 'dropped' }],
    },
    {
      // A number from 400 to 599 outside a response's status is not one.
      code: `${declared} declare const delay: (milliseconds: number) => Promise<void>; export const j = async (raw: string) => { try { return decodeURIComponent(raw) } catch { await delay(500); return raw } }`,
      errors: [{ messageId: 'dropped' }],
    },
    {
      code: `${declared} declare const cache: { set: (key: string, value: number) => void }; export const k = () => { try { return format(read()) } catch { cache.set('width', 404); return '-' } }`,
      errors: [{ messageId: 'dropped' }],
    },
    {
      // The status of a response-making call is its second argument.
      code: `${declared} export const l = () => { try { return context.json(format(read())) } catch { return context.json(404, 200) } }`,
      errors: [{ messageId: 'dropped' }],
    },
    {
      // The number goes to a parameter of the own function that is not its status.
      code: `${declared} declare const respond: (reply: typeof context, body: unknown, status: number) => unknown; export const m = () => { try { return respond(context, format(read()), 200) } catch { return respond(context, 404, 200) } }`,
      errors: [{ messageId: 'dropped' }],
    },
    {
      // A parameter named otherwise: a delay, a stored value.
      code: `${declared} declare const wait: (milliseconds: number) => void; export const n = () => { try { return format(read()) } catch { wait(500); return '-' } }`,
      errors: [{ messageId: 'dropped' }],
    },
  ],
})

ruleTester.run('no-silent-fallback, more empty values', noSilentFallback, {
  valid: [
    'declare const p: Promise<number>; export const a = async () => { await p.catch(() => -1) }',
  ],
  invalid: [
    {
      // A negative number.
      code: 'declare const indexOf: (name: string) => number; export const a = (name: string) => { try { return indexOf(name) } catch { return -1 } }',
      errors: [{ messageId: 'silent' }],
    },
    {
      code: 'declare const p: Promise<number>; export const b = async () => { const position = await p.catch(() => -1); return position }',
      errors: [{ messageId: 'silent' }],
    },
    {
      // A compound assignment of an empty value.
      code: 'declare const read: () => number; export const c = () => { let total = 0; try { total += read() } catch { total += 0 } return total }',
      errors: [{ messageId: 'silent' }],
    },
    {
      code: 'declare const load: () => string; export const d = () => { let cached: string | null = null; try { cached ??= load() } catch { cached ??= null } return cached }',
      errors: [{ messageId: 'silent' }],
    },
    {
      // A catch at module level.
      code: 'declare const load: () => string; let state: string | null = null; try { state = load() } catch { state = null } export { state }',
      errors: [{ messageId: 'silent' }],
    },
  ],
})

ruleTester.run(
  'no-silent-fallback: the reason stands inside the catch',
  noSilentFallback,
  {
    valid: [
      // Inside the block, before or after the statement.
      `${declared} export const a = () => { try { return format(read()) } catch {
      // an unformattable value is shown raw
      return String(read())
    } }`,
      `${declared} export const b = () => { try { return format(read()) } catch { finish() /* cleanup only, the frame is gone */ } }`,
      // Between catch and its block.
      `${declared} export const c = () => { try { return format(read()) } catch /* a probe: no value means no support */ { return '' } }`,
      // Inside a promise handler, or between \`.catch(\` and the handler.
      `${declared} declare const load: () => Promise<number>; export const d = async () => { const value = await load().catch(() => /* an unreadable value is unknown */ null); return value }`,
      `${declared} declare const load: () => Promise<number>; export const e = async () => { const value = await load().catch(
      // an unreadable value is shown as unknown
      () => null,
    ); return value }`,
    ],
    invalid: [
      {
        // Above the try.
        code: `${declared} export const a = () => {
        // an unformattable value is shown raw
        try { return format(read()) } catch { return String(read()) }
      }`,
        errors: [{ messageId: 'dropped' }],
      },
      {
        // In the doc of the function around it.
        code: `${declared}
      /** A value that cannot be formatted is shown raw. */
      export const b = () => { try { return format(read()) } catch { return String(read()) } }`,
        errors: [{ messageId: 'dropped' }],
      },
      {
        // At the end of the try block, which is not the catch.
        code: `${declared} export const c = () => { try { return format(read()) /* a value that cannot be formatted */ } catch { return '' } }`,
        errors: [{ messageId: 'silent' }],
      },
      {
        // Above a promise chain's .catch.
        code: `${declared} declare const load: () => Promise<number>; export const d = async () => {
        const value = await load()
          // an unreadable value is shown as unknown
          .catch(() => null)
        return value
      }`,
        errors: [{ messageId: 'silent' }],
      },
    ],
  },
)

// A file that no tsconfig covers is linted without types: the status counts by the call's name and position only.
const untypedRuleTester = new RuleTester()

untypedRuleTester.run('no-silent-fallback, without types', noSilentFallback, {
  valid: [
    `${declared} export const a = () => { try { return context.json(format(read())) } catch { return context.json({ message: 'Not found' }, 404) } }`,
  ],
  invalid: [
    {
      code: `${declared} declare const respond: (reply: typeof context, body: unknown, status: number) => unknown; export const b = () => { try { return respond(context, format(read()), 200) } catch { return respond(context, { message: 'Not found' }, 404) } }`,
      errors: [{ messageId: 'dropped' }],
    },
  ],
})
