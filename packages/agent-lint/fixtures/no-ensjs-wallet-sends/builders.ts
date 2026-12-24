// Builders, call data and constants send nothing; other entry points are not wallet actions.
import { renewNameWriteParameters } from '@ensdomains/ensjs/wallet'
import { makeCreateSubnameFunctionData } from '@ensdomains/ensjs/wallet/v1'
import { linkToRecordWriteParameters, UNLINKED_RECORD_ID } from '@ensdomains/ensjs/wallet/v2'
import { getRecords } from '@ensdomains/ensjs/public'
import { setRecords } from './local-actions'

export const used = [renewNameWriteParameters, makeCreateSubnameFunctionData, linkToRecordWriteParameters, UNLINKED_RECORD_ID, getRecords, setRecords]
