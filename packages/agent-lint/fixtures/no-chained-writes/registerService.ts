declare const transactionManager: { startTransaction: (intent: unknown) => Promise<string> }

// A service outside components and use* hooks: the step runner's own steps.
export const runSteps = async () => {
  await transactionManager.startTransaction({ kind: 'commit' })
  await transactionManager.startTransaction({ kind: 'register' })
}
