// The Result-aware actor wrapper turns the failure into XState's error event.
declare const run: () => Promise<{
  match<T>(ok: (value: number) => T, fail: (error: Error) => T): Promise<T>
}>

export const actor = async () =>
  (await run()).match(
    (value) => value,
    (error) => {
      throw error
    },
  )
