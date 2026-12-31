import { createMachine as defineMachine, setup as defineSetup } from 'xstate'

export const aliasedMachine = defineMachine({}) // expect: machine-file-name
export const aliasedSetupMachine = defineSetup({}).createMachine({}) // expect: machine-file-name
