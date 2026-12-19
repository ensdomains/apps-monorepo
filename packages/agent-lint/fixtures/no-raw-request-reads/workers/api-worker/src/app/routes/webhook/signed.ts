// A webhook whose sender signs each message: the file calls crypto.subtle.verify.
import * as v from 'valibot'

declare const app: { post: (path: string, ...handlers: unknown[]) => void }
declare const verificationKey: CryptoKey
declare const signature: Uint8Array
declare const BodySchema: v.GenericSchema
declare const verify: (payload: string) => Promise<boolean>
declare const ResultFn: <T>(body: T) => T
declare const helpers: { verify: (payload: string) => Promise<boolean> }

const verifySignature = async (payload: string) =>
  crypto.subtle.verify('Ed25519', verificationKey, signature, new TextEncoder().encode(payload))

const verifyWrapped = ResultFn(async function* (payload: string) {
  yield crypto.subtle.verify('Ed25519', verificationKey, signature, new TextEncoder().encode(payload))
})

const verifyWrappedTwice = ResultFn(
  ResultFn(async (payload: string) =>
    crypto.subtle.verify('Ed25519', verificationKey, signature, new TextEncoder().encode(payload)),
  ),
)

async function verifyDeclared(payload: string) {
  return crypto.subtle.verify('Ed25519', verificationKey, signature, new TextEncoder().encode(payload))
}

const signOnly = async (payload: string) =>
  crypto.subtle.sign('Ed25519', verificationKey, new TextEncoder().encode(payload))

app.post('/sendgrid', async (c: any) => {
  const rawBody = await c.req.text()
  if (!(await verifySignature(rawBody))) return c.json({ error: 'Invalid signature' }, 401)
  const events = v.safeParse(BodySchema, rawBody)
  return c.json({ ok: events.success })
})

app.post('/wrapped', async (c: any) => {
  const rawBody = await c.req.text()
  await verifyWrapped(rawBody)
  return c.json(v.safeParse(BodySchema, rawBody))
})

app.post('/declared', async (c: any) => {
  const rawBody = await c.req.text()
  await verifyDeclared(rawBody)
  return c.json(v.safeParse(BodySchema, rawBody))
})

app.post('/bytes', async (c: any) => {
  const bytes = await c.req.arrayBuffer()
  const valid = await crypto.subtle.verify('Ed25519', verificationKey, signature, bytes)
  const body = await v.safeParseAsync(BodySchema, bytes)
  return c.json({ ok: valid && body.success })
})

app.post('/clone', async (c: any) => {
  const rawBody = await c.req.raw.clone().text()
  await verifySignature(rawBody)
  return c.json(v.safeParse(BodySchema, rawBody, { abortEarly: true }))
})

app.post('/second-declarator', async (c: any) => {
  const limit = 1, rawBody = await c.req.text()
  await verifySignature(rawBody)
  return c.json({ limit, body: v.safeParse(BodySchema, rawBody) })
})

app.post('/two-reads', async (c: any) => {
  const rawBody = await c.req.text(), second = await c.req.text() // expect: no-raw-request-reads
  await verifySignature(rawBody)
  return c.json({ body: v.safeParse(BodySchema, rawBody), second: second.length })
})

app.post('/no-check', async (c: any) => {
  const rawBody = await c.req.text() // expect: no-raw-request-reads
  return c.json({ ok: await verifySignature(rawBody) })
})

app.post('/other-constant', async (c: any) => {
  const rawBody = await c.req.text() // expect: no-raw-request-reads
  const copy = rawBody.trim()
  await verifySignature(rawBody)
  return c.json(v.safeParse(BodySchema, copy))
})

app.post('/check-in-callback', async (c: any) => {
  const rawBody = await c.req.text() // expect: no-raw-request-reads
  await verifySignature(rawBody)
  return c.json([BodySchema].map((schema) => v.safeParse(schema, rawBody)))
})

app.post('/shadowed-in-callback', async (c: any) => {
  const rawBody = await c.req.text() // expect: no-raw-request-reads
  await verifySignature(rawBody)
  return c.json(['{}'].map((rawBody) => v.safeParse(BodySchema, rawBody)))
})

app.post('/json', async (c: any) => {
  const rawBody = await c.req.json() // expect: no-raw-request-reads
  await verifySignature(rawBody)
  return c.json(v.safeParse(BodySchema, rawBody))
})

app.post('/unbound', async (c: any) => {
  const valid = await verify(await c.req.text()) // expect: no-raw-request-reads
  return c.json({ valid })
})

app.post('/let', async (c: any) => {
  let rawBody = await c.req.text() // expect: no-raw-request-reads
  await verifySignature(rawBody)
  rawBody = rawBody.trim()
  return c.json(v.safeParse(BodySchema, rawBody))
})

app.post('/nested', async (c: any) => {
  const read = async () => {
    const rawBody = await c.req.text() // expect: no-raw-request-reads
    return verifySignature(rawBody)
  }
  const rawBody = 'checked elsewhere'
  await read()
  return c.json(v.safeParse(BodySchema, rawBody))
})

app.post('/unverified', async (c: any) => {
  const rawBody = await c.req.text() // expect: no-raw-request-reads
  return c.json(v.safeParse(BodySchema, rawBody))
})

app.post('/verify-other-value', async (c: any) => {
  const rawBody = await c.req.text() // expect: no-raw-request-reads
  await crypto.subtle.verify('Ed25519', verificationKey, signature, new Uint8Array())
  return c.json(v.safeParse(BodySchema, rawBody))
})

app.post('/sign-only', async (c: any) => {
  const rawBody = await c.req.text() // expect: no-raw-request-reads
  await signOnly(rawBody)
  return c.json(v.safeParse(BodySchema, rawBody))
})

// Known limit: the route verifies, but through a helper called as a method or
// wrapped twice, which the rule does not follow, so the read is reported.
app.post('/method-helper', async (c: any) => {
  const rawBody = await c.req.text() // expect: no-raw-request-reads
  await helpers.verify(rawBody)
  return c.json(v.safeParse(BodySchema, rawBody))
})

app.post('/wrapped-twice', async (c: any) => {
  const rawBody = await c.req.text() // expect: no-raw-request-reads
  await verifyWrappedTwice(rawBody)
  return c.json(v.safeParse(BodySchema, rawBody))
})

// Known limit: a same-named constant in another block counts, so this read passes
// although the text it reads is never checked.
app.post('/block-shadowing', async (c: any) => {
  {
    const rawBody = '{}'
    v.safeParse(BodySchema, rawBody)
  }
  const rawBody = await c.req.text()
  await verifySignature(rawBody)
  return c.json({ ok: true })
})
