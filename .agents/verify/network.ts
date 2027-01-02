// Portal sends analytics and support requests even before the visitor chooses consent.
const THIRD_PARTY_HOSTS = [
  'edge.ens.domains',
  'posthog.com',
  'pulse.walletconnect.org',
  'intercom.io',
  'intercomcdn.com',
  'intercomassets.com',
  'intercom-attachments.com',
]

export function isThirdParty(url: URL) {
  const host = url.hostname
  return THIRD_PARTY_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))
}
