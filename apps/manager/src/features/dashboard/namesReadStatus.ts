/** Whether a dashboard names read has its final total, and whether to warn about grace names. */
export const toNamesReadStatus = ({
  isScanComplete,
  isResolvingAddresses,
  isGraceSuccess,
  isGraceError,
  isSubnamesOnly,
}: {
  /** Every address's names have been read to the end. */
  readonly isScanComplete: boolean
  /** The smart account's address is not known yet, so its names are missing. */
  readonly isResolvingAddresses: boolean
  readonly isGraceSuccess: boolean
  readonly isGraceError: boolean
  readonly isSubnamesOnly: boolean
}): { readonly isComplete: boolean; readonly isGraceError: boolean } => ({
  // Names in grace are second-level, so a subnames list never waits on them.
  isComplete:
    isScanComplete &&
    !isResolvingAddresses &&
    (isSubnamesOnly || isGraceSuccess),
  isGraceError: !isSubnamesOnly && isGraceError,
})

/**
 * A filter chip's count, or `undefined` while it is unknown. With
 * `requiresComplete` off, the indexer's total is used before the scan ends,
 * but never before every address is known.
 */
export const toChipCount = (
  names: {
    readonly total: number
    readonly isPending: boolean
    readonly isError: boolean
    readonly isComplete: boolean
    readonly isResolvingAddresses: boolean
  },
  requiresComplete = true,
): number | undefined =>
  names.isPending ||
  names.isError ||
  names.isResolvingAddresses ||
  (requiresComplete && !names.isComplete)
    ? undefined
    : names.total
