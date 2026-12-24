declare function setup(implementations: object): { createMachine: (config: object) => unknown }

export const checkoutMachine = setup({}).createMachine({})
