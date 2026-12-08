import { getAddressRecord } from '@ens-apps/record-catalog'
import { getTextRecordDescriptor } from '@ens-apps/record-catalog/text'
import {
  coinNameToTypeMap,
  getCoderByCoinType,
} from '@ensdomains/address-encoder'
import {
  getCoderFromCoin,
  getProtocolType,
  isValidContentHash as isValidEncodedContentHash,
} from '@ensdomains/ensjs/utils'
import { fromThrowable } from 'neverthrow'
import { getAddress } from 'viem'
import { isOutOfRangeEvmCoinType } from '@/lib/utils'
import {
  type EditableRecord,
  getAddressRecordCoinType,
  getRecordId,
} from './editRecordUtils'

export interface ValidationError {
  recordId: string
  message: string
}

const LEGACY_URL_TEXT_RECORD_KEYS = new Set(['banner', 'cover'])

/**
 * Validates a URL string.
 * Accepts http://, https://, ipfs://, and ipns:// protocols.
 */
function isValidUrl(value: string): boolean {
  if (!value) return true // Empty is valid (means deletion)

  try {
    const url = new URL(value)
    return ['http:', 'https:', 'ipfs:', 'ipns:'].includes(url.protocol)
  } catch {
    return false
  }
}

/**
 * Validates an email address using a simple regex.
 */
function isValidEmail(value: string): boolean {
  if (!value) return true // Empty is valid (means deletion)

  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
  return emailRegex.test(value)
}

function validateTextRecord(key: string, value: string): string | null {
  const lookupKey = key.toLowerCase()
  const format = getTextRecordDescriptor(lookupKey)?.format
  const isUrlRecord =
    format === 'url' ||
    format === 'image-url' ||
    LEGACY_URL_TEXT_RECORD_KEYS.has(lookupKey)

  if (isUrlRecord && !isValidUrl(value)) {
    return 'Invalid URL format. Must start with http://, https://, ipfs://, or ipns://'
  }
  if (format === 'email' && !isValidEmail(value)) {
    return 'Invalid email address format'
  }
  return null
}

/**
 * Normalizes an ETH address to checksum format if possible.
 */
function normalizeCoinAddress(coinType: number, address: string): string {
  if (coinType === coinNameToTypeMap.eth) {
    try {
      return getAddress(address)
    } catch {
      return address
    }
  }
  return address
}

// ensjs encodes the write with its own copy, which still codes coins 3.0.0 removed.
const getCoder = (coinType: number) =>
  fromThrowable(
    () => getCoderByCoinType(coinType),
    (error) => error,
  )().orElse((error) =>
    fromThrowable(
      () => getCoderFromCoin(coinType),
      () => error,
    )(),
  )

const toAddressErrorMessage = (e: unknown): string => {
  if (typeof e === 'string') return e
  if (e instanceof Error) {
    // Clean up common error messages
    if (e.message.includes('Invalid checksum'))
      return 'Invalid address checksum'
    if (e.message.includes('Invalid address')) return 'Invalid address format'
    return e.message
  }
  return 'Invalid address format'
}

/**
 * Validates a cryptocurrency address for a coin type using the address-encoder
 * library. Returns an error message if invalid, or null if valid.
 */
function validateCryptoAddress(
  coinType: number,
  address: string,
): string | null {
  if (!address) return null // Empty is valid (means deletion)

  const normalizedAddress = normalizeCoinAddress(coinType, address)
  return getCoder(coinType)
    .andThen((coder) =>
      fromThrowable(
        () => coder.decode(normalizedAddress),
        (error) => error,
      )(),
    )
    .match(() => null, toAddressErrorMessage)
}

/** A coin picked from the catalog keeps its exact coin type; its name may be shared, as with Sepolia chains. */
const isCatalogCoinName = (coinType: number, key: string): boolean =>
  getAddressRecord(coinType)?.name === key

