declare const name: string
declare const url: string
declare const Link: (props: { readonly to: string; readonly children: string }) => null

export const PageLinks = () => (
  <div>
    <a href="/library#reading-list">Reading list</a> {/* expect: no-hand-written-page-links */}
    <a href={`/catalogue?title=${encodeURIComponent(name)}`}>Catalogue</a> {/* expect: no-hand-written-page-links */}
    <a href={'/settings/profile'}>Profile</a> {/* expect: no-hand-written-page-links */}
    <a href={`/settings`}>Settings</a> {/* expect: no-hand-written-page-links */}
    <a href="/names/" target="_blank">Names</a> {/* expect: no-hand-written-page-links */}
    <a href="/">Home</a>
    <a href="/?tab=names">Home tab</a>
    <a href="/#top">Top</a>
    <a href="#reading-list">Same page</a>
    <a href="https://ens.domains">Site</a>
    <a href="mailto:hello@example.com">Mail</a>
    <a href="//cdn.example/x">Cdn</a>
    <a href="/favicon.ico">Icon</a>
    <a href="/terms.pdf">Terms</a>
    <a href="/icons/profile/avatar.svg">Avatar</a>
    <a href="/export/names" download>Export</a>
    <a href="/export/names" download="names.csv">Export as</a>
    <a href={`/og/${name}`}>Image</a>
    <a href={url}>Url</a>
    <a href={`${url}/greenhouse`}>Built</a>
    <link rel="preload" href="/art/sunrise.svg" as="image" />
    <link rel="canonical" href="/greenhouse" />
    <area href="/greenhouse" />
    <Link to="/greenhouse">Greenhouse</Link>
  </div>
)
