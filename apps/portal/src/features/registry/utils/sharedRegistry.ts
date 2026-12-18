import { namehash } from 'viem'
import type { RegistryInfo } from '../hooks/useRegistry'

/** Whether bigname files the registry's labels under another name than this one. */
export const isSharedRegistry = (
  name: string,
  registry?: Readonly<Pick<RegistryInfo, 'name' | 'namehash'>> | null,
): boolean => Boolean(registry?.name) && registry?.namehash !== namehash(name)
