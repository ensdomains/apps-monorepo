import { db } from '../../core/connection' // expect: no-getdatabase-in-routes
import { db as database } from '../../core/other' // expect: no-getdatabase-in-routes
import type { Database } from '../../core/database'
import { dbSchema } from '../../core/schema'

import { connection as db2 } from '../../core/connection'
export const handlers = [db, database, dbSchema, db2] as ReadonlyArray<Database | unknown>
