import { buildSchema, parse, validate } from 'graphql'
import { expect, it } from 'vitest'
import { HISTORY_CHILDREN } from './queries'

it('can read direct children on the narrower mainnet ENSv2 schema', () => {
  const schema = buildSchema(`
    type Query { domain(id: String!): Domain }
    type Domain {
      id: String!
      name: String
      subdomains(first: Int, skip: Int): [Domain!]!
    }
  `)
  expect(validate(schema, parse(HISTORY_CHILDREN))).toEqual([])
})
