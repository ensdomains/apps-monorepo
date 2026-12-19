import * as v from 'valibot'
import { object, parse, safeParse, string } from 'valibot' // expect: no-throwing-parse
import { parseAsync as parseLater } from 'valibot' // expect: no-throwing-parse
import { assert } from 'valibot' // expect: no-throwing-parse
import { parser } from 'valibot' // expect: no-throwing-parse
import { parserAsync } from 'valibot' // expect: no-throwing-parse
import { parse as parseUrl } from './url'

const EventSchema = object({ id: string() })

export const asserted = (body: unknown) => {
  v.assert(EventSchema, body) // expect: no-throwing-parse
  return body
}

export const parseEvent = v.parser(EventSchema) // expect: no-throwing-parse
export const parseEventLater = v.parserAsync(EventSchema) // expect: no-throwing-parse
export const checked = (body: unknown) => v.is(EventSchema, body)
export const named = [parse, parseLater, assert, parser, parserAsync, parseUrl, safeParse]
