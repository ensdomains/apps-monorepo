/** The options the wrapper config reproduces for cloudflare(...), whitespace removed. */
export const EXPECTED_CLOUDFLARE_OPTIONS = "{viteEnvironment:{name:'ssr'}}"

const normalise = (text: string) =>
  text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '')
    .replace(/\s+/g, '')
    .replace(/"/g, "'")
    .replace(/,([}\])])/g, '$1')

/** The normalised argument text of the single cloudflare(...) call in a config source, or null. */
export const extractCloudflareOptions = (source: string) => {
  const calls = [...source.matchAll(/\bcloudflare\(/g)]
  const [call] = calls
  if (!call || calls.length !== 1) return null
  const open = call.index + call[0].length - 1
  let depth = 0
  for (let i = open; i < source.length; i++) {
    if (source[i] === '(') depth += 1
    else if (source[i] === ')') {
      depth -= 1
      if (depth === 0) return normalise(source.slice(open + 1, i))
    }
  }
  return null
}

/** Null when the base config still matches the wrapper, else a message for the operator. */
export const cloudflareDrift = (source: string) => {
  const found = extractCloudflareOptions(source)
  if (found === EXPECTED_CLOUDFLARE_OPTIONS) return null
  return `apps/manager/vite.config.ts calls cloudflare(${found ?? '<not exactly one call found>'}) but scripts/vite.verify.config.mjs reproduces cloudflare(${EXPECTED_CLOUDFLARE_OPTIONS}); update the wrapper and EXPECTED_CLOUDFLARE_OPTIONS in scripts/config.ts`
}

// Environment variables a launched app may inherit from the caller.
const ENV_ALLOW = [
  'PATH',
  'TMPDIR',
  'USER',
  'LOGNAME',
  'SHELL',
  'LANG',
  'LC_ALL',
  'TERM',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'no_proxy',
  'NODE_EXTRA_CA_CERTS',
  'SSL_CERT_FILE',
]

export function appEnvironment(port?: number) {
  const env: NodeJS.ProcessEnv = Object.fromEntries(
    ENV_ALLOW.map((key) => [key, process.env[key]]),
  )
  if (port) {
    const rpc = `http://127.0.0.1:${port + 1}`
    Object.assign(env, {
      VITE_ENS_NETWORK: 'sepolia',
      VITE_RPC_URL: rpc,
      VITE_RPC_URL_SERVER: rpc,
      ANVIL_RPC_URL: rpc,
      VITE_BIGNAME_API_URL: `http://127.0.0.1:${port + 2}`,
      VITE_API_URL: `http://127.0.0.1:${port}/api`,
      VITE_L2_RPC_URLS: [84532, 421614, 11155420]
        .map((id) => `${id}=http://127.0.0.1:${port}/disabled-l2`)
        .join(','),
      VITE_FF_USE_EOA: 'true',
      VITE_USE_MOCK_WALLET: 'false',
      VITE_PUBLIC_POSTHOG_DEBUG: 'false',
    })
  }

  return env
}
