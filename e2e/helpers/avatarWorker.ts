/**
 * Client for the locally-run ENS avatar upload worker
 * (github.com/ensdomains/ens-avatar-worker), started by the `avatar-worker`
 * container in `e2e/infra/docker-compose.yml` against the Sepolia fork.
 *
 * Routes and the signed payload are taken from that repo at the pinned commit
 * (see `infra/Dockerfile.avatar-worker`):
 *
 * - `PUT /:network/:name` (avatar) and `PUT /:network/:name/h` (header) take
 *   `{ expiry, dataURL, sig, unverifiedAddress }`, where `sig` is an EIP-712
 *   `Upload { upload, expiry, name, hash }` signature and `hash` is the
 *   sha256 of the image bytes. Signed here exactly as the Manager signs it
 *   (`apps/manager/src/features/profile/service/profileImageUpload.ts`):
 *   hex digest without its `0x` prefix, expiry in milliseconds.
 * - `GET` on the same paths serves the stored image.
 */

import type { APIRequestContext, APIResponse } from '@playwright/test'
import { type LocalAccount, sha256 } from 'viem'

export const AVATAR_WORKER_URL =
  process.env.AVATAR_WORKER_URL ?? 'http://127.0.0.1:8788'

export type ImageKind = 'avatar' | 'header'

export const imageUrl = (name: string, kind: ImageKind) =>
  `${AVATAR_WORKER_URL}/sepolia/${encodeURIComponent(name)}${kind === 'header' ? '/h' : ''}`

/**
 * A JPEG the worker accepts, unique per `tag`: SOI, a comment segment holding
 * the tag, EOI. The worker checks the data URL's MIME type and size, not the
 * pixels, and unique bytes make a later GET prove *this* upload landed.
 */
export function makeJpeg(tag: string): Buffer {
  const comment = Buffer.from(`e2e:${tag}:${Date.now()}`)
  const length = Buffer.alloc(2)
  length.writeUInt16BE(comment.length + 2)
  return Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xfe]),
    length,
    comment,
    Buffer.from([0xff, 0xd9]),
  ])
}

/** Sign and PUT an image upload as `account`, the way the Manager does. */
export async function uploadImage(
  request: APIRequestContext,
  {
    account,
    name,
    kind,
    bytes,
    expiresInMs = 10 * 60_000,
  }: {
    account: LocalAccount
    name: string
    kind: ImageKind
    bytes: Buffer
    /** Signature lifetime from now; negative signs an already-expired upload. */
    expiresInMs?: number
  },
): Promise<APIResponse> {
  const expiry = String(Date.now() + expiresInMs)
  const hash = sha256(bytes).slice(2)
  const sig = await account.signTypedData({
    domain: { name: 'Ethereum Name Service', version: '1' },
    types: {
      Upload: [
        { name: 'upload', type: 'string' },
        { name: 'expiry', type: 'string' },
        { name: 'name', type: 'string' },
        { name: 'hash', type: 'string' },
      ],
    },
    primaryType: 'Upload',
    message: { upload: kind, expiry, name, hash },
  })
  return request.put(imageUrl(name, kind), {
    data: {
      expiry,
      dataURL: `data:image/jpeg;base64,${bytes.toString('base64')}`,
      sig,
      unverifiedAddress: account.address,
    },
  })
}
