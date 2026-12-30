declare const logger: {
  readonly error: (...args: ReadonlyArray<unknown>) => void
  readonly info: (...args: ReadonlyArray<unknown>) => void
}

// Developer log text: flagged, in a string, a template and a multi-line call.
console.log('Saved ✅') // expect: no-emoji
console.warn(`Retrying ⚠️ ${1}`) // expect: no-emoji
logger.info('Started 🚀') // expect: no-emoji
logger.error(
  'Failed',
  '❌ details', // expect: no-emoji
  { cause: 'plain' },
)

// Text a user reads: allowed.
export const message = '⚠️ Your name expires soon'
export const Banner = () => <p>Welcome 👋</p>
export const Face = () => <span title="😌">hello</span>

// Text glyphs are not emoji, and a log call without an emoji is fine.
console.log('Saved ✓')
logger.info('Done')
export const close = '✕'

// Developer log text in any logger form: flagged.
declare const service: { readonly logger: { readonly info: (message: string) => void } }
declare const log: {
  readonly info: (message: string) => void
  readonly push: (entry: string) => void
}
declare const worker: { readonly log: { readonly warn: (message: string) => void } }
service.logger.info('ok ✅') // expect: no-emoji
log.info('ok ✅') // expect: no-emoji
worker.log.warn(`Retrying 🚀 ${1}`) // expect: no-emoji

// Strings outside a log call may be text a user reads (the Portal has no translation
// catalogue and keeps interface text in plain strings): allowed.
export const errorLabel = 'Failed ❌'
export const banner = `Ready 🚀 ${errorLabel}`
export const emojiName = { name: '🦊.eth' }
export const EMPTY_STATE = { title: 'Nothing here yet 👀', description: 'Register a name to start' }
log.push('done ✅')

// Text a user reads: JSX expressions, Lingui macros and toasts.
declare const t: (strings: TemplateStringsArray, ...values: ReadonlyArray<unknown>) => string
declare const msg: (strings: TemplateStringsArray, ...values: ReadonlyArray<unknown>) => string
declare const plural: (count: number, forms: Readonly<Record<string, string>>) => string
declare const toast: ((text: string) => void) & { readonly success: (text: string) => void }
export const Inline = () => <p>{'Welcome 👋'}</p>
export const Hint = ({ open }: { readonly open: boolean }) => <p>{open ? 'Open 🎉' : 'Closed'}</p>
export const greeting = t`Hello 👋`
export const descriptor = msg`Saved 🎉`
export const count = plural(2, { one: '# name 🎉', other: '# names 🎉' })
toast('Copied 🎉')
toast.success('Renewed 🎉')
