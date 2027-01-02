import { writeFile } from 'node:fs/promises'
import { ensL1Contracts, supportedL1Chains } from '@ensdomains/ensjs/chain'
import { expect, test } from '../fixtures.ts'
import { ADDRESS } from './navigation.ts'

const PAGES = [
  {
    path: '/',
    title: 'ENS Explorer App',
    image: 'default',
    description: 'Explore ENS names and addresses',
    type: 'website',
  },
  {
    path: '/gregskril.eth',
    title: 'gregskril.eth — ENS Explorer App',
    image: 'gregskril.eth',
    description: /\S/,
    type: 'profile',
  },
  {
    path: `/addr/${ADDRESS}`,
    title: `${ADDRESS.slice(0, 6)}…${ADDRESS.slice(-5)} — ENS Explorer App`,
    image: `addr/${ADDRESS}`,
    description: `Ethereum address ${ADDRESS}`,
    type: 'profile',
  },
  {
    path: '/tld/eth',
    title: 'eth — ENS Explorer App',
    image: 'tld/eth',
    description: 'ENS Top Level Domain eth',
    type: 'website',
  },
]

for (const { path, title, image, description, type } of PAGES) {
  test(`Worker injects metadata and security headers for ${path}`, async ({
    request,
    page,
  }) => {
    const response = await request.get(path, {
      headers: { Accept: 'text/html' },
      maxRedirects: 0,
    })
    expect(response.status()).toBe(200)
    const headers = response.headers()
    expect(headers['content-type']).toMatch(/^text\/html\b/)
    expect(headers['x-frame-options']).toBe('DENY')
    expect(headers['x-content-type-options']).toBe('nosniff')
    for (const header of [
      'referrer-policy',
      'permissions-policy',
      'content-security-policy',
    ]) {
      expect(headers[header]).toMatch(/\S/)
    }
    // Inspect the original Worker HTML before hydration can replace the metadata.
    const meta = await page.evaluate(
      (html) => {
        const doc = new DOMParser().parseFromString(html, 'text/html')
        const tags = Array.from(doc.head.getElementsByTagName('meta'))
        const og = (property: string) =>
          tags.find((tag) => tag.getAttribute('property') === `og:${property}`)
            ?.content
        return {
          title: doc.title,
          ogTitle: og('title'),
          description: og('description'),
          image: og('image'),
          alt: og('image:alt'),
          type: og('type'),
          csp: tags.find(
            (tag) => tag.httpEquiv.toLowerCase() === 'content-security-policy',
          )?.content,
        }
      },
      await response.text(),
    )
    expect(meta.title).toBe(title)
    expect(meta.ogTitle).toBe(title)
    expect(meta.description).toMatch(description)
    expect(meta.image).toBe(
      `https://${new URL(response.url()).host}/og/${image}.png`,
    )
    expect(meta.type).toBe(type)
    // Browsers only enforce frame-ancestors in the HTTP header.
    expect(meta.csp).toMatch(/^default-src 'self';/)
    expect(headers['content-security-policy']).toBe(
      `${meta.csp}; frame-ancestors 'none';`,
    )
    if (image === 'gregskril.eth') expect(meta.alt).toBe('gregskril.eth avatar')
  })
}

const contracts = ensL1Contracts[supportedL1Chains.sepolia]
for (const image of [
  ...PAGES.map((page) => page.image),
  `resolver/${contracts.ensPublicResolver.address}`,
  `registry/${contracts.ensLegacyRegistry.address}`,
]) {
  test(`Worker renders the ${image} card`, async ({ request }, info) => {
    const response = await request.get(`/og/${image}.png`, { maxRedirects: 0 })
    expect(response.status()).toBe(200)
    expect(response.headers()['content-type']).toMatch(/^image\/png\b/)
    const body = await response.body()
    await writeFile(info.outputPath('card.png'), body)
    expect(body.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
    expect([body.readUInt32BE(16), body.readUInt32BE(20)]).toEqual(
      image === 'default' ? [2400, 1260] : [1200, 630],
    )
  })
}
