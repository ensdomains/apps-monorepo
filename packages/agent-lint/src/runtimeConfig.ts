import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { biomeConfig, packageDir } from './paths.ts'

/** The agent config with its relative plugin paths made absolute. */
export const withAbsolutePlugins = (text: string, pluginsDir: string): string =>
  text
    .replaceAll('"./plugins/', `"${pluginsDir}/`)
    .replace(/^\s*"\$schema":.*\n/mu, '')

/**
 * Biome treats a config file that lives inside the checked repo as part of
 * that repo's project: the repo's nested biome.jsonc files then join in, and
 * override globs for files under them resolve from the nested folder. A copy
 * outside every checkout behaves the same for this repo and for any other
 * checkout agent-lint is pointed at, so Biome always reads that copy.
 */
export const runtimeBiomeConfig = (): {
  readonly path: string
  readonly dir: string
} => {
  const text = withAbsolutePlugins(
    readFileSync(biomeConfig, 'utf8'),
    join(packageDir, 'biome', 'plugins'),
  )
  // A folder made for this call alone, so no file found there beforehand is read.
  const dir = mkdtempSync(join(tmpdir(), 'agent-lint-config-'))
  const path = join(dir, 'biome.jsonc')
  writeFileSync(path, text)
  return { path, dir }
}

/** Removes the folder `runtimeBiomeConfig` made, with the settings in it. */
export const removeRuntimeBiomeConfig = (dir: string): void => {
  rmSync(dir, { recursive: true, force: true })
}
