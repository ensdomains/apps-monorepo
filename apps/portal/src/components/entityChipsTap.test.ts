import { describe, expect, it } from 'vitest'
import { type EntityChipsTap, resolveEntityChipsTap } from './entityChipsTap'

describe('resolveEntityChipsTap', () => {
  it.each<[string, EntityChipsTap, ReturnType<typeof resolveEntityChipsTap>]>([
    [
      'a tap on the pill opens the chips',
      { pointerType: 'touch', target: 'pill', isOpen: false },
      { isOpen: true, shouldBlockClick: true },
    ],
    [
      'a second tap on the pill closes them',
      { pointerType: 'touch', target: 'pill', isOpen: true },
      { isOpen: false, shouldBlockClick: true },
    ],
    [
      'a tap on a chip runs it and closes them',
      { pointerType: 'touch', target: 'chip', isOpen: true },
      { isOpen: false, shouldBlockClick: false },
    ],
    [
      'a mouse click on the pill navigates',
      { pointerType: 'mouse', target: 'pill', isOpen: false },
      { isOpen: false, shouldBlockClick: false },
    ],
    [
      'a keyboard click on the pill navigates',
      { pointerType: undefined, target: 'pill', isOpen: false },
      { isOpen: false, shouldBlockClick: false },
    ],
  ])('%s', (_, tap, expected) => {
    expect(resolveEntityChipsTap(tap)).toEqual(expected)
  })
})
