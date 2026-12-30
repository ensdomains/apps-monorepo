import { sendTransaction } from '@wagmi/core' // expect: lint/style/noRestrictedImports
import { writeContract } from 'viem/actions' // expect: lint/style/noRestrictedImports
import { useAccount, useReadContract, useWriteContract } from 'wagmi' // expect: lint/style/noRestrictedImports
import { getConnection, readContract } from 'wagmi/actions'

export const used = [sendTransaction, writeContract, useAccount, useReadContract, useWriteContract, getConnection, readContract]
