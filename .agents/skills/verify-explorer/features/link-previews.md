# Link previews

When a link to the Explorer is shared, chat apps and crawlers read the page HTML and its preview image. The Worker in front of the app answers `/og/...png` with a preview card image, and for page navigations it returns the app HTML with a rewritten `<title>`, Open Graph and Twitter meta tags pointing at the matching card, a Content Security Policy meta tag, and `Cache-Control: private, no-cache`. These routes exist only in a preview run.

## Sub-features

- `og-default` serves the static default card at `/og/default.png` (2400x1260).
- `og-name` renders a name card at `/og/<name>.png` (1200x630) with the name, its avatar when the name has one, and the owner address.
- `og-addr` renders an address card at `/og/addr/<address>.png`.
- `og-tld` renders a TLD card at `/og/tld/<tld>.png`.
- `og-resolver` and `og-registry` render contract cards at `/og/resolver/<address>.png` and `/og/registry/<address>.png`.
- `meta-home` gives `/` the title `ENS Explorer App`, the description `Explore ENS names and addresses` and the image `/og/default.png`.
- `meta-name` gives `/<name>` the title `<name> — ENS Explorer App`, type `profile`, the image `/og/<name>.png`, and `og:image:alt` `<name> avatar` when the name has an avatar.
- `meta-addr` and `meta-tld` give `/addr/<address>` and `/tld/<tld>` their own titles, descriptions and images.

## How to get to it (user POV)

- Paste a page link into a chat app or social network; it fetches the page HTML and then the `og:image` URL.
- Open an `/og/...png` URL directly in a browser.
- Neither path runs in dev mode.

## Driving it with probe.sh

Preconditions:

- A preview run whose doctor passed. To capture `RUN_DIR`, use `preview` in the [launch example](../SKILL.md#launch).
- `gregskril.eth` has the text record `avatar` = `https://gregskril.com/img/profile.jpg` and is owned by `0x179A862703a4adfb29896552DF9e307980D19285` (baseline).
- `P` below is the run's port.

Each command below runs as `.agents/skills/verify-explorer/scripts/probe.sh "$RUN_DIR" <arguments>`.

- **Default card (`og-default`).** `/og/default.png --expect-status 200 --expect-type image/png`. Summary: `image: PNG image data, 2400 x 1260`, `cache-control: public, max-age=3600, s-maxage=3600`.
- **Name card (`og-name`).** `/og/gregskril.eth.png --expect-status 200 --expect-type image/png`. Summary: `1200 x 630`. Open `body.png`: the card shows the avatar photo, `gregskril.eth` and the owner address. The first request takes about 1 to 2 s (RPC reads and the avatar fetch).
- **Address card (`og-addr`).** `/og/addr/0x179A862703a4adfb29896552DF9e307980D19285.png --expect-status 200 --expect-type image/png`. Summary: `1200 x 630`. `body.png` shows an `address` chip and the full address.
- **TLD card (`og-tld`).** `/og/tld/eth.png --expect-status 200 --expect-type image/png`. Summary: `1200 x 630`.
- **Contract cards (`og-resolver`, `og-registry`).** `/og/resolver/0x551480F1492C616526BaDad2C84AE3E13524C9f6.png --expect-status 200 --expect-type image/png` (the resolver of `gregskril.eth`) and `/og/registry/0x00000000000C2E074eC69A0dFb2997BA6C7d2e1e.png --expect-status 200 --expect-type image/png`. Summary: `1200 x 630` each.
- **Home meta (`meta-home`).** `/ --accept html --expect-status 200 --expect-type text/html`. Summary: `title: ENS Explorer App`, `og:image: https://localhost:P/og/default.png`, `og:description: Explore ENS names and addresses`, `cache-control: private, no-cache`.
- **Name meta (`meta-name`).** `/gregskril.eth --accept html --expect-status 200 --expect-type text/html`. Summary: `title: gregskril.eth — ENS Explorer App`, `og:image: https://localhost:P/og/gregskril.eth.png`, `og:image:alt: gregskril.eth avatar`, `og:description: ENS profile for gregskril.eth`.
- **Address meta (`meta-addr`).** `/addr/0x179A862703a4adfb29896552DF9e307980D19285 --accept html --expect-status 200 --expect-type text/html`. Summary: `title: 0x179A…19285 — ENS Explorer App`, `og:image` ends in `/og/addr/0x179A862703a4adfb29896552DF9e307980D19285.png`, `og:description: Ethereum address 0x179A862703a4adfb29896552DF9e307980D19285`.
- **TLD meta (`meta-tld`).** `/tld/eth --accept html --expect-status 200 --expect-type text/html`. Summary: `title: eth — ENS Explorer App`, `og:image` ends in `/og/tld/eth.png`, `og:description: ENS Top Level Domain eth`.
- **Headers.** For any page probe, `response-headers.txt` holds `content-security-policy`, `x-frame-options: DENY`, `x-content-type-options: nosniff`, `referrer-policy` and `permissions-policy`; `body.html` holds the same policy as `<meta http-equiv="Content-Security-Policy">`.
- **Proof.** Each probe folder under `evidence/probes/` holds `request.txt`, `status.txt`, `response-headers.txt`, `body.png` or `body.html`, and `summary.txt`. Open each `body.png` to confirm the card content, not only its size.

## Gotchas

- In a dev run every one of these paths returns the app HTML with status 200. Check the mode before reading a probe.
- The `og:image` URL is always `https://<request host>/...`, so under the local http preview it reads `https://localhost:P/...` and does not load as written; probe the path itself over http.
- The static default card is 2400x1260 and every rendered card is 1200x630. Compare cards by the dimensions in the summary.
- `--accept any` sends `*/*`, which the Worker treats as a navigation: a page path then returns the injected HTML, the same as `--accept html`.
- The Worker ignores the method: a POST to `/og/default.png` returns the image. A POST to a page path returns 405 from the asset layer. `probe.sh` sends GET only; check another method with `curl -X POST http://localhost:P/<path>`.
- Name lookups never fail the page (from the Worker code; not forced in a run): when RPC reads fail, a name page still returns 200 with the description `ENS profile for <name>`, and a card whose avatar cannot load is rendered without it. Confirm the avatar in `body.png` and `og:image:alt` in the summary.
- Responses carry `cf-cache-status: HIT` locally; it is not a real cache hit.
- `/assets/*`, `/icons/*` and `/client/*` skip the Worker and come from the asset store; an unknown file there returns the app HTML with status 200.
