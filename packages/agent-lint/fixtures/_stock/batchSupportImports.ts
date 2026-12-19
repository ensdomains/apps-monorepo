import { useCapabilities, useConnection } from 'wagmi' // expect: lint/style/noRestrictedImports
import { useCapabilities as useWalletCapabilities } from 'wagmi' // expect: lint/style/noRestrictedImports
import { getCapabilities, getCallsStatus } from 'viem/actions' // expect: lint/style/noRestrictedImports
import { getCapabilities as getExperimentalCapabilities } from 'viem/experimental' // expect: lint/style/noRestrictedImports
import { getCapabilities as getCoreCapabilities } from '@wagmi/core' // expect: lint/style/noRestrictedImports
import { getCapabilities as getCoreActionCapabilities } from '@wagmi/core/actions' // expect: lint/style/noRestrictedImports
import { getCapabilities as getActionCapabilities, readContract } from 'wagmi/actions' // expect: lint/style/noRestrictedImports
import { getCapabilitiesQueryOptions } from 'wagmi/query' // expect: lint/style/noRestrictedImports
import { getCapabilitiesQueryOptions as coreCapabilitiesQuery } from '@wagmi/core/query' // expect: lint/style/noRestrictedImports
import { useWriteContract } from 'wagmi' // expect: lint/style/noRestrictedImports
import { getCapabilitiesQueryKey } from 'wagmi/query'
import type { GetCapabilitiesReturnType } from 'viem'
import { getAtomicBatchSupport, useAtomicBatchSupport } from '@ens-apps/transaction-manager'

export type Capabilities = GetCapabilitiesReturnType
export const used = [
  useCapabilities,
  useConnection,
  useWalletCapabilities,
  getCapabilities,
  getCallsStatus,
  getExperimentalCapabilities,
  getCoreCapabilities,
  getCoreActionCapabilities,
  getActionCapabilities,
  readContract,
  getCapabilitiesQueryOptions,
  coreCapabilitiesQuery,
  useWriteContract,
  getCapabilitiesQueryKey,
  getAtomicBatchSupport,
  useAtomicBatchSupport,
]
