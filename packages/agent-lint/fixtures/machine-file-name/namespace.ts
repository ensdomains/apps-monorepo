import * as xstate from 'xstate'

export const namespaceMachine = xstate.createMachine({}) // expect: machine-file-name
export const namespaceSetupMachine = xstate.setup({}).createMachine({}) // expect: machine-file-name
