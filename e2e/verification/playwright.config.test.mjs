import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'

async function runChecks(t, server, app, ...args) {
  const cwd = mkdtempSync(join(tmpdir(), 'verify-checks-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [
      join(import.meta.dirname, '../node_modules/@playwright/test/cli.js'),
      'test',
      '--config',
      join(import.meta.dirname, 'playwright.config.ts'),
      ...args,
    ],
    {
      cwd,
      env: {
        ...process.env,
        VERIFY_APP: app,
        VERIFY_SESSION: 'checks',
        VERIFY_PORT: String(server.address().port),
        VERIFY_CHECK_ID: randomUUID(),
      },
    },
  )
  return stdout
}

test('registration and renewal check the rendered page while an image is pending', async (t) => {
  let imageRequests = 0
  const server = createServer((request, response) => {
    if (request.url === '/pending.png') {
      imageRequests++
      // Leave the image streaming until the browser closes this page.
      response.setHeader('content-type', 'image/png')
      response.flushHeaders()
      return
    }
    response.setHeader('content-type', 'text/html')
    response.end(
      `<img src="/pending.png">${
        request.url === '/register/foo.com'
          ? '<p>foo.com uses an unsupported TLD</p><a href="/">Supported TLD documentation</a>'
          : `<h1>This name can't be renewed here</h1><p>Only .eth names are supported</p><a href="/foo.com">Back to profile</a>`
      }`,
    )
  })
  const stdout = await runChecks(
    t,
    server,
    'manager',
    '--project=desktop',
    '--grep',
    'foo.com cannot be registered|explains renewal refusal',
  )
  assert.match(stdout, /2 passed/)
  assert.equal(imageRequests, 2)
})

test('desktop and mobile can reach the same read-only check concurrently', async (t) => {
  const pending = new Map()
  const server = createServer((request, response) => {
    if (request.url === '/') {
      response.setHeader('content-type', 'text/html')
      return response.end(`
        <meta name="viewport" content="width=device-width">
        <input disabled role="combobox" aria-label="Search for a name, wallet, or contract">
        <script>fetch('/ready/' + innerWidth).then(() => document.querySelector('input').disabled = false)</script>`)
    }
    if (!request.url.startsWith('/ready/')) return response.end()
    // Both workers must reach the page at different widths before either can finish.
    pending.set(request.url, response)
    if (pending.size !== 2) return
    for (const page of pending.values()) page.end()
    pending.clear()
  })
  const stdout = await runChecks(
    t,
    server,
    'explorer',
    '/search\\.spec\\.ts$',
    '--repeat-each=2',
    '--reporter=list',
    '--max-failures=1',
  )
  assert.match(stdout, /\[desktop\]/)
  assert.match(stdout, /\[mobile\]/)
})
