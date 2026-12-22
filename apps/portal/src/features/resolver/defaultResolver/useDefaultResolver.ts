import { computeDedicatedResolverAddress } from '@ens-apps/transaction-manager'
import { fromSync } from '@ens-apps/utils/neverthrow'
import { useSyncExternalStore } from 'react'
import type { Address } from 'viem'
import { useConnection } from 'wagmi'
import { ensChain } from '@/lib/wagmi'
import {
  type DefaultResolver,
  DefaultResolverStorageError,
  effectiveDefaultResolver,
  readDefaultResolver,
  writeDefaultResolver,
} from './defaultResolver'

const listeners = new Set<() => void>()
const chainId = ensChain.id

const notifyListeners = () => {
  for (const listener of listeners) listener()
}

/** Reading `window.localStorage` itself throws where the browser blocks storage. */
const browserStorage = () =>
  fromSync(
    () => window.localStorage,
    (cause) => new DefaultResolverStorageError({ cause }),
  )

/** Saves the wallet's default and tells every reader on this page. */
const saveDefaultResolver = (wallet: Address, resolver: Address | null) =>
  browserStorage()
    .andThen((storage) =>
      writeDefaultResolver(storage, chainId, wallet, resolver),
    )
    .map(notifyListeners)

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  // Another tab saving a default fires `storage` here.
  window.addEventListener('storage', listener)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', listener)
  }
}

/** The connected wallet's resolver for new names, and a way to change it. */
export const useDefaultResolver = () => {
  const { address: wallet } = useConnection()

  const saved = useSyncExternalStore(subscribe, () =>
    wallet
      ? browserStorage()
          .map((storage) => readDefaultResolver(storage, chainId, wallet))
          .unwrapOr(null)
      : null,
  )

  const walletResolver = wallet
    ? computeDedicatedResolverAddress({
        chainId,
        deployer: wallet,
        owner: wallet,
      })
    : null
  const defaultResolver: DefaultResolver | null = walletResolver
    ? effectiveDefaultResolver({ saved, walletResolver })
    : null

  return {
    wallet,
    walletResolver,
    saved,
    defaultResolver,
    save: saveDefaultResolver,
  }
}
