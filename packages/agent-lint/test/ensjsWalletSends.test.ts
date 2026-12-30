import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { packageDir } from '../src/paths.ts'

// plugin/no-ensjs-wallet-sends names ENSjs's sending actions one by one, so an
// ENSjs upgrade that adds a wallet export must sort it: onto the plugin's
// list when it sends the write itself, onto HARMLESS when it does not.
const ENTRY_POINTS = [
  '@ensdomains/ensjs/wallet',
  '@ensdomains/ensjs/wallet/v1',
  '@ensdomains/ensjs/wallet/v2',
] as const

/** Wallet exports that send nothing, besides the `…WriteParameters` builders. */
const HARMLESS = new Set([
  'makeCreateSubnameFunctionData',
  'UNLINKED_RECORD_ID',
])

const senders = (): ReadonlySet<string> => {
  const plugin = readFileSync(
    join(packageDir, 'biome', 'plugins', 'no-ensjs-wallet-sends.grit'),
    'utf8',
  )
  const names = /r"\^\(\?:([\w|]+)\)\$"/u.exec(plugin)?.[1] ?? ''
  return new Set(names.split('|'))
}

// The apps install ENSjs; this package does not depend on it.
const fromApps = createRequire(
  join(packageDir, '..', '..', 'apps', 'portal', 'package.json'),
)

const exportsOf = async (entryPoint: string): Promise<ReadonlyArray<string>> =>
  Object.keys(await import(pathToFileURL(fromApps.resolve(entryPoint)).href))

describe('the ENSjs wallet exports plugin/no-ensjs-wallet-sends knows', () => {
  it('sorts every value export of the installed ENSjs into a sender or a harmless export', async () => {
    const sending = senders()
    const exported = (await Promise.all(ENTRY_POINTS.map(exportsOf))).flat()
    const unsorted = exported.filter(
      (name) =>
        !sending.has(name) &&
        !HARMLESS.has(name) &&
        !name.endsWith('WriteParameters'),
    )
    expect(sending.size).toBeGreaterThan(0)
    expect(unsorted).toEqual([])
    expect([...sending].filter((name) => !exported.includes(name))).toEqual([])
  })
})
