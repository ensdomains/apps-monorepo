declare const pgTable: (name: string, columns: object) => unknown
export const sessions = pgTable('sessions', {}) // expect: tables-with-relations
export const attempts = pgTable('attempts', {}) // expect: tables-with-relations
