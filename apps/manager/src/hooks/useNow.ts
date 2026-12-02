import { useEffect, useState } from 'react'

/**
 * The current time, refreshed every `intervalMs` while `isEnabled`, so text
 * relative to now (such as time left) doesn't go stale on an open page.
 */
export const useNow = (intervalMs: number, isEnabled = true): Date => {
  const [now, setNow] = useState(() => new Date())

  useEffect(() => {
    if (!isEnabled) return
    setNow(new Date())
    const timer = setInterval(() => setNow(new Date()), intervalMs)
    return () => clearInterval(timer)
  }, [intervalMs, isEnabled])

  return now
}
