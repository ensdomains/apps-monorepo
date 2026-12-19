// `v` here is another module's namespace, not Valibot's: its safeParse is no check.
import * as v from './not-valibot'

declare const app: { post: (path: string, ...handlers: unknown[]) => void }
declare const verificationKey: CryptoKey
declare const signature: Uint8Array
declare const BodySchema: unknown

app.post('/other-namespace', async (c: any) => {
  const rawBody = await c.req.text() // expect: no-raw-request-reads
  await crypto.subtle.verify('Ed25519', verificationKey, signature, new TextEncoder().encode(rawBody))
  return c.json(v.safeParse(BodySchema, rawBody))
})
