import { update } from '@intercom/messenger-js-sdk'
import { describe, expect, it, vi } from 'vitest'
import { setIntercomLauncherClearance } from './intercom'

vi.mock('@intercom/messenger-js-sdk', () => ({
  Intercom: vi.fn(),
  update: vi.fn(),
}))

describe('setIntercomLauncherClearance', () => {
  it('clears the tallest bar until every bar has withdrawn', () => {
    const profileBar = Symbol('profile')
    const consentBanner = Symbol('consent')

    setIntercomLauncherClearance(profileBar, 90)
    setIntercomLauncherClearance(consentBanner, 200)
    expect(update).toHaveBeenLastCalledWith({ vertical_padding: 216 })

    setIntercomLauncherClearance(consentBanner, 0)
    expect(update).toHaveBeenLastCalledWith({ vertical_padding: 106 })

    setIntercomLauncherClearance(profileBar, 0)
    expect(update).toHaveBeenLastCalledWith({ vertical_padding: 20 })
  })
})
