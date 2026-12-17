import { readFileSync, rmSync } from 'node:fs'
import { dirname } from 'node:path'
import { describe, expect, it } from 'vitest'
import { packageDir } from '../src/paths.ts'
import {
  runtimeBiomeConfig,
  withAbsolutePlugins,
} from '../src/runtimeConfig.ts'

describe('withAbsolutePlugins', () => {
  it('points relative plugin paths at the plugins folder and drops the schema line', () => {
    const text = [
      '{',
      '  "$schema": "../node_modules/@biomejs/biome/configuration_schema.json",',
      '  "plugins": ["./plugins/a.grit", { "path": "./plugins/b.grit" }]',
      '}',
    ].join('\n')
    expect(withAbsolutePlugins(text, '/x/plugins')).toBe(
      [
        '{',
        '  "plugins": ["/x/plugins/a.grit", { "path": "/x/plugins/b.grit" }]',
        '}',
      ].join('\n'),
    )
  })
})

describe('runtimeBiomeConfig', () => {
  it('writes the config outside the package, with no relative plugin path left', () => {
    const config = runtimeBiomeConfig()
    try {
      expect(config.path.startsWith(packageDir)).toBe(false)
      expect(readFileSync(config.path, 'utf8')).not.toContain('"./plugins/')
    } finally {
      rmSync(config.dir, { recursive: true, force: true })
    }
  })

  it('writes to a new folder of its own each time, never one that was there', () => {
    const first = runtimeBiomeConfig()
    const second = runtimeBiomeConfig()
    try {
      expect(first.dir).not.toBe(second.dir)
      expect(dirname(first.path)).toBe(first.dir)
      expect(readFileSync(first.path, 'utf8')).toBe(
        readFileSync(second.path, 'utf8'),
      )
    } finally {
      rmSync(first.dir, { recursive: true, force: true })
      rmSync(second.dir, { recursive: true, force: true })
    }
  })
})
