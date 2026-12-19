declare const app: {
  readonly post: (...handlers: ReadonlyArray<unknown>) => typeof app
  readonly patch: (...handlers: ReadonlyArray<unknown>) => typeof app
}
declare const vValidator: (target: string, schema: unknown) => unknown
declare const requireAuth: ReadonlyArray<unknown>
declare const injectDb: unknown
declare const injectEthClient: unknown
declare const schema: unknown
declare const handler: unknown

app.post('/before-db', vValidator('json', schema), injectDb, handler) // expect: validator-after-middleware
app.post('/before-auth', vValidator('json', schema), ...requireAuth, injectDb, handler) // expect: validator-after-middleware
app
  .post('/after', ...requireAuth, injectDb, vValidator('json', schema), handler)
  .patch(
    '/split',
    vValidator('json', schema), // expect: validator-after-middleware
    injectEthClient,
    injectDb,
    handler,
  )
app.post('/no-middleware', vValidator('json', schema), handler)
app.post('/other-middleware', vValidator('json', schema), injectEthClient, handler)
