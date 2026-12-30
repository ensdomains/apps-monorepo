import { parse as valibotParse, object, string } from 'valibot'
import { parseAsync } from 'valibot' // expect: no-throwing-parse
declare const fromSync: <T>(run: () => T, onError: (error: unknown) => Error) => unknown

const EventSchema = object({ id: string() })

// A parse imported by name and used only inside fromSync is lifted into a Result: it passes.
export const lifted = (body: unknown) =>
  fromSync(
    () => valibotParse(EventSchema, body),
    () => new Error('invalid event'),
  )

// The same name used once outside the lift throws there: its import is reported.
export const liftedOnce = (body: unknown) =>
  fromSync(
    () => parseAsync(EventSchema, body),
    () => new Error('invalid event'),
  )
export const thrown = (body: unknown) => parseAsync(EventSchema, body)