/**
 * Validates an address record. Rejects an out-of-range EVM coin type before it
 * aliases the chain it wraps (WEB-1447).
 */
function validateAddressRecord(
  record: Extract<EditableRecord, { type: 'address' }>,
): string | null {
  const { id: coinType, key, value } = record
  if ((record.isNew || !key.trim()) && !isCatalogCoinName(coinType, key)) {
    const selectedCoinType = getAddressRecordCoinType(key)
    if (selectedCoinType.isErr()) return selectedCoinType.error.message
    if (selectedCoinType.value !== coinType)
      return 'Coin does not match record coin type.'
  }
  if (!value.trim()) return null

  if (isOutOfRangeEvmCoinType(coinType)) {
    return `Invalid coin type ${coinType}`
  }

  const error = validateCryptoAddress(coinType, value)
  return error ? `Invalid ${key.toUpperCase()} address: ${error}` : null
}

/**
 * Validates a contentHash value per ENSIP-7.
 * Uses ensjs's getProtocolType for protocol validation, which supports:
 * ipfs://, ipns://, bzz://, onion://, onion3://, sia://, ar://, arweave://,
 * and /ipfs/..., /ipns/... path formats.
 * Also accepts raw hex (0x...).
 */
function isValidContentHash(value: string): boolean {
  if (!value) return true // Empty is valid (means deletion)

  // Validate raw hex via ensjs (checks for valid multicodec prefix, not just any hex)
  if (value.startsWith('0x')) {
    try {
      return isValidEncodedContentHash(value)
    } catch {
      return false
    }
  }

  // Use ensjs's protocol matching (supports all ENSIP-7 protocols)
  const result = getProtocolType(value)
  return result !== null && result.decoded.length > 0
}

/**
 * Validates an ABI value - must be a valid JSON array.
 * Returns a specific error message if invalid, or null if valid.
 */
function validateAbi(value: string): string | null {
  if (!value) return null

  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    return 'Invalid JSON format. ABI must be a valid JSON array.'
  }

  if (!Array.isArray(parsed)) {
    return 'ABI must be a JSON array (starting with [ and ending with ]).'
  }

  return null
}

/**
 * Validates a single record and returns an error message if invalid.
 *
 * @param record - The record to validate
 * @returns An error message if invalid, null if valid
 */
export function validateRecord(record: EditableRecord): string | null {
  const { type, value } = record

  // Skip validation for deleted records
  if (record.isDeleted) return null

  if (type === 'address') return validateAddressRecord(record)

  // Empty values are always valid (they represent deletion)
  if (!value || value.trim() === '') return null

  if (type === 'text') return validateTextRecord(record.key, value)

  if (type === 'contentHash') {
    if (!isValidContentHash(value)) {
      return 'Invalid content hash. Supported protocols: ipfs://, ipns://, bzz://, onion://, onion3://, sia://, ar://'
    }
  }

  if (type === 'abi') {
    const abiError = validateAbi(value)
    if (abiError) return abiError
  }

  return null
}

/**
 * Validates all records and returns an array of validation errors.
 *
 * @param records - The records to validate
 * @returns Array of validation errors (empty if all valid)
 */
export function validateRecords(records: EditableRecord[]): ValidationError[] {
  const errors: ValidationError[] = []

  for (const record of records) {
    // Only validate edited or new records
    if (!record.isEdited && !record.isNew) continue

    const error = validateRecord(record)
    if (error) {
      // Reuse getRecordId so validation ids and edit/delete ids cannot drift.
      errors.push({ recordId: getRecordId(record), message: error })
    }
  }

  return errors
}

/**
 * Gets a validation error for a specific record by ID.
 *
 * @param errors - Array of validation errors
 * @param recordId - The record ID to find
 * @returns The error message or undefined if no error
 */
export function getRecordError(
  errors: ValidationError[],
  recordId: string,
): string | undefined {
  return errors.find((e) => e.recordId === recordId)?.message
}
