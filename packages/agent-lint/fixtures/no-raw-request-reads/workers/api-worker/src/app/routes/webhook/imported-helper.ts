// Known limit: the verifying helper comes from another file, which the rule does
// not read, so the read is reported although the route verifies.
import * as v from 'valibot'
import { verifySignature } from './verify-signature'

declare const app: { post: (path: string, ...handlers: unknown[]) => void }
declare const BodySchema: v.GenericSchema

app.post('/imported-helper', async (c: any) => {
  const rawBody = await c.req.text() // expect: no-raw-request-reads
  await verifySignature(rawBody)
  return c.json(v.safeParse(BodySchema, rawBody))
})
