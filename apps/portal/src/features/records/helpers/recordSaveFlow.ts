import {
  type EditableRecord,
  type EditableTypes,
  getRecordId,
  hasDisallowedChanges,
} from '@/utils/records/editRecordUtils'
import { validateRecords } from '@/utils/records/validateRecord'
import {
  type PreparedRecordImage,
  submitStagedRecordImages,
} from './recordImageUpload'
import type { SaveRecordsTransactionParameters } from './saveRecords'

export type RecordSaveDraft = Readonly<
  Pick<SaveRecordsTransactionParameters, 'originalRecords' | 'pendingChanges'>
>

const hasMissingOriginal = ({
  originalRecords,
  pendingChanges,
}: RecordSaveDraft) => {
  const ids = new Set(originalRecords.map(getRecordId))
  return [
    ...pendingChanges.editedValues.keys(),
    ...pendingChanges.deletedIds,
  ].some((id) => ids.has(id) === false)
}

export const getRecordSaveEligibility = ({
  draft,
  records,
  editableTypes,
  changesCount,
}: {
  readonly draft?: RecordSaveDraft
  readonly records: EditableRecord[]
  readonly editableTypes: EditableTypes
  readonly changesCount: number
}) => {
  const validationErrors = validateRecords(records)
  const missingOriginal = draft && hasMissingOriginal(draft)
  const hasPermissionChanges = hasDisallowedChanges(records, editableTypes)

  return {
    missingOriginal,
    validationErrors,
    hasDisallowedChanges: hasPermissionChanges,
    canSave:
      changesCount > 0 &&
      missingOriginal !== true &&
      validationErrors.length === 0 &&
      !hasPermissionChanges,
  }
}

type CurrentRecordSaveDraft = RecordSaveDraft & {
  readonly canSave: boolean
  readonly pendingImages: readonly PreparedRecordImage[]
}

export const isCurrentSavableDraft = (
  draft: RecordSaveDraft,
  current: CurrentRecordSaveDraft,
) =>
  current.canSave &&
  current.originalRecords === draft.originalRecords &&
  current.pendingChanges === draft.pendingChanges

export const canSubmitRecordSave = ({
  reviewId,
  activeReviewId,
  isWalletCurrent,
  draft,
  current,
}: {
  readonly reviewId: string
  readonly activeReviewId: string | undefined
  readonly isWalletCurrent: boolean
  readonly draft: RecordSaveDraft
  readonly current: CurrentRecordSaveDraft
}) =>
  reviewId === activeReviewId &&
  isWalletCurrent &&
  isCurrentSavableDraft(draft, current) &&
  current.pendingImages.length === 0

export const uploadImagesBeforeSaveReview = async ({
  uploads,
  submit,
  onUploaded,
  assertCurrent,
  openReview,
}: {
  readonly uploads: readonly PreparedRecordImage[]
  readonly submit: (upload: PreparedRecordImage) => Promise<void>
  readonly onUploaded: (upload: PreparedRecordImage) => void
  readonly assertCurrent: () => void
  readonly openReview: () => void
}) => {
  await submitStagedRecordImages({ uploads, submit, onUploaded, assertCurrent })
  assertCurrent()
  openReview()
}
