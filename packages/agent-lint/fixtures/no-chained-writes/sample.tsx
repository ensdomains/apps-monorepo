declare const transactionManager: { startTransaction: (intent: unknown) => Promise<string> }
declare function useMutation(options: object): { mutate: (variables: unknown, options?: object) => void }
declare function useWriteContract(): { writeContractAsync: (args: unknown) => Promise<string> }
declare function startTransaction(intent: unknown): Promise<string>
declare function waitForReceipt(hash: string): Promise<void>
declare const isApproved: boolean
declare const steps: ReadonlyArray<string>

export const TwoStartsInOneHandler = () => {
  const onClick = async () => {
    const approval = await transactionManager.startTransaction({ kind: 'approve' })
    await waitForReceipt(approval)
    await transactionManager.startTransaction({ kind: 'register' }) // expect: no-chained-writes
  }
  return <button type="button" onClick={onClick} />
}

export const SecondStartInsideABlock = () => {
  const { writeContractAsync } = useWriteContract()
  const onClick = async () => {
    await writeContractAsync({ functionName: 'approve' })
    if (isApproved) {
      await writeContractAsync({ functionName: 'register' }) // expect: no-chained-writes
    }
  }
  return <button type="button" onClick={onClick} />
}

export const FirstStartInABlockThatMayGoOn = () => {
  const onClick = async () => {
    if (isApproved) {
      await startTransaction({ kind: 'approve' })
      if (steps.length === 0) return
    }
    await startTransaction({ kind: 'register' }) // expect: no-chained-writes
  }
  return <button type="button" onClick={onClick} />
}

export const StartInOnSuccess = () => {
  const approveMutation = useMutation({
    mutationFn: () => startTransaction({ kind: 'approve' }),
    onSuccess: () => {
      void startTransaction({ kind: 'register' }) // expect: no-chained-writes
    },
  })
  const onClick = () => {
    approveMutation.mutate(undefined, {
      onSuccess() {
        void transactionManager.startTransaction({ kind: 'register' }) // expect: no-chained-writes
      },
    })
  }
  return <button type="button" onClick={onClick} />
}

export const Passes = () => {
  // One start per handler.
  const onApprove = () => {
    void transactionManager.startTransaction({ kind: 'approve' })
  }
  const onRegister = () => {
    void transactionManager.startTransaction({ kind: 'register' })
  }
  // One start or the other, never both.
  const onSubmit = () => {
    if (isApproved) {
      void startTransaction({ kind: 'register' })
    } else {
      void startTransaction({ kind: 'approve' })
    }
  }
  // A first start in a block or case that then leaves the function, or in a
  // return: one start per call.
  const onStart = () => {
    if (!isApproved) {
      void startTransaction({ kind: 'approve' })
      return
    }
    void startTransaction({ kind: 'register' })
  }
  const onStep = (step: string) => {
    switch (step) {
      case 'approve':
        void startTransaction({ kind: 'approve' })
        return
    }
    void startTransaction({ kind: 'register' })
  }
  const onRetry = () => {
    if (!isApproved) return startTransaction({ kind: 'approve' })
    return startTransaction({ kind: 'register' })
  }
  // A start inside a nested callback belongs to that callback.
  const onEach = () => {
    for (const step of steps) {
      void Promise.resolve(step).then((kind) => startTransaction({ kind }))
    }
  }
  // Settling after success without a new write.
  const mutation = useMutation({
    mutationFn: () => startTransaction({ kind: 'set' }),
    onSuccess: () => undefined,
  })
  return (
    <div>
      <button type="button" onClick={onApprove} />
      <button type="button" onClick={onRegister} />
      <button type="button" onClick={onSubmit} />
      <button type="button" onClick={onEach} />
      <button type="button" onClick={onStart} />
      <button type="button" onClick={() => onStep('approve')} />
      <button type="button" onClick={onRetry} />
      <button type="button" onClick={() => mutation.mutate(undefined)} />
    </div>
  )
}
