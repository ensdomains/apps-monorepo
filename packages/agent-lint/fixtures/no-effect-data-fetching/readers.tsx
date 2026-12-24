import React, { useEffect, useLayoutEffect, useState } from 'react'

declare const publicClient: {
  readContract: (args: object) => Promise<bigint>
  getBlockNumber: () => Promise<bigint>
  getTransaction: (args: object) => Promise<object>
}
declare const transactionManager: {
  getTransaction: (id: string) => { subscribe: (listener: () => void) => { unsubscribe: () => void } } | undefined
}
declare function readContract(config: object, args: object): Promise<bigint>
declare function getRecords(client: object, args: object): Promise<object>
declare const cache: object
declare function fetchProfile(name: string): Promise<object>
declare function getOwnerOf(name: string): Promise<string>
declare function startAnimation(): Promise<void>
declare const config: object
declare const queryClient: { invalidateQueries: (filters: object) => Promise<void> }
declare const ownerQuery: { refetch: () => Promise<unknown> }

export const ReactNamespace = () => {
  React.useEffect(() => { // expect: no-effect-data-fetching
    void fetch('/names')
  }, [])
  return <div />
}

export const LayoutEffect = () => {
  useLayoutEffect(() => { // expect: no-effect-data-fetching
    void window.fetch('/names')
  }, [])
  React.useLayoutEffect(() => { // expect: no-effect-data-fetching
    void globalThis.fetch('/names')
  }, [])
  return <div />
}

export const ClientReads = () => {
  const [price, setPrice] = useState<bigint>(0n)
  useEffect(() => { // expect: no-effect-data-fetching
    void publicClient.readContract({ functionName: 'price' }).then(setPrice)
  }, [])
  useEffect(() => { // expect: no-effect-data-fetching
    void readContract(config, { functionName: 'price' })
  }, [])
  useEffect(() => { // expect: no-effect-data-fetching
    void getRecords(publicClient, { name: 'nick.eth' })
  }, [])
  useEffect(() => { // expect: no-effect-data-fetching
    void publicClient.getTransaction({ hash: '0x01' })
  }, [])
  return <div>{price.toString()}</div>
}

export const ReaderIntoState = () => {
  const [profile, setProfile] = useState<object | null>(null)
  const [owner, setOwner] = useState('')
  useEffect(() => { // expect: no-effect-data-fetching
    fetchProfile('nick.eth').then((loaded) => setProfile(loaded))
  }, [])
  useEffect(() => { // expect: no-effect-data-fetching
    const load = async () => {
      const found = await getOwnerOf('nick.eth')
      setOwner(found)
    }
    void load()
  }, [])
  return <div>{owner}{JSON.stringify(profile)}</div>
}

export const ListenerCalledByTheEffect = () => {
  const [owner, setOwner] = useState('')
  useEffect(() => { // expect: no-effect-data-fetching
    const onFocus = () => {
      void getOwnerOf('nick.eth').then(setOwner)
    }
    onFocus()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [])
  useEffect(() => { // expect: no-effect-data-fetching
    void publicClient.getBlockNumber()
    window.addEventListener('focus', () => undefined)
  }, [])
  useEffect(() => { // expect: no-effect-data-fetching
    function onOnline() {
      void publicClient.getTransaction({ hash: '0x01' })
    }
    onOnline()
    window.addEventListener('online', onOnline)
    return () => window.removeEventListener('online', onOnline)
  }, [])
  return <div>{owner}</div>
}

export const ListenerOnly = () => {
  const [text, setText] = useState('')
  useEffect(() => { // expect: no-effect-data-fetching
    const onKeyDown = async () => {
      const found = await getOwnerOf('nick.eth')
      setText(found)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])
  useEffect(() => { // expect: no-effect-data-fetching
    window.addEventListener('focus', () => {
      void publicClient.getBlockNumber()
    })
  }, [])
  useEffect(() => { // expect: no-effect-data-fetching
    function onFocus() {
      void publicClient.getTransaction({ hash: '0x01' })
    }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [])
  return <div>{text}</div>
}

export const Passes = () => {
  const [phase, setPhase] = useState('waiting')
  const [text, setText] = useState('')
  // A call that is not named as a reader: an animation, then its phase.
  useEffect(() => {
    void startAnimation().then(() => setPhase('running'))
  }, [])
  // A browser API on navigator.
  useEffect(() => {
    void navigator.clipboard.readText().then(setText)
  }, [])
  // An ENS-like name whose first argument is no client.
  useEffect(() => {
    void getRecords(cache, { name: 'nick.eth' })
  }, [])
  // The transaction manager's own lookup of a transaction it holds, observed.
  useEffect(() => {
    const subscription = transactionManager.getTransaction('approve')?.subscribe(() => setPhase('settled'))
    return () => subscription?.unsubscribe()
  }, [])
  // Listeners that ask a query to fetch again, set state, log or change the page.
  useEffect(() => {
    const onFocus = () => {
      void queryClient.invalidateQueries({ queryKey: ['owner'] })
    }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [])
  useEffect(() => {
    window.addEventListener('online', () => {
      void ownerQuery.refetch()
    })
  }, [])
  useEffect(() => {
    window.addEventListener('keydown', (event) => {
      setText(event.key)
    })
  }, [])
  useEffect(() => {
    window.addEventListener('resize', () => {
      console.info('resized')
      document.title = String(window.innerWidth)
    })
  }, [])
  // A reader whose result never reaches state, and a timer.
  useEffect(() => {
    void fetchProfile('nick.eth').then(() => setTimeout(() => undefined, 10))
  }, [])
  return <div>{phase}{text}</div>
}
