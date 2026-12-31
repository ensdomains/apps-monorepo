// A function of the same name that builds no state machine.
const createMachine = (memorySize: number) => ({ memory: new Uint8Array(memorySize) })

export const defaultMachine = createMachine(1024)
