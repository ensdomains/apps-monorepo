import React, { useState } from 'react'

declare const save: () => Promise<void>
declare const load: () => Promise<string>

export const Saver = () => {
  const [isSaving, setIsSaving] = useState(false)
  const onSave = async () => {
    setIsSaving(true) // expect: no-manual-loading-flag
    await save()
    setIsSaving(false)
  }
  return <button type="button" disabled={isSaving} onClick={onSave} />
}

export const Guarded = () => {
  const [isChecking, setIsChecking] = useState(false)
  const check = async () => {
    setIsChecking(true) // expect: no-manual-loading-flag
    try {
      await save()
    } finally {
      setIsChecking(false)
    }
  }
  return <button type="button" disabled={isChecking} onClick={check} />
}

declare const account: {
  readonly prepareTransaction: (input: { readonly calls: readonly unknown[] }) => Promise<string>
}

export const Preparer = () => {
  const [isPreparing, setIsPreparing] = useState(false)
  const prepare = async () => {
    setIsPreparing(true) // expect: no-manual-loading-flag
    await account.prepareTransaction({ calls: [] })
    setIsPreparing(false)
  }
  return <button type="button" disabled={isPreparing} onClick={prepare} />
}

export const Chained = () => {
  const [busy, setBusy] = useState(false)
  const run = () => {
    setBusy(true) // expect: no-manual-loading-flag
    load().finally(() => setBusy(false))
  }
  return <button type="button" disabled={busy} onClick={run} />
}

export const Fetcher = () => {
  const [isLoading, setIsLoading] = useState(true) // expect: no-manual-loading-flag
  const [value, setValue] = useState('')
  React.useEffect(() => {
    load().then((text) => {
      setValue(text)
      setIsLoading(false)
    })
  }, [])
  return isLoading ? null : <p>{value}</p>
}

export const Typed = () => {
  const [fetchError, setFetchError] = React.useState<Error | null>(null) // expect: no-manual-loading-flag
  const run = async () => {
    const text = await load()
    setFetchError(text === '' ? new Error('empty') : null)
  }
  return <button type="button" title={fetchError?.message} onClick={run} />
}

// A dialog opened by a click and closed by another handler sets no loading flag.
export const Dialog = () => {
  const [open, setOpen] = useState(false)
  const close = async () => {
    await save()
    setOpen(false)
  }
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} />
      {open ? <button type="button" onClick={close} /> : null}
    </>
  )
}

// A copied flag shown for a moment after a copy is not a loading flag: it is set after the await.
export const Copy = () => {
  const [copied, setCopied] = useState(false)
  const copy = () => {
    navigator.clipboard.writeText('text').then(() => {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    })
  }
  return <button type="button" aria-pressed={copied} onClick={copy} />
}

// The same flag set after the await, for a moment, is feedback, not a loading flag.
export const CopyAfterAwait = () => {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    await navigator.clipboard.writeText('text')
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1500)
  }
  return <button type="button" aria-pressed={copied} onClick={copy} />
}

// Image load state, set by the element's own events, involves no async work.
export const Picture = () => {
  const [isLoading, setIsLoading] = useState(true)
  return <img alt="" src="/a.png" data-loading={isLoading} onLoad={() => setIsLoading(false)} />
}

// An image's load state beside an unrelated awaited handler: the flag's own setter runs in no async code.
export const PictureWithCopy = () => {
  const [isLoading, setIsLoading] = useState(true)
  const copy = async () => {
    await navigator.clipboard.writeText('text')
  }
  return (
    <button type="button" onClick={copy}>
      <img alt="" src="/a.png" data-loading={isLoading} onLoad={() => setIsLoading(false)} />
    </button>
  )
}

// An animation timed by an awaited timer waits for no request.
export const Shake = () => {
  const [isShaking, setIsShaking] = useState(false)
  const shake = async () => {
    setIsShaking(true)
    await new Promise((resolve) => window.setTimeout(resolve, 300))
    setIsShaking(false)
  }
  return <button type="button" data-shaking={isShaking} onClick={shake} />
}

declare const sleep: (milliseconds: number) => Promise<void>

export const Pulse = () => {
  const [isPulsing, setIsPulsing] = useState(false)
  const pulse = async () => {
    setIsPulsing(true)
    await sleep(300)
    setIsPulsing(false)
  }
  return <button type="button" data-pulsing={isPulsing} onClick={pulse} />
}

declare const cropImage: (file: Blob) => Promise<Blob>

// Cropping an image in the browser is local work, not a request.
export const Cropper = ({ file }: { readonly file: Blob }) => {
  const [isCropping, setIsCropping] = useState(false)
  const crop = async () => {
    setIsCropping(true)
    try {
      await cropImage(file)
    } finally {
      setIsCropping(false)
    }
  }
  return <button type="button" disabled={isCropping} onClick={crop} />
}
