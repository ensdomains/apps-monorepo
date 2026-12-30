import { useMutation, useQuery } from '@tanstack/react-query'
import React, { type RefObject, useEffect, useRef, useState } from 'react'

declare const save: () => Promise<void>
declare const toast: (text: string) => void

export const Dialog = ({ onClose }: { readonly onClose: () => void }) => {
  const mutation = useMutation({ mutationFn: save })
  const query = useQuery({ queryKey: ['x'], queryFn: save })
  useEffect(() => { // expect: no-effect-on-mutation-state
    if (mutation.isSuccess) onClose()
  }, [mutation.isSuccess, onClose])
  React.useEffect(() => { // expect: no-effect-on-mutation-state
    if (mutation.error) toast('Could not save')
  }, [mutation.error])
  useEffect(() => {
    if (query.data) onClose()
  }, [query.data, onClose])
  useEffect(() => {
    if (mutation.isPending) toast('Saving')
  }, [mutation.isPending])
  return <button type="button" onClick={() => mutation.mutate()}>Save</button>
}

export const Form = ({ onDone }: { readonly onDone: () => void }) => {
  const { mutate, isSuccess, data } = useMutation({ mutationFn: save })
  useEffect(() => { // expect: no-effect-on-mutation-state
    if (isSuccess) onDone()
  }, [isSuccess, onDone])
  useEffect(() => {
    void save().then((data) => toast(String(data)))
  }, [])
  return <button type="button" onClick={() => mutate()}>{String(data)}</button>
}

export const Failing = () => {
  const { mutate, isError } = useMutation({ mutationFn: save })
  useEffect(() => { // expect: no-effect-on-mutation-state
    if (isError) toast('Could not save')
  }, [isError])
  return <button type="button" onClick={() => mutate()}>Send</button>
}

export const Elsewhere = ({ isSuccess }: { readonly isSuccess: boolean }) => {
  const { mutate } = useMutation({ mutationFn: save })
  useEffect(() => {
    if (isSuccess) toast('done')
  }, [isSuccess])
  return <button type="button" onClick={() => mutate()}>Go</button>
}

export const Typed = ({ onClose }: { readonly onClose: () => void }) => {
  const typed = useMutation<void, Error>({ mutationFn: save })
  useEffect(() => { // expect: no-effect-on-mutation-state
    if (typed.isSuccess) onClose()
  }, [typed.isSuccess, onClose])
  return <button type="button" onClick={() => typed.mutate()}>Save</button>
}

export const FocusError = () => {
  const mutation = useMutation({ mutationFn: save })
  const alertRef = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    if (mutation.error !== null) alertRef.current?.focus()
  }, [mutation.error])
  return <p ref={alertRef}>{mutation.error?.message}</p>
}

export const ScrollToSaved = ({ shown }: { readonly shown: string }) => {
  const mutation = useMutation({ mutationFn: save })
  const rowRef = useRef<HTMLLIElement>(null)
  useEffect(() => {
    if (!mutation.isSuccess) return undefined
    const frame = requestAnimationFrame(() => rowRef.current?.scrollIntoView({ block: 'nearest' }))
    return () => cancelAnimationFrame(frame)
  }, [mutation.isSuccess, shown])
  return <li ref={rowRef}>{shown}</li>
}

export const FocusAndState = () => {
  const mutation = useMutation({ mutationFn: save })
  const alertRef = useRef<HTMLParagraphElement>(null)
  const [isShown, setShown] = useState(false)
  useEffect(() => { // expect: no-effect-on-mutation-state
    if (mutation.isError) {
      alertRef.current?.focus()
      setShown(true)
    }
  }, [mutation.isError])
  return isShown ? <p ref={alertRef}>failed</p> : null
}

export const FocusPassedRef = ({ alertRef }: { readonly alertRef: RefObject<HTMLParagraphElement | null> }) => {
  const mutation = useMutation({ mutationFn: save })
  useEffect(() => {
    if (mutation.isError) alertRef.current?.focus()
  }, [mutation.isError, alertRef])
  return <button type="button" onClick={() => mutation.mutate()}>Save</button>
}

export const FocusNamedNode = () => {
  const mutation = useMutation({ mutationFn: save })
  const alertRef = useRef<HTMLParagraphElement>(null)
  useEffect(() => { // expect: no-effect-on-mutation-state
    const alert = alertRef.current
    if (mutation.isError) alert?.focus()
  }, [mutation.isError])
  return <p ref={alertRef}>failed</p>
}

export const SubmitOnSave = () => {
  const mutation = useMutation({ mutationFn: save })
  const formRef = useRef<HTMLFormElement>(null)
  useEffect(() => { // expect: no-effect-on-mutation-state
    if (mutation.isSuccess) formRef.current?.requestSubmit()
  }, [mutation.isSuccess])
  useEffect(() => { // expect: no-effect-on-mutation-state
    if (mutation.isError) formRef.current?.click()
  }, [mutation.isError])
  return <form ref={formRef} />
}
