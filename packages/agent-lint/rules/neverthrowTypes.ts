import type ts from 'typescript'

const RESULT_CLASSES: ReadonlySet<string> = new Set([
  'Ok',
  'Err',
  'ResultAsync',
])

/** A declaration in neverthrow's own installed files. */
export const isDeclaredInNeverthrow = (
  declaration: ts.Declaration | undefined,
): boolean =>
  declaration?.getSourceFile().fileName.includes('/neverthrow/') === true

/** True when the type is, or may be, a neverthrow Ok, Err or ResultAsync. */
export const isResultType = (type: ts.Type): boolean => {
  if (type.isUnion()) return type.types.some(isResultType)
  const symbol = type.getSymbol()
  return (
    symbol !== undefined &&
    RESULT_CLASSES.has(symbol.getName()) &&
    (symbol.getDeclarations() ?? []).some(isDeclaredInNeverthrow)
  )
}
