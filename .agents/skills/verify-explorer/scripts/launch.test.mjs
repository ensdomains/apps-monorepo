import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it } from 'node:test'

const docker = `#!/bin/bash
case "$*" in
  "context show") echo fixture ;;
  "info --format "*) echo engine ;;
  "compose version --short") echo 2.24.4 ;;
  "compose "*"config --images "*)
    [[ " $* " == *" anvil "* && " $* " == *" bigname-api "* ]] || exit 1
    [[ $SCENARIO != invalid ]] || exit 1
    [[ $SCENARIO == unpinned ]] || echo "$BIGNAME_IMAGE"
    [[ $SCENARIO != malformed ]] || echo "invalid image"
    printf '%s\\n' alpine:3.20 postgres:16-alpine postgres:16-alpine node:22-alpine ;;
  "image inspect --format "*)
    [[ $SCENARIO != cold && $SCENARIO != builder ]] || exit 1
    source ./stack-lib.sh
    echo "verify-explorer.bigname-commit $VE_BIGNAME_COMMIT" ;;
  "image inspect node:22-alpine") exit 0 ;;
  "image inspect "*) [[ $SCENARIO == cached || $SCENARIO == builder ]] ;;
  *) touch "$VERIFY_EXPLORER_HOME/unexpected"; exit 1 ;;
esac
`

const launch = (test, scenario, ...options) => {
  const home = mkdtempSync(join(tmpdir(), 'explorer-images-'))
  test.after(() => rmSync(home, { recursive: true }))
  const executable = (name, script) =>
    writeFileSync(join(home, name), script, { mode: 0o700 })
  executable('docker', docker)
  executable('git', '#!/bin/sh\necho "$VERIFY_EXPLORER_HOME"\n')
  executable('lsof', '#!/bin/sh\nexit 1\n')
  executable('node', '#!/bin/sh\nexit 0\n')
  const result = spawnSync('bash', ['./launch.sh', 'stack', ...options], {
    cwd: import.meta.dirname,
    encoding: 'utf8',
    env: {
      PATH: `${home}:/usr/bin:/bin`,
      VERIFY_EXPLORER_HOME: home,
      VERIFY_EXPLORER_PORTS: '29100-29100',
      SCENARIO: scenario,
    },
  })
  assert.equal(result.status, 2, result.stderr)
  assert.equal(existsSync(join(home, 'unexpected')), false)
  for (const name of ['locks', 'slots', 'runs']) {
    assert.equal(existsSync(join(home, name)), scenario === 'cached', name)
  }
  return result.stderr
}

it('lists missing shared images once before claiming ports and leaves downloads to the owner', (test) => {
  const message = launch(test, 'shared')
  assert.match(message, /Only the engine owner.*pull/)
  assert.deepEqual(message.match(/docker pull .+/g), [
    'docker pull alpine:3.20',
    'docker pull postgres:16-alpine',
  ])
  assert.doesNotMatch(message, /build-bigname-image/)
})

it('includes the cold build cost alongside missing images without pulling bigname', (test) => {
  const message = launch(test, 'cold', '--no-app')
  assert.match(message, /docker pull alpine:3.20/)
  assert.match(message, /Only the engine owner.*pull/)
  assert.doesNotMatch(message, /docker pull bigname/)
  assert.match(message, /downloads .*Rust.*Ubuntu.*compiles bigname/)
  assert.match(message, /minutes/)
  assert.match(message, /only at the engine owner's explicit request/)
  assert.match(message, /build-bigname-image.sh/)
})

it('permits a missing bigname build on explicit request without suggesting any pulls', (test) => {
  const message = launch(test, 'builder')
  assert.doesNotMatch(message, /docker pull|Only the engine owner/)
  assert.match(message, /only at the engine owner's explicit request/)
  assert.match(message, /build-bigname-image.sh/)
})

for (const [scenario, reason] of [
  ['invalid', /Compose could not list/],
  ['unpinned', /pinned bigname image/],
  ['malformed', /invalid image name/],
]) {
  it(`stops before claiming ports for ${scenario} Compose output`, (test) => {
    const message = launch(test, scenario)
    assert.match(message, reason)
    assert.doesNotMatch(message, /docker pull|build-bigname-image/)
  })
}

it('proceeds to the one-port limit with all images cached', (test) => {
  const message = launch(test, 'cached', '--no-app')
  assert.match(message, /no 3 free port/)
  assert.doesNotMatch(message, /docker pull|build-bigname-image/)
})
