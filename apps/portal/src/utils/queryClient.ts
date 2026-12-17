import { QueryClient } from '@tanstack/react-query'

const DEFAULT_STALE_TIME = 1000 * 60 * 60

type Cached<T> = { readonly state: { readonly data: T | undefined } }

export const partialDataStaleTime = ({ state }: Cached<object | null>) =>
  state.data && 'isPartial' in state.data && state.data.isPartial
    ? 0
    : DEFAULT_STALE_TIME

export const partialPagesStaleTime = ({
  state,
}: Cached<{ readonly pages: readonly { readonly isPartial?: boolean }[] }>) =>
  state.data?.pages.some((page) => page.isPartial) ? 0 : DEFAULT_STALE_TIME

export const missingDataStaleTime = ({ state }: Cached<unknown>) =>
  state.data === null ? 0 : DEFAULT_STALE_TIME

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: DEFAULT_STALE_TIME,
      retry: false,
    },
  },
})
