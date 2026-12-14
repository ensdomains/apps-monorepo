import { useState } from 'react'

type Fallback<T> = { readonly accountsKey: string; readonly value: T }

/**
 * A filter the user picked, saved only on a click. Until they click, a
 * fallback is worked out on every render, so a count that read zero for a
 * moment can't keep them off the default. After a click, a fallback from an
 * emptied filter holds for these accounts, so the filter doesn't reopen alone.
 */
export const useChipChoice = <T>(initial: T, accountsKey: string) => {
  const [chosen, setChosen] = useState<T>(initial)
  const [hasChosen, setHasChosen] = useState(false)
  const [fallback, setFallback] = useState<Fallback<T> | null>(null)
  const current =
    fallback?.accountsKey === accountsKey ? fallback.value : chosen

  /** The user's click. */
  const choose = (next: T) => {
    setChosen(next)
    setHasChosen(true)
    setFallback(null)
  }
  /** Called while rendering with the filter actually shown. */
  const fallBackTo = (next: T) => {
    if (hasChosen && next !== current) setFallback({ accountsKey, value: next })
  }

  return { current, choose, fallBackTo }
}
