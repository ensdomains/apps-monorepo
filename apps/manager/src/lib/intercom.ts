import { Intercom, update } from '@intercom/messenger-js-sdk'
import { createIsomorphicFn } from '@tanstack/react-start'

const CLIENT_initializeIntercom = () => {
  // Non-critical: can throw on blocked domains (403). Never crash the app.
  try {
    Intercom({
      app_id: 're9q5yti',
    })
  } catch (error) {
    console.warn('[intercom] init failed', error)
  }
}

export const initializeIntercom = createIsomorphicFn().client(
  CLIENT_initializeIntercom,
)

const DEFAULT_LAUNCHER_PADDING = 20
export const LAUNCHER_SIZE = 60
export const LAUNCHER_RIGHT_PADDING = 20
const LAUNCHER_GAP = 16

const LAUNCHER_BOTTOM_VAR = '--intercom-launcher-bottom'

const clearances = new Map<symbol, number>()

/**
 * Lifts the launcher above the tallest bar reporting a `clearance`, the px
 * between its top and the viewport bottom. 0 withdraws the owner's report.
 */
export const setIntercomLauncherClearance = (
  owner: symbol,
  clearance: number,
) => {
  if (clearance > 0) clearances.set(owner, Math.round(clearance))
  else clearances.delete(owner)
  const padding = Math.max(
    DEFAULT_LAUNCHER_PADDING,
    ...Array.from(clearances.values(), (reported) => reported + LAUNCHER_GAP),
  )
  // Intercom ignores vertical_padding below 450px wide; index.css applies this instead.
  document.documentElement.style.setProperty(
    LAUNCHER_BOTTOM_VAR,
    `${padding}px`,
  )
  update({ vertical_padding: padding })
}
