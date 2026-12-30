import { connection as db } from '../../core/connection' // expect: no-getdatabase-in-routes

export const handler = () => db
