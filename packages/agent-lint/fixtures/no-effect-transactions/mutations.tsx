import React, { useEffect, useLayoutEffect } from 'react'

declare function useMutation(options: object): {
  mutate: (variables: unknown) => void
  mutateAsync: (variables: unknown) => Promise<unknown>
  isPending: boolean
}
declare function writeContract(config: object): Promise<string>
declare const firstTx: { status: 'pending' | 'success' }
declare const config: object

export const MutateInEffect = () => {
  const registerMutation = useMutation({})
  useEffect(() => { // expect: no-effect-transactions
    if (firstTx.status === 'success') registerMutation.mutate({ step: 'second' })
  }, [registerMutation])
  useEffect(() => { // expect: no-effect-transactions
    if (firstTx.status === 'success') void registerMutation.mutateAsync({ step: 'second' })
  }, [registerMutation])
  return <div />
}

export const DestructuredMutate = () => {
  const { mutate, mutateAsync } = useMutation({})
  useEffect(() => { // expect: no-effect-transactions
    mutate({ step: 'second' })
  }, [mutate])
  useLayoutEffect(() => { // expect: no-effect-transactions
    void mutateAsync({ step: 'second' })
  }, [mutateAsync])
  return <div />
}

export const ReactNamespace = () => {
  React.useEffect(() => { // expect: no-effect-transactions
    void writeContract(config)
  }, [])
  return <div />
}

export const Passes = () => {
  const registerMutation = useMutation({})
  const onClick = () => {
    registerMutation.mutate({ step: 'first' })
  }
  useEffect(() => {
    document.title = registerMutation.isPending ? 'Registering' : 'Register'
  }, [registerMutation.isPending])
  return <button type="button" onClick={onClick} />
}
