import React, { useEffect } from 'react'
declare const load: () => Promise<number>
declare const show: (value: number) => void
declare const ref: { readonly current: HTMLElement | null }
export const Then = () => {
  useEffect(() => { // expect: effect-in-named-hook
    void load().then(show)
  }, [])
  return null
}
export const CatchOnly = () => {
  useEffect(() => { // expect: effect-in-named-hook
    load().catch(() => undefined)
  }, [])
  return null
}
export const AsyncCallback = () => {
  useEffect(async () => { // expect: effect-in-named-hook
    show(1)
  }, [])
  return null
}
export const IfElse = ({ open }: { readonly open: boolean }) => {
  useEffect(() => { // expect: effect-in-named-hook
    if (!ref.current) return
    if (open) {
      ref.current.focus()
    } else {
      ref.current.blur()
    }
  }, [open])
  return null
}
export const TwoBranches = ({ open, wide }: { readonly open: boolean; readonly wide: boolean }) => {
  useEffect(() => { // expect: effect-in-named-hook
    if (!ref.current) return
    if (open) ref.current.focus()
    if (wide) ref.current.scrollIntoView()
  }, [open, wide])
  return null
}
export const Switch = ({ mode }: { readonly mode: number }) => {
  useEffect(() => { // expect: effect-in-named-hook
    switch (mode) {
      case 1:
        show(mode)
    }
  }, [mode])
  return null
}
export const Namespaced = () => {
  React.useEffect(() => { // expect: effect-in-named-hook
    void load().then(show)
  }, [])
  return null
}
export const NamespacedLong = () => {
  React.useEffect(() => { // expect: effect-in-named-hook
    const a = 1
    const b = 2
    const c = 3
    const d = 4
    const e = 5
    console.log(a, b, c, d, e)
  }, [])
  return null
}
export const GuardThenOneBranch = ({ open }: { readonly open: boolean }) => {
  useEffect(() => {
    if (!ref.current) return
    if (open) ref.current.focus()
  }, [open])
  return null
}
export const TwoGuards = () => {
  React.useEffect(() => {
    if (!ref.current) return
    if (ref.current.hidden) {
      return
    }
    ref.current.focus()
  }, [])
  return null
}
export const useLoadOnMount = () => {
  useEffect(() => {
    void load().then(show)
  }, [])
}
export function useBranching(open: boolean) {
  React.useEffect(() => {
    if (open) show(1)
    else show(0)
  }, [open])
}
