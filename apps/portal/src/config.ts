import { buildConfig, type EnsNetwork, isEnsNetwork } from '@ens-apps/config'
import { PORTAL_ENDPOINTS } from './endpoints'
import { parseDnsRegistrarV2 } from './utils/ens/parseDnsRegistrarV2'

/**
 * The portal's composition root for configuration: the only browser-side
 * module that reads `import.meta.env`. Everything downstream takes values from
 * the returned config, so there is exactly one place to look when asking what
 * network a build targets.
 *
 * Resolution fails loudly. A build with no `VITE_ENS_NETWORK`, or one whose
 * network has no ENSv2 deployment, throws here rather than falling back to a
 * network, because a wrong-network fallback produces valid calldata against
 * the wrong contracts.
 *
 * The SSR/OG worker does not import this module. It reads its RPC URL from a
 * Cloudflare secret at request time and builds its own client; see
 * `worker/clients.ts`.
 */

// The explorer is built for one network, so this is a build-time literal: a
// mainnet bundle drops Sepolia-only code and data instead of shipping it off.
export const isSepoliaBuild = import.meta.env.VITE_ENS_NETWORK === 'sepolia'

/**
 * The portal's own RPC endpoint per network.
 *
 * Not a secret: the path key ships in every browser bundle and identifies a
 * quota bucket, nothing more. It is kept per app so usage is attributed to the
 * portal rather than pooled with the manager, and per network so a mainnet
 * build cannot inherit a Sepolia endpoint. Only the build's network has an
 * entry; a network without one falls back to the profile's public endpoints.
 */
const PORTAL_RPC_URLS: Partial<Record<EnsNetwork, string>> = isSepoliaBuild
  ? {
      sepolia:
        'https://lb.drpc.live/sepolia/AnmpasF2C0JBqeAEzxVO8aRo7Ju0xlER8JS4QmlfqV1j',
    }
  : {
      mainnet:
        'https://lb.drpc.live/ethereum/AnmpasF2C0JBqeAEzxVO8aRo7Ju0xlER8JS4QmlfqV1j',
    }

const network = import.meta.env?.VITE_ENS_NETWORK

export const envConfig = buildConfig({
  network,
  rpcUrl:
    import.meta.env?.VITE_RPC_URL ??
    (isEnsNetwork(network) ? PORTAL_RPC_URLS[network] : undefined),
  endpoints: PORTAL_ENDPOINTS,
  overrides: {
    bignameApi: import.meta.env?.VITE_BIGNAME_API_URL,
  },
  // A service the network has no deployment for resolves to null and the
  // explorer runs without it. Keep in step with the validation in vite.config.ts.
  allowMissingEndpoints: true,
})

/** Set it on the day that v2 imports start. Null keeps the v1 import flow. */
export const dnsRegistrarV2 = parseDnsRegistrarV2(
  import.meta.env?.VITE_DNS_REGISTRAR_V2,
)

export const { chain, rpcUrls } = envConfig
