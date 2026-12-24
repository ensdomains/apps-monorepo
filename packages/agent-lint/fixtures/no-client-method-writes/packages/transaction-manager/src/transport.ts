// The transaction manager is where writes are sent.
import styled from 'styled-components' // expect: lint/style/noRestrictedImports
import { sendTransaction } from '@wagmi/core'

declare const wallet: { writeContract(request: object): Promise<string> }

export const send = () => wallet.writeContract({})
export const used = [styled, sendTransaction]
