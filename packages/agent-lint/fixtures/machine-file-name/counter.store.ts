declare function createStore(config: object): unknown

export const counterStore = createStore({ context: { count: 0 }, on: {} })
