// Hono-style handlers (types are stand-ins; the plugin only looks at syntax)
declare const app: { post: (path: string, ...handlers: unknown[]) => void }
declare const forward: (request: Request) => Promise<Response>

app.post('/text', async (c: any) => {
  const body = await c.req.text() // expect: no-raw-request-reads
  return c.text(body)
})

app.post('/bytes', async (c: any) => {
  const bytes = await c.req.arrayBuffer() // expect: no-raw-request-reads
  const file = await c.req.blob() // expect: no-raw-request-reads
  return c.json({ size: bytes.byteLength + file.size })
})

app.post('/raw-body', async (c: any) => {
  const body = await c.req.raw.json() // expect: no-raw-request-reads
  const text = await c.req.raw.text() // expect: no-raw-request-reads
  return c.json({ body, text })
})

app.post('/cloned-body', async (c: any) => {
  const body = await c.req.raw.clone().json() // expect: no-raw-request-reads
  const text = await c.req.raw.clone().text() // expect: no-raw-request-reads
  return c.json({ body, text })
})

app.post('/forward', async (c: any) => forward(c.req.raw))

app.post('/forward-clone', async (c: any) => {
  const type = c.req.raw.clone().headers.get('content-type')
  return forward(c.req.raw.clone()).then((response) => c.json({ type, ok: response.ok }))
})
