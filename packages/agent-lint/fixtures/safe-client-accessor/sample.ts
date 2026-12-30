import { getConnectorClient, getPublicClient, getWalletClient } from '@wagmi/core'
import { err, fromPromise, ok, type Result, type ResultAsync } from 'neverthrow'

declare const ResultFn: <T>(body: T) => T
declare const config: object
declare const safeGetClient: () => Result<object, Error>

export const readOwner = ResultFn(async function* () {
  const client = getPublicClient(config) // expect: safe-client-accessor
  if (!client) return err(new Error('no client'))
  const wallet = yield* fromPromise(getWalletClient(config), (cause) => new Error(String(cause)))
  return ok({ client, wallet })
})

export const readSafely = ResultFn(function* () {
  const client = yield* safeGetClient()
  return ok(client)
})

export function connector(): ResultAsync<object, Error> {
  return fromPromise(getConnectorClient(config), (cause) => new Error(String(cause)))
}

export async function wallet(): Promise<Result<object, Error>> {
  const client = await getWalletClient(config) // expect: safe-client-accessor
  return ok(client)
}

// The safe accessor itself: the client as ok, its absence as err.
export const publicClient = (): Result<object, Error> => {
  const client = getPublicClient(config)
  return client === undefined ? err(new Error('no client')) : ok(client)
}

// A Result-typed function that uses the getter's client for further work is no accessor.
export const chainOf = (): Result<number, Error> => {
  const client = getPublicClient(config) // expect: safe-client-accessor
  return client === undefined ? err(new Error('no client')) : ok(client.chain.id)
}

// Outside a Result flow the getter is not this rule's business.
export const plain = () => getPublicClient(config)
export async function plainWallet(): Promise<object> {
  return getWalletClient(config)
}
