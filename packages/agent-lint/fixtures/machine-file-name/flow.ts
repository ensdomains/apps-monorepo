declare function setup(implementations: object): { createMachine: (config: object) => unknown }
declare function createMachine(config: object): unknown
declare const machineSetup: { createMachine: (config: object) => unknown }
declare const settings: number

// Exported machines in a file not named *.machine.ts.
export const chainedMachine = setup({}).createMachine({}) // expect: machine-file-name
export const bareMachine = createMachine({}) // expect: machine-file-name
export const sharedSetupMachine = machineSetup.createMachine({ // expect: machine-file-name
  id: 'shared',
})
export const typedMachine = createMachine<{ count: number }>({}) // expect: machine-file-name
export const retries = settings, secondMachine = createMachine({}) // expect: machine-file-name

// Kept private to the file, built inside a function, or not a machine at all.
const privateMachine = setup({}).createMachine({})
export const buildMachine = () => createMachine({})
export function machineFor(id: string) {
  const inner = createMachine({ id })
  return inner
}
export const fromInnerScope = (() => {
  const hidden = createMachine({})
  return hidden
})()
export const machineConfig = { id: 'config', initial: 'idle' }
export { privateMachine }
