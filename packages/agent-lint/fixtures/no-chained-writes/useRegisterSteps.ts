declare const transactionManager: { startTransaction: (intent: unknown) => Promise<string> }

export const useRegisterSteps = () => {
  const run = async () => {
    await transactionManager.startTransaction({ kind: 'commit' })
    await transactionManager.startTransaction({ kind: 'register' }) // expect: no-chained-writes
  }
  return { run }
}
