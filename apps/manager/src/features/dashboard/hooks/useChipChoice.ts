import { useState } from 'react'

type Fallback<T> = { readonly accountsKey: string; readonly value: T }

/** The chip the user clicked; a fallback is kept only after a click, and only for these accounts. */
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
