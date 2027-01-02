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

test('desktop and mobile can reach the same read-only check concurrently', async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'verify-viewports-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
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
      '/search\\.spec\\.ts$',
      '--repeat-each=2',
      '--reporter=list',
      '--max-failures=1',
    ],
    {
      cwd,
      env: {
        ...process.env,
        VERIFY_APP: 'explorer',
        VERIFY_SESSION: 'viewports',
        VERIFY_PORT: String(server.address().port),
        VERIFY_CHECK_ID: randomUUID(),
      },
    },
  )
  assert.match(stdout, /\[desktop\]/)
  assert.match(stdout, /\[mobile\]/)
})
