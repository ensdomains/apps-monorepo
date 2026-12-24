// Valibot's checks imported by name, one of them under another local name.
import { safeParse, safeParseAsync as check } from 'valibot'

declare const app: { post: (path: string, ...handlers: unknown[]) => void }
declare const verificationKey: CryptoKey
declare const signature: Uint8Array
declare const BodySchema: Parameters<typeof safeParse>[0]

app.post('/named', async (c: any) => {
  const rawBody = await c.req.text()
  await crypto.subtle.verify('Ed25519', verificationKey, signature, new TextEncoder().encode(rawBody))
  return c.json(safeParse(BodySchema, rawBody))
})

app.post('/renamed', async (c: any) => {
  const file = await c.req.blob()
  await crypto.subtle.verify('Ed25519', verificationKey, signature, await file.arrayBuffer())
  return c.json(await check(BodySchema, file))
})

app.post('/not-valibot', async (c: any) => {
  const rawBody = await c.req.text() // expect: no-raw-request-reads
  await crypto.subtle.verify('Ed25519', verificationKey, signature, new TextEncoder().encode(rawBody))
  return c.json(JSON.parse(rawBody))
})
