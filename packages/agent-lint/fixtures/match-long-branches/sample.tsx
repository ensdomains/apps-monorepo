type Status = 'idle' | 'loading' | 'success' | 'error'
declare const status: Status
declare const other: Status
declare const show: (text: string) => void

export const describe = () => {
  if (status === 'idle') { // expect: match-long-branches
    show('idle')
  } else if (status === 'loading') {
    show('loading')
  } else {
    show('done')
  }
  if (status === 'idle') show('a') // expect: match-long-branches
  else if (status === 'loading') show('b')
  else if (status === 'success') show('c')
  if (status === 'idle') {
    show('a')
  } else if (other === 'loading') {
    show('b')
  } else {
    show('c')
  }
  if (status === 'idle') {
    show('a')
  } else if (status === 'loading') {
    show('b')
  }
  if (status === 'idle') {
    show('a')
  } else if (status === 'loading') {
    show('b')
  } else if (other === 'error') {
    show('c')
  }
}

export const View = () => (
  <div> {/* expect: match-long-branches */}
    <p>Status</p>
    {status === 'idle' && <span>Idle</span>}
    {status === 'loading' && <span>Loading</span>}
    {status === 'error' && <span>Error</span>}
  </div>
)

export const Fragment = () => (
  <> {/* expect: match-long-branches */}
    {status === 'idle' && <span>Idle</span>}
    {status === 'loading' && <span>Loading</span>}
    {status === 'error' && <span>Error</span>}
  </>
)

export const Two = () => (
  <div>
    {status === 'idle' && <span>Idle</span>}
    {status === 'loading' && <span>Loading</span>}
  </div>
)

export const Mixed = () => (
  <div>
    {status === 'idle' && <span>Idle</span>}
    {other === 'loading' && <span>Loading</span>}
    {status === 'error' && <span>Error</span>}
  </div>
)
