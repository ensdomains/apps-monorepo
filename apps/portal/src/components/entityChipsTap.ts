import { match } from 'ts-pattern'

export interface EntityChipsTap {
  /** Pointer that pressed before this click; undefined for a keyboard click. */
  readonly pointerType: string | undefined
  readonly target: 'pill' | 'chip'
  readonly isOpen: boolean
}

interface EntityChipsTapResult {
  readonly isOpen: boolean
  /** The tap only toggled the chips, so the pill must not navigate. */
  readonly shouldBlockClick: boolean
}

/** Touch can't hover, so a tap on the pill toggles its chips instead of following it. */
export const resolveEntityChipsTap = ({
  pointerType,
  target,
  isOpen,
}: EntityChipsTap): EntityChipsTapResult =>
  match({ target, isTouch: pointerType === 'touch' })
    .with({ target: 'chip' }, () => ({
      isOpen: false,
      shouldBlockClick: false,
    }))
    .with({ isTouch: true }, () => ({
      isOpen: !isOpen,
      shouldBlockClick: true,
    }))
    .otherwise(() => ({ isOpen, shouldBlockClick: false }))
