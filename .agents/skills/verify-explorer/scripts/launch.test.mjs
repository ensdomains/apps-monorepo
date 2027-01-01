import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it } from 'node:test'

const docker = `#!/bin/bash
case "$*" in
  "context inspect "*) echo unix:///fixture ;;
  "info --format "*) echo engine ;;
  "version --format "*)
    case "$SCENARIO" in
      old-cli) echo 29.4.9 ;;
      offline) exit 1 ;;
      malformed-cli) echo 29.bad.1 ;;
      shared) echo 29.6.0 ;;
      *) echo 29.5.0 ;;
    esac ;;
  "compose version --short")
    case "$SCENARIO" in
      invalid) echo 5.8.0 ;;
      incomplete) echo 5.8 ;;
      prerelease) echo 5.8.1-rc.1 ;;
      cached) echo v5.8.1-desktop.1 ;;
      shared) echo 5.9.0 ;;
      *) echo 5.8.1 ;;
    esac ;;
  "image inspect --format "*)
    [[ $SCENARIO != cold && $SCENARIO != builder ]] || exit 1
    [[ $SCENARIO != unpinned ]] || exit 0
    [[ $SCENARIO != broken-json ]] || { echo 'secretFixtureToken'; exit 0; }
    [[ $SCENARIO != malformed ]] || { echo '{"verify-explorer.bigname-commit":"wrong"}'; exit 0; }
    echo '{"verify-explorer.bigname-commit":"1f7eeebc7942637361aa781738bb8f2b5f5bbddd"}' ;;
  *) touch "$VERIFY_EXPLORER_HOME/unexpected"; exit 1 ;;
esac
`

const launch = (test, scenario, ...options) => {
  const home = mkdtempSync(join(tmpdir(), 'explorer-images-'))
  test.after(() => rmSync(home, { recursive: true }))
  const executable = (name, script) =>
    writeFileSync(join(home, name), script, { mode: 0o700 })
  executable(
    'docker',
    docker.replace('case "$*"', `SCENARIO=${scenario}\ncase "$*"`),
  )
  executable('git', '#!/bin/sh\necho "$VERIFY_EXPLORER_HOME"\n')
  executable('lsof', '#!/bin/sh\nexit 1\n')
  const result = spawnSync(
    process.execPath,
    ['../../../verify/cli.ts', 'explorer', 'start', '--fork', ...options],
    {
      cwd: import.meta.dirname,
      encoding: 'utf8',
      env: {
        PATH: `${home}:/usr/bin:/bin`,
        VERIFY_EXPLORER_HOME: home,
        VERIFY_EXPLORER_PORTS: '29100-29100',
        VERIFY_EXPLORER_STACK_TIMEOUT:
          scenario === 'timeout' ? 'invalid' : '1200',
        SCENARIO: scenario,
      },
    },
  )
  assert.equal(result.status, 2, result.stderr)
  assert.equal(existsSync(join(home, 'unexpected')), false)
  for (const name of ['locks', 'slots', 'runs']) {
    assert.equal(
      existsSync(join(home, name)),
      ['shared', 'cached'].includes(scenario),
      name,
    )
  }
  return result.stderr
}

it('does not inspect or pull shared images before claiming ports', (test) => {
  assert.match(launch(test, 'shared'), /no 3 free port/)
})

it('rejects invalid indexer timeouts before claiming ports', (test) => {
  assert.match(launch(test, 'timeout'), /VERIFY_EXPLORER_STACK_TIMEOUT/)
})

it('explains the cold build before claiming ports', (test) => {
  const message = launch(test, 'cold', '--no-app')
  assert.doesNotMatch(message, /docker pull bigname/)
  assert.match(message, /downloads .*Rust.*Ubuntu.*compiles bigname/)
  assert.match(message, /minutes/)
  assert.match(message, /only at the engine owner's explicit request/)
  assert.match(
    message,
    /docker compose -f e2e\/infra\/docker-compose.bigname.yml build/,
  )
})

it('permits a missing bigname build on explicit request without suggesting any pulls', (test) => {
  const message = launch(test, 'builder')
  assert.doesNotMatch(message, /docker pull|Only the engine owner/)
  assert.match(message, /only at the engine owner's explicit request/)
  assert.match(
    message,
    /docker compose -f e2e\/infra\/docker-compose.bigname.yml build/,
  )
})

for (const [scenario, reason] of [
  ['invalid', /Compose 5\.8\.1/],
  ['incomplete', /Compose 5\.8\.1/],
  ['prerelease', /Compose 5\.8\.1/],
  ['old-cli', /Docker CLI 29\.5\.0/],
  ['malformed-cli', /Docker CLI 29\.5\.0/],
  ['offline', /Docker is unavailable/],
  ['unpinned', /Unexpected bigname build labels/],
  ['malformed', /Unexpected bigname build labels/],
]) {
  it(`stops before claiming ports for ${scenario} stack prerequisites`, (test) => {
    const message = launch(test, scenario)
    assert.match(message, reason)
    assert.doesNotMatch(message, /docker pull|docker-compose.bigname.yml build/)
  })
}

it('redacts malformed image inspection output before reserving ports', (test) => {
  const message = launch(test, 'broken-json')
  assert.doesNotMatch(message, /secretFixtureToken/)
  assert.match(message, /Unexpected bigname build labels/)
})

it('proceeds to the one-port limit with all images cached', (test) => {
  const message = launch(test, 'cached', '--no-app')
  assert.match(message, /no 3 free port/)
  assert.doesNotMatch(message, /docker pull|docker-compose.bigname.yml build/)
})
