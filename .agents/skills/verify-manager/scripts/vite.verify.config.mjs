// Vite config for verify-manager: the Manager's own config with the Cloudflare
// plugin made instance-safe. Loaded by `vite --configLoader native`, so Node
// imports this file as written and no bundled copy is written anywhere.
//
// Variables set by `verify-manager launch`:
//   VERIFY_MANAGER_APP_DIR   apps/manager of the worktree
//   VERIFY_MANAGER_CACHE     this slot's cache folder
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { cloudflareDrift } from './config.ts'

const appDir = process.env.VERIFY_MANAGER_APP_DIR
const cache = process.env.VERIFY_MANAGER_CACHE
const stackPort = Number(process.env.VERIFY_MANAGER_STACK_PORT)
if (!appDir || !cache) {
  throw new Error('verify-manager: VERIFY_MANAGER_APP_DIR and VERIFY_MANAGER_CACHE are required')
}

const drift = cloudflareDrift(readFileSync(join(appDir, 'vite.config.ts'), 'utf8'))
if (drift) throw new Error(`verify-manager: ${drift}`)

// The Cloudflare plugin is an ESM-only package that apps/manager depends on and
// this file does not: import it by its path inside apps/manager/node_modules.
const requireFromApp = createRequire(join(appDir, 'package.json'))
const pluginEntry = join(
  requireFromApp.resolve.paths('@cloudflare/vite-plugin')[0],
  '@cloudflare/vite-plugin/dist/index.mjs',
)
const { cloudflare } = await import(pathToFileURL(pluginEntry).href)
const { default: baseConfig } = await import(
  pathToFileURL(join(appDir, 'vite.config.ts')).href
)

const flatten = (plugins) => plugins.flat(Infinity).filter(Boolean)
const isCloudflarePlugin = (plugin) =>
  typeof plugin?.name === 'string' && plugin.name.startsWith('vite-plugin-cloudflare')
const holdsCloudflare = (entry) => flatten([entry]).some(isCloudflarePlugin)

// The shared network profile appends public RPCs even when the app supplies a URL.
const localNetwork = {
  name: 'verify-manager-local-network',
  enforce: 'pre',
  transform(source, id) {
    if (id.split('?')[0].endsWith('/packages/config/src/buildConfig.ts') === false) return
    const target = 'orderedRpcUrls(primaryRpcUrl, profile.rpcFallbacks)'
    if (source.includes(target) === false) throw new Error('verify-manager: check the RPC fallback configuration')
    return source.replace(target, 'orderedRpcUrls(primaryRpcUrl, [])')
  },
}

export default async (env) => {
  const base = await baseConfig(env)
  const positions = base.plugins.flatMap((entry, index) => (holdsCloudflare(entry) ? [index] : []))
  if (positions.length !== 1) {
    throw new Error(
      `verify-manager: expected exactly one Cloudflare plugin set in the base config, found ${positions.length}`,
    )
  }
  const replacement = cloudflare({
    viteEnvironment: { name: 'ssr' },
    inspectorPort: false,
    ...(stackPort ? { remoteBindings: false } : {}),
    persistState: { path: join(cache, 'wrangler-state') },
  })
  const baseSize = flatten([base.plugins[positions[0]]]).length
  if (flatten([replacement]).length !== baseSize) {
    throw new Error('verify-manager: replacement Cloudflare plugin set differs in size from the base set')
  }
  return {
    ...base,
    cacheDir: join(cache, 'vite'),
    clearScreen: false,
    ...(stackPort ? { server: { ...base.server, proxy: { '/rpc': base.server.proxy['/rpc'] } } } : {}),
    plugins: [
      ...(stackPort ? [localNetwork] : []),
      ...base.plugins.map((entry, index) => (index === positions[0] ? replacement : entry)),
    ],
  }
}
