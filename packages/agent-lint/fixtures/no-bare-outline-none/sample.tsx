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
