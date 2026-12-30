import { err, ok, type Result } from 'neverthrow'

declare const ResultFn: <T>(body: T) => T

// A safe accessor of the app's own, named like wagmi's getter: it yields a Result.
const getPublicClient = (chainId: number): Result<{ readonly chainId: number }, Error> =>
  chainId > 0 ? ok({ chainId }) : err(new Error('no client'))

export const readChain = ResultFn(function* () {
  const client = yield* getPublicClient(1)
  return ok(client.chainId)
})
