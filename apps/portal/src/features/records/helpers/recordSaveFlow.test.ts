import { describe, expect, it, vi } from 'vitest'
import {
  ALL_EDITABLE_TYPES,
  NO_EDITABLE_TYPES,
} from '@/utils/records/editRecordUtils'
import {
  getRecordSaveEligibility,
  uploadImagesBeforeSaveReview,
} from './recordSaveFlow'

describe('getRecordSaveEligibility', () => {
  it.each(['edit', 'delete'])(
    'blocks the whole save when a refresh hides a pending %s',
    (kind) => {
      const visible = { type: 'text', key: 'name', value: 'Alice' } as const
      const editedValues = new Map([['text-name', 'Bob']])
      const deletedIds = new Set<string>()
      if (kind === 'edit') editedValues.set('text-custom', 'new')
      else deletedIds.add('text-custom')
      const input = {
        records: [{ ...visible, value: 'Bob', isEdited: true }],
        editableTypes: ALL_EDITABLE_TYPES,
        changesCount: 2,
        draft: {
          originalRecords: [visible],
          pendingChanges: { newRecords: [], editedValues, deletedIds },
        },
      }
      expect(getRecordSaveEligibility(input).canSave).toBe(false)
      expect(
        getRecordSaveEligibility({
          ...input,
          draft: {
            ...input.draft,
            originalRecords: [visible, { ...visible, key: 'custom' }],
          },
        }).canSave,
      ).toBe(true)
    },
  )
  it('blocks a valid pending record the wallet can no longer edit', () => {
    expect(
      getRecordSaveEligibility({
        records: [
          {
            type: 'text',
            key: 'email',
            value: 'test@example.com',
            isNew: true,
          },
        ],
        editableTypes: NO_EDITABLE_TYPES,
        changesCount: 1,
      }),
    ).toEqual({
      validationErrors: [],
      hasDisallowedChanges: true,
      canSave: false,
    })
  })
})

describe('uploadImagesBeforeSaveReview', () => {
  it('validates the save again when control returns from the upload batch', async () => {
    const controller = new AbortController()
    const openReview = vi.fn()
    const review = uploadImagesBeforeSaveReview({
      uploads: [],
      submit: async () => {},
      onUploaded: () => {},
      assertCurrent: () => controller.signal.throwIfAborted(),
      openReview,
    })

    controller.abort()

    await expect(review).rejects.toMatchObject({ name: 'AbortError' })
    expect(openReview).not.toHaveBeenCalled()
  })
})
