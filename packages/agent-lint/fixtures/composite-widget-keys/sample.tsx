declare const onArrow: (event: unknown) => void
declare const rest: Record<string, unknown>
declare const listRef: { readonly current: HTMLDivElement | null }

export const Listbox = () => (
  <div role="listbox" tabIndex={0}> {/* expect: composite-widget-keys */}
    <div role="option" aria-selected="true">One</div>
  </div>
)
export const Tabs = () => <div role='tablist' tabIndex="0" /> // expect: composite-widget-keys
export const Menu = () => <ul role={'menu'} tabIndex={0} /> // expect: composite-widget-keys

export const Handled = () => <div role="listbox" tabIndex={0} onKeyDown={onArrow} />
export const HandledAbove = () => (
  <div onKeyDown={onArrow}>
    <div role="radiogroup" tabIndex={0} />
  </div>
)
export const Spread = () => <div role="tree" tabIndex={0} {...rest} />
export const NotFocusable = () => <div role="tablist" aria-label="Views" />
export const Programmatic = () => <div role="menu" tabIndex={-1} />
export const Item = () => <div role="menuitem" tabIndex={0} />
export const WithRef = () => <div ref={listRef} role="listbox" tabIndex={0} />
