// A test imports useCapabilities to mock it.
import { useCapabilities } from 'wagmi'
import { getCapabilities } from 'viem/actions'

export const mocked = [useCapabilities, getCapabilities]
