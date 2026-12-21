// Vite config for every launch.sh command (dev, build, preview): the app's own
// config with the run's own cache folder. When the app config adds the
// Cloudflare plugin (build and preview), it is replaced by one that opens no
// inspector port and keeps no Worker state on disk. Run from apps/portal so the
// app config finds its env files. VERIFY_EXPLORER_CACHE_DIR is set by launch.sh.
import appConfig from '../../../../apps/portal/vite.config.ts'

const pluginUrl = new URL(
  '../../../../apps/portal/node_modules/@cloudflare/vite-plugin/dist/index.mjs',
  import.meta.url,
)

const isCloudflare = (plugin) =>
  plugin &&
  typeof plugin.name === 'string' &&
  plugin.name.includes('cloudflare')

export default async (env) => {
  const cacheDir = process.env.VERIFY_EXPLORER_CACHE_DIR
  if (!cacheDir) {
    throw new Error(
      'vite.verify.config.mjs: VERIFY_EXPLORER_CACHE_DIR must name the run slot cache folder',
    )
  }
  const base =
    typeof appConfig === 'function' ? await appConfig(env) : appConfig
  const plugins = [base.plugins].flat(Number.POSITIVE_INFINITY).filter(Boolean)
  if (!plugins.some(isCloudflare)) {
    return { ...base, cacheDir, plugins }
  }
  const { cloudflare } = await import(pluginUrl.href)
  return {
    ...base,
    cacheDir,
    plugins: [
      ...plugins.filter((plugin) => !isCloudflare(plugin)),
      cloudflare({ inspectorPort: false, persistState: false }),
    ],
  }
}
