import { describe, expect, it } from 'vitest'
import { BASE_EXPORTS_SETTING } from '../rules/oneExportedComponent.ts'
import { baseExportsSettings } from '../src/baseExports.ts'

const ROOT = '/repo'

/** The names the listing gives for `src/Card.tsx` with these lines. */
const listed = (lines: ReadonlyArray<string>): unknown => {
  const settings = baseExportsSettings(
    ROOT,
    new Map([['src/Card.tsx', `${lines.join('\n')}\n`]]),
  )
  const byFile = settings[BASE_EXPORTS_SETTING]
  return typeof byFile === 'object' && byFile !== null
    ? Object.entries(byFile)
    : undefined
}

const ONE = 'export const One = () => <div />'
const TWO = 'export const Two = () => <span />'

describe('baseExportsSettings', () => {
  it('lists only the exported components under a disable comment no rule used', () => {
    expect(
      listed(['// eslint-disable-next-line no-console -- reason here', ONE]),
    ).toEqual([['/repo/src/Card.tsx', ['One']]])
  })

  it('lists only the exported components under a comment that sets a rule it does not load', () => {
    expect(
      listed(['/* eslint agent/max-component-props: "off" */', ONE]),
    ).toEqual([['/repo/src/Card.tsx', ['One']]])
  })

  it('lists only the exported components under a disable comment of the export rule', () => {
    expect(
      listed([
        ONE,
        '// eslint-disable-next-line agent/one-exported-component -- a pair',
        TWO,
      ]),
    ).toEqual([['/repo/src/Card.tsx', ['One', 'Two']]])
  })

  it('lists the exported components under a blanket disable comment', () => {
    expect(listed(['/* eslint-disable */', ONE, TWO])).toEqual([
      ['/repo/src/Card.tsx', ['One', 'Two']],
    ])
  })
})
