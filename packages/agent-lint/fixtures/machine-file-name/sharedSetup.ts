import { setup } from './workflowSetup'
import type { AnyStateMachine } from 'xstate'

export const workflowMachine: AnyStateMachine = setup({}).createMachine({})
