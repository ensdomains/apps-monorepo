// The Result-aware query wrapper turns the failure into TanStack Query's error channel.
declare const run: () => Promise<{
  match<T>(ok: (value: number) => T, fail: (error: Error) => T): Promise<T>
}>

export const queryFn = async () =>
  (await run()).match(
    (value) => value,
    (error) => {
      throw error
    },
  )
