import { createStore } from '@xstate/store'

export const counterStore = createStore({ context: { count: 0 }, on: {} })
