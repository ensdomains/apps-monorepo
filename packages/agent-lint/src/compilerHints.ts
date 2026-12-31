import type { Finding } from './types.ts'

/** What to write instead for one kind of compiler finding, by its TS codes. */
type CompilerHint = {
  readonly codes: ReadonlyArray<string>
  readonly hint: string
}

/**
 * Hints for the errors strict mode adds, one per kind; a possibly undefined
 * value has its own line in the report's footer. Errors that only say one
 * type is not assignable to another (as strictFunctionTypes and
 * strictBindCallApply give) name no kind, so they get no hint.
 */
export const COMPILER_HINTS: ReadonlyArray<CompilerHint> = [
  {
    codes: [
      'TS7005',
      'TS7006',
      'TS7008',
      'TS7010',
      'TS7011',
      'TS7018',
      'TS7019',
      'TS7022',
      'TS7023',
      'TS7024',
      'TS7031',
      'TS7032',
      'TS7033',
      'TS7034',
      'TS7051',
    ],
    hint: 'For an implicit `any` (TS7006, TS7005, TS7031 and the like), write the type: `(labels: ReadonlyArray<string>)`, `const rows: Row[] = []`, or a return type on the function.',
  },
  {
    codes: ['TS7015', 'TS7052', 'TS7053'],
    hint: 'For an index that gives an implicit `any` (TS7053 and the like), type the key as one the object has, for example `key: keyof typeof labels`, or keep the entries in a `Map`.',
  },
  {
    codes: ['TS7016'],
    hint: 'For a module without types (TS7016), add its types package or a typed declaration of what you use; do not declare the module as `any`.',
  },
  {
    codes: ['TS18047', 'TS18049', 'TS2531', 'TS2533'],
    hint: "For a possibly null value (TS18047, TS2531 and the like), check it first: `if (row === null) return`, or `row?.name ?? ''`.",
  },
  {
    codes: ['TS18046', 'TS2571'],
    hint: 'For a value of type `unknown` (TS18046, TS2571), such as a caught error, narrow it first: `error instanceof Error ? error.message : String(error)`.',
  },
  {
    codes: ['TS2564'],
    hint: 'For a property with no initializer (TS2564), give it a value where it is declared or in the constructor, or let its type include `undefined`.',
  },
  {
    codes: ['TS2683', 'TS7041'],
    hint: 'For an untyped `this` (TS2683, TS7041), use a `function` that declares it as the first parameter, `function format(this: Price) {...}`, since an arrow function cannot, or pass the value as an ordinary parameter.',
  },
]

/** The hints for the kinds of compiler finding the report holds, in the list's order. */
export const compilerHints = (
  findings: ReadonlyArray<Pick<Finding, 'tool' | 'rule'>>,
): ReadonlyArray<string> => {
  const codes = new Set(
    findings.filter((f) => f.tool === 'tsc').map((f) => f.rule),
  )
  return COMPILER_HINTS.filter((entry) =>
    entry.codes.some((code) => codes.has(code)),
  ).map((entry) => entry.hint)
}
