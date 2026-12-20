import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'

const inspect = (labels) =>
  spawnSync(
    'bash',
    [
      '-c',
      `set -euo pipefail
       source ./stack-lib.sh
       ve_die() { exit 2; }
       docker() { [[ -n $present ]] && printf '%s\\n' "$labels"; }
       present=\${1+x}
       labels=\${1-}
       ve_bigname_cached "$(ve_bigname_image)"`,
      'check-cache',
      ...(labels === undefined ? [] : [labels]),
    ],
    { cwd: import.meta.dirname },
  ).status

describe('Explorer bigname image cache', () => {
  const commit = '1f7eeebc7942637361aa781738bb8f2b5f5bbddd'
  const label = `verify-explorer.bigname-commit ${commit}`

  it('allows a build when the image is absent', () => {
    expect(inspect()).toBe(1)
  })

  it('accepts the tested source alongside base image labels', () => {
    expect(inspect(`org.opencontainers.image.version 24.04\n${label}`)).toBe(0)
  })

  it.each([
    ['missing source label', ''],
    ['different commit with the same tag prefix', `${label.slice(0, -1)}0`],
    ['extra build input', `${label}\nverify-explorer.bigname-extra abc`],
  ])('refuses an image with %s', (_, labels) => {
    expect(inspect(labels)).toBe(2)
  })
})
