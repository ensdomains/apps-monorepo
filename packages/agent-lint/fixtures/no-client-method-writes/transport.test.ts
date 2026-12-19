// A test imports the write action to mock it.
import { writeContract } from '@wagmi/core'

declare const wallet: { writeContract(request: object): Promise<string> }

export const mocked = writeContract
export const sent = () => wallet.writeContract({})
