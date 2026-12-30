// The transaction manager is where batch support is read.
import { getCapabilities } from 'viem/actions'
import { useCapabilities } from 'wagmi'

export const used = [getCapabilities, useCapabilities]
