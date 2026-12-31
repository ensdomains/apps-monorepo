export const NotPages = () => (
  <div>
    <a href="/api/export/names">Export</a>
    <a href="/api">Api</a>
    <a href="/.well-known/apple-app-site-association">Association</a>
    <a href="/cdn-cgi/l/email-protection">Email</a>
    <a href="/og/alice">Image</a>
    <a href="/rpc">Rpc</a>
    <a href="/bundler/status">Bundler</a>
    <a href="/paymaster/status">Paymaster</a>
    <a href="/orchestrator/status">Orchestrator</a>
    <a href="/assets/brand">Brand</a>
    <a href="/icons/profile">Icons</a>
    <a href="/client/manifest">Client</a>
    <a href="/apiary">Apiary</a> {/* expect: no-hand-written-page-links */}
    <a href="/ogham/letters">Ogham</a> {/* expect: no-hand-written-page-links */}
    <a href="/names/api">Names api</a> {/* expect: no-hand-written-page-links */}
  </div>
)

export const signOut = (): void => window.location.assign('/api/auth/logout')
export const toEndpoint = (): void => {
  window.location.href = '/.well-known/change-password'
}
