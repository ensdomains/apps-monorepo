declare const cn: (...classes: ReadonlyArray<string>) => string
declare const cva: (base: string, config?: object) => () => string
declare const clsx: (...classes: ReadonlyArray<string>) => string
declare const tw: (...classes: ReadonlyArray<string>) => string
declare const twm: (...classes: ReadonlyArray<string>) => string
export const Bare = () => <button type="button" className="outline-none" /> // expect: no-bare-outline-none
export const Paired = () => <button type="button" className="outline-none focus-visible:ring-2" />
export const Siblings = () => <input className={cn('outline-none', 'focus-visible:ring-2')} />
export const Within = () => <input className="outline-none focus-within:border-primary" />
export const Variant = () => <input className="focus:outline-none" /> // expect: no-bare-outline-none
export const ruleId = 'plugin/no-bare-outline-none'
export const bareInCn = cn('outline-none') // expect: no-bare-outline-none
export const pairedInCn = cn('outline-none', 'focus-visible:ring-2')
export const bareInCva = cva('outline-none', {}) // expect: no-bare-outline-none
export const pairedInCva = cva('outline-none focus-visible:ring-2', {})
// Every call that takes classes is read, whichever helper it is.
export const inClsx = clsx('outline-none') // expect: no-bare-outline-none
export const inTw = tw('outline-none') // expect: no-bare-outline-none
export const inTwm = twm('outline-none') // expect: no-bare-outline-none
export const pairedInTw = tw('outline-none', 'focus-visible:ring-2')
// Any variant chain before outline-none is read.
export const FocusVisibleOnly = () => <div tabIndex={0} className="p-2 focus-visible:outline-none" /> // expect: no-bare-outline-none
export const GroupHover = () => <a href="/" className="group-hover:outline-0" /> // expect: no-bare-outline-none
export const PeerFocus = () => <input className="peer-focus:outline-none" /> // expect: no-bare-outline-none
export const FocusWithinInCn = cn('focus-within:outline-none') // expect: no-bare-outline-none
export const FocusVisibleWithRing = () => <div tabIndex={0} className="focus-visible:outline-none focus-visible:ring-2" />
// A component's own classes may hold the ring, so its focus-visible: form is left alone.
declare const Button: (props: { readonly className?: string; readonly style?: object }) => null
export const OnComponent = () => <Button className="flex focus-visible:outline-none" />
export const OtherVariantOnComponent = () => <Button className="max-md:outline-none" />
export const BareOnComponent = () => <Button className="outline-none" /> // expect: no-bare-outline-none
// A style prop that removes the outline is read with its element's className.
export const StyleNone = () => <button type="button" style={{ outline: 'none' }} /> // expect: no-bare-outline-none
export const StyleZero = () => <input style={{ color: 'red', outline: 0 }} /> // expect: no-bare-outline-none
export const StyleOutlineStyle = () => <input style={{ outlineStyle: "none" }} /> // expect: no-bare-outline-none
export const StyleWithRing = () => <input style={{ outline: 'none' }} className="focus-visible:ring-2" />
export const StyleOther = () => <input style={{ outline: '2px solid red', outlineOffset: 0 }} />
