import type { SetForwardResolutionRequest } from '@ens-apps/l2-primary/utils'
import type { CustomTransactionIntent } from '@ens-apps/transaction-manager'
import { defaultReverseRegistrarSetNameSnippet } from '@ensdomains/ensjs-abi/defaultReverseRegistrar'
import { reverseRegistrarSetNameSnippet } from '@ensdomains/ensjs-abi/reverseRegistrar'
import { match } from 'ts-pattern'
import type { Address } from 'viem'
import type { PrimaryNameCall } from './primaryNamePlan'
import { prepareSetForwardResolutionTransaction } from './setForwardResolution'
import { prepareSetReverseResolutionTransaction } from './setReverseResolution'

export type BuildPrimaryNameIntentParameters = {
  readonly call: PrimaryNameCall
  readonly name: string
  readonly from: Address
  readonly chainId: number
  /** The `setAddr` / `setAddress` request; only the `forward` call needs it. */
  readonly forwardRequest: SetForwardResolutionRequest | null
  readonly defaultReverseRegistrar: Address
  /** `addr.reverse`'s registrar; `undefined` on a network without one. */
  readonly addrReverseRegistrar: Address | undefined
}

/** The intent for one call of the set-primary-name flow. */
export const buildPrimaryNameIntent = ({
  call,
  name,
  from,
  chainId,
  forwardRequest,
  defaultReverseRegistrar,
  addrReverseRegistrar,
}: BuildPrimaryNameIntentParameters): CustomTransactionIntent =>
  match(call)
    .with('forward', () => {
      if (!forwardRequest) throw new Error('The address record is not ready')
      return prepareSetForwardResolutionTransaction({
        request: forwardRequest,
        from,
        chainId,
      })
    })
    .with('default-reverse', () =>
      prepareSetReverseResolutionTransaction({
        request: {
          address: defaultReverseRegistrar,
          abi: defaultReverseRegistrarSetNameSnippet,
          functionName: 'setName',
          args: [name],
        },
        from,
        chainId,
      }),
    )
    .with('addr-reverse', () => {
      if (!addrReverseRegistrar)
        throw new Error('No reverse registrar on this network')
      return prepareSetReverseResolutionTransaction({
        request: {
          address: addrReverseRegistrar,
          abi: reverseRegistrarSetNameSnippet,
          functionName: 'setName',
          args: [name],
        },
        from,
        chainId,
      })
    })
    .exhaustive()
