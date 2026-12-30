// Stand-ins for the libraries whose calls reject, declared as their own
// modules so that the rule sees their declarations where it sees the
// installed packages'.

declare module 'viem' {
  export interface PublicClient {
    readContract(parameters: { readonly functionName: string }): Promise<bigint>
  }
  export function encodeFunctionData(parameters: {
    readonly functionName: string
  }): string
}

declare module 'viem/actions' {
  export function getBlock(
    client: import('viem').PublicClient,
    parameters: { readonly blockNumber: bigint },
  ): Promise<{ readonly timestamp: bigint }>
}

declare module '@ensdomains/ensjs/public' {
  export function getName(
    client: import('viem').PublicClient,
    parameters: { readonly address: string },
  ): Promise<{ readonly name: string } | null>
}

declare module 'drizzle-orm' {
  export interface Query<T> extends PromiseLike<T> {
    where(condition: string): Query<T>
  }
  export interface Database {
    select(): { from(table: string): Query<ReadonlyArray<unknown>> }
  }
}

declare module 'hono' {
  export interface Context {
    readonly var: { readonly db: import('drizzle-orm').Database }
    readonly req: { json<T>(): Promise<T> }
  }
  export class Hono {
    get(path: string, handler: (context: Context) => unknown): Hono
  }
}

declare module '@wagmi/core' {
  export interface Config {
    readonly chains: ReadonlyArray<unknown>
  }
  export function writeContract(
    config: Config,
    parameters: { readonly functionName: string },
  ): Promise<`0x${string}`>
}
