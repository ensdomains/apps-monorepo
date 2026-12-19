export const timeoutMs = 30_000 // expect: constants-upper-snake
export const MAX_RETRIES = 3
export const registry = '0x796fff2e907449be8d5921bcc215b1b76d89d080' // expect: constants-upper-snake
export const label = 'not a constant by this rule'
export const make = () => {
  const local = 3
  return local
}
export const minDelta = -1e3 // expect: constants-upper-snake
export const ratio = 2.5e-3 // expect: constants-upper-snake
export const MIN_DELTA = -1e3
export const backticked = `0x796fff2e907449be8d5921bcc215b1b76d89d080` // expect: constants-upper-snake
export const castRegistry = '0x00000000000C2E074eC69A0dFb2997BA6C7d2e1e' as `0x${string}` // expect: constants-upper-snake
export const storagePrefix = 'ens:pending-claim:v1' // expect: constants-upper-snake
export const contactRecordKey = 'primary-contact' as const // expect: constants-upper-snake
export const errorMessageId = `profile-error-message` // expect: constants-upper-snake
export const STORAGE_PREFIX = 'ens:pending-claim:v1'
export const cardClassName = 'flex gap-2'
export const defaultColor = '#0082BB'
export const loadingMessage = 'Loading your names.'
export const greetingKey = 'hello there'
export const make2 = () => {
  const localKey = 'scoped'
  return localKey
}
const WEI_PER_ETH = 10n ** 18n
const LIMITS = { max: 3 } as const
declare const lowerOperand: number
export const oneDayMs = 24 * 60 * 60 * 1000 // expect: constants-upper-snake
export const fee = BigInt(5) * WEI_PER_ETH // expect: constants-upper-snake
export const feeOnly = BigInt(5) // expect: constants-upper-snake
export const weiOnly = 2n * WEI_PER_ETH // expect: constants-upper-snake
export const roleMask = (1n << 64n) - 1n // expect: constants-upper-snake
export const flags = 1 << 5 | 1 << 8 // expect: constants-upper-snake
export const negativeSpan = -(2 * MAX_RETRIES) // expect: constants-upper-snake
export const castSpan = 60 * 60 as const // expect: constants-upper-snake
export const wrapped = ( // expect: constants-upper-snake
  5 * 60 * 1000
)
export const ONE_DAY_MS = 24 * 60 * 60 * 1000
export const withString = 60 * Number('2')
export const withTemplate = `${60 * 60}`
export const fromCall = Math.floor(10 / 3)
export const fromMember = LIMITS.max * 2
export const fromLowerName = lowerOperand * 2
export const onlyNames = MAX_RETRIES * MAX_RETRIES
export const compared = MAX_RETRIES > 2
export const fromBigIntOfLower = BigInt(lowerOperand) * 2n
export const local = () => {
  const twoMinutesMs = 2 * 60 * 1000
  return twoMinutesMs
}
declare const enabled: boolean
declare const items: ReadonlyArray<number>
declare const mode: string
export const Cache = class {
  static {
    const sizeBytes = 2 * 1024
    const capacity = 64
    console.log(sizeBytes, capacity)
  }
}
if (enabled) {
  const debugDelayMs = 2 * 1000
  const debugRetries = 3
  console.log(debugDelayMs, debugRetries)
}
for (const item of items) {
  const scaled = 2 * 1000
  const step = 5
  console.log(item, scaled, step)
}
switch (mode) {
  case 'slow':
    const slowPollMs = 10 * 1000
    const slowRetries = 2
    console.log(slowPollMs, slowRetries)
    break
  default:
    const defaultPollMs = 5 * 1000
    console.log(defaultPollMs)
}
