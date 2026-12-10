import { ogAvatarMediaType } from '@ens-apps/og/avatar'
import { getRecords } from '@ensdomains/ensjs/public'
import { concatBytes } from 'viem/utils'
import { buildNameAvatarUrl } from '@/features/profile/service/profileAvatar'
import { publicClient } from '@/lib/wagmi'
import {
  type AvatarImages,
  isRasterAvatar,
  reencodeAvatar,
} from './avatarImage'
import type { NameOgCard } from './card'

/**
 * Cap on the avatar bytes embedded in a card.
 *
 * The avatar is the one input to the render whose size someone else picks, and
 * satori decodes it into a WASM heap that never shrinks — a card without an
 * avatar beats an isolate that runs out of memory rendering one.
 */
const AVATAR_MAX_BYTES = 2 * 1024 * 1024

/** Base64-encode bytes without allocating a string per byte. */
function bytesToBase64(bytes: Uint8Array): string {
  // 32K arguments per call — comfortably under the call-stack argument limit.
  const chunkSize = 0x8000
  let binary = ''

  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode.apply(
      null,
      bytes.subarray(index, index + chunkSize) as unknown as number[],
    )
  }

  return btoa(binary)
}

/**
 * Read a response body into a buffer, abandoning it once the cap is exceeded.
 *
 * `arrayBuffer()` would allocate the whole body before any size check could
 * reject it, and `content-length` is a claim rather than a promise — so the body
 * is read a chunk at a time and the stream cancelled the moment it runs over,
 * which disconnects an oversized upstream instead of draining it into memory.
 *
 * The reader is explicit rather than `for await (… of body)` so the cancel isn't
 * contingent on the runtime's `preventCancel` default for async iteration.
 */
async function readCapped(response: Response): Promise<Uint8Array | null> {
  if (!response.body) return null

  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break

      total += value.byteLength
      if (total > AVATAR_MAX_BYTES) return null

      chunks.push(value)
    }
  } finally {
    // A no-op once the stream has ended; cancels it on the over-cap and throw
    // paths, so every exit leaves the connection released.
    await reader.cancel()
  }

  return concatBytes(chunks)
}

/**
 * Fetch a name's avatar as a `data:` URI.
 *
 * A raster avatar is re-encoded through the Images binding before it is
 * embedded; without a binding, or if it fails, the card gets no avatar.
 *
 * Dereferencing the raw `avatar` record would mean following `ipfs://` and
 * `eip155:` URIs out to whatever host they name; the metadata service already
 * does that resolution for the app's own avatars, so the card asks it instead
 * and never fetches an attacker-chosen origin itself.
 */
async function fetchAvatarDataUri(
  name: string,
  images: AvatarImages | undefined,
): Promise<string | null> {
  try {
    const response = await fetch(buildNameAvatarUrl(name))
    if (!response.ok) return null

    const contentType = ogAvatarMediaType(response.headers.get('content-type'))
    if (!contentType) return null

    // Cheap fast path: an honest oversized response is rejected without opening
    // the stream. A missing or lying header just falls through to readCapped.
    const declaredLength = Number(response.headers.get('content-length'))
    if (declaredLength > AVATAR_MAX_BYTES) return null

    const bytes = await readCapped(response)
    if (!bytes) return null

    if (!isRasterAvatar(contentType)) {
      return `data:${contentType};base64,${bytesToBase64(bytes)}`
    }

    const bitmap = await reencodeAvatar(images, bytes)
    if (!bitmap) return null

    return `data:${bitmap.contentType};base64,${bytesToBase64(bitmap.bytes)}`
  } catch {
    return null
  }
}

/**
 * Read what a name's card is drawn from: its theme and its avatar.
 *
 * A name whose records can't be read still gets a card — the default theme, no
 * avatar — so a resolution failure degrades the card rather than failing it.
 */
export async function fetchNameOgCard(
  name: string,
  images: AvatarImages | undefined,
): Promise<NameOgCard> {
  const records = await getRecords(publicClient, {
    name,
    texts: ['avatar', 'theme'],
  }).catch(() => null)

  const textRecord = (key: string): string | undefined =>
    records?.texts.find((text) => text.key === key)?.value.trim() || undefined

  return {
    avatar: textRecord('avatar')
      ? await fetchAvatarDataUri(name, images)
      : null,
    name,
    themeColor: textRecord('theme') ?? null,
  }
}
