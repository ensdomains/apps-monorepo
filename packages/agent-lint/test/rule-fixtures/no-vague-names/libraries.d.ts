// Stand-ins for libraries whose declarations name a callback's or a method's
// parameters, declared as their own modules so that the rule sees them where
// it sees the installed packages'.

declare module 'node:http' {
  export interface IncomingMessage {
    readonly url?: string
  }
  export interface ServerResponse {
    end(body: string): void
  }
  export type RequestListener = (
    req: IncomingMessage,
    res: ServerResponse,
  ) => void
  export function createServer(listener: RequestListener): unknown
}

declare module 'worker' {
  export interface Handler {
    fetch(req: Request, opts: { readonly cache: boolean }): Promise<Response>
  }
  export abstract class Entrypoint {
    fetch(req: Request): Promise<Response>
  }
}

declare module 'drizzle-orm' {
  export function desc(column: string): string
}

declare module 'hono' {
  export interface Context {
    readonly req: { readonly url: string }
  }
}

declare module 'ui-hooks' {
  export function useCallback<T extends (...args: never[]) => unknown>(
    callback: T,
    dependencies: ReadonlyArray<unknown>,
  ): T
}

declare module 'presets' {
  export const PRESETS: ReadonlyArray<number>
}

declare module 'api-worker' {
  export function client(callback: (message: string) => void): void
}

declare module 'router' {
  export type Handler = (
    req: Request,
    res: { send(body: string): void },
  ) => void
  export function get(path: string, handler: Handler): void
}
