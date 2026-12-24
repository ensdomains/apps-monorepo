// No crypto.subtle.verify in this file: a raw read is reported even when checked.
import * as v from 'valibot'

declare const app: { post: (path: string, ...handlers: unknown[]) => void }
declare const verifySignature: (payload: string) => Promise<boolean>
declare const BodySchema: v.GenericSchema

app.post('/unsigned', async (c: any) => {
  const rawBody = await c.req.text() // expect: no-raw-request-reads
  await verifySignature(rawBody)
  return c.json(v.safeParse(BodySchema, rawBody))
})
