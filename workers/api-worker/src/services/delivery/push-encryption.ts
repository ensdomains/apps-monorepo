import { fromSync } from '@ens-apps/utils/neverthrow'
import { bytesToBigInt } from 'viem'

// secp256r1 field prime and coefficient b (SEC 2, section 2.4.2); a is -3
const P256_P =
  0xffffffff00000001000000000000000000000000ffffffffffffffffffffffffn
const P256_B =
  0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604bn

// @block65/webcrypto-web-push sends one 4096-byte record: 86 header bytes, 17 for delimiter and tag
export const MAX_PUSH_PLAINTEXT_BYTES = 3993

export const INVALID_PUSH_KEYS_REASON = 'Push subscription keys are invalid'

export const pushPlaintextBytes = (data: object): number =>
  new TextEncoder().encode(JSON.stringify(data)).byteLength

// Decodes base64 or base64url the same way @block65/webcrypto-web-push does.
const decodeKey = (value: string) =>
  fromSync(
    () => {
      const base64 = value.replaceAll('-', '+').replaceAll('_', '/')
      const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=')
      return Uint8Array.from(atob(padded), (char) => char.charCodeAt(0))
    },
    () => null,
  )

const isOnP256 = (x: bigint, y: bigint): boolean =>
  x < P256_P &&
  y < P256_P &&
  (y * y - x * x * x + 3n * x - P256_B) % P256_P === 0n

export const isPushPublicKey = (value: string): boolean =>
  decodeKey(value)
    .map(
      (bytes) =>
        bytes.length === 65 &&
        bytes[0] === 0x04 &&
        isOnP256(
          bytesToBigInt(bytes.subarray(1, 33)),
          bytesToBigInt(bytes.subarray(33)),
        ),
    )
    .unwrapOr(false)

export const isPushAuthSecret = (value: string): boolean =>
  decodeKey(value)
    .map((bytes) => bytes.length === 16)
    .unwrapOr(false)

/** True when `p256dh` is an uncompressed P-256 point and `auth` is 16 bytes. */
export const hasValidPushKeys = (keys: {
  readonly auth: string
  readonly p256dh: string
}): boolean => isPushAuthSecret(keys.auth) && isPushPublicKey(keys.p256dh)
