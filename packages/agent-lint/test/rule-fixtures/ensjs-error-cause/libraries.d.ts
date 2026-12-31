// Stand-ins for ENSjs, viem and the TaggedError factory, declared as their
// own modules so that the rule sees them where it sees the installed
// packages'. Each ENSjs function sits beside its `…ErrorType`, as in ENSjs,
// except `getPrice`, which has none.

declare module '@ens-apps/utils/neverthrow' {
  export const TaggedError: <Tag extends string>(
    tag: Tag,
  ) => new <Args extends Record<string, unknown> = Record<never, never>>(
    args: { message?: string; cause?: unknown } & Args,
  ) => Error & Readonly<Args> & { readonly _tag: Tag }
}

declare module '@ensdomains/ensjs/public' {
  type NamedError<Name extends string> = Error & { name: Name }
  export type GetNameErrorType =
    | NamedError<'ReadFailed'>
    | NamedError<'NameNotNormalised'>
  export function getName(
    client: unknown,
    parameters: { readonly address: string },
  ): Promise<string | null>
  export type GetOwnerErrorType =
    | NamedError<'ReadFailed'>
    | NamedError<'NoOwner'>
  export function getOwner(
    client: unknown,
    parameters: { readonly name: string },
  ): Promise<string | null>
  export type GetResolverErrorType = Omit<Error, 'cause'> & {
    cause: NamedError<'ReadFailed'>
  }
  export function getResolver(
    client: unknown,
    parameters: { readonly name: string },
  ): Promise<string | null>
  export function getPrice(
    client: unknown,
    parameters: { readonly name: string },
  ): Promise<bigint>
}

declare module '@ensdomains/ensjs/subgraph' {
  export type GetSubnamesErrorType = Error & { name: 'SubgraphFailed' }
  export function getSubnames(
    client: unknown,
    parameters: { readonly name: string },
  ): Promise<ReadonlyArray<string>>
}

// One of our own modules handing an ENSjs function on under its own name.
declare module 'name-reads' {
  export { getName } from '@ensdomains/ensjs/public'
}

declare module 'viem/actions' {
  export type ReadContractErrorType = Error & { name: 'ContractReadFailed' }
  export function readContract(
    client: unknown,
    parameters: { readonly functionName: string },
  ): Promise<bigint>
}
