declare const pgTable: (name: string, columns: object) => unknown
declare const relations: (table: unknown, build: () => object) => unknown
export const sessions = pgTable('sessions', {})
export const sessionsRelations = relations(sessions, () => ({}))
