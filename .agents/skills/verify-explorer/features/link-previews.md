# Link previews

Start `pnpm verify explorer start --preview`, then run `pnpm verify check <session> link-previews`. Restart the preview after code changes. The [Worker checks](../../../../e2e/verification/explorer/link-previews.spec.ts) run once per invocation, independent of viewport. They cover HTML metadata and security headers for home, name, address and TLD pages, plus six PNG card routes including resolver and registry.

Inspect `card.png` in each test's results directory for the name, avatar and owner. RPC or avatar failures may still return a valid image with missing content. For additional routes use [Worker probes](../reference.md#probe-worker-routes), for example `pnpm verify probe <session> /og/gregskril.eth.png --expect-status 200 --expect-type image/png`. The local Worker emits HTTPS image URLs; probe the path on the session's HTTP server.
