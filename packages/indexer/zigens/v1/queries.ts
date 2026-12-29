import { RESOLVER_RECORD_FIELDS } from '../queries'

const domainFields = (counts = false) => /* GraphQL */ `
  id
  name
  isLegacy
  labelName
  labelhash
  owner { id }
  registrant { id }
  wrappedOwner { id }
  resolver { ${counts ? RESOLVER_RECORD_FIELDS : 'address'} }
  resolvedAddress { id }
  expiryDate
  registrationDate
  createdAt
  subdomainCount
  parent { id name }
  registration { registrationDate expiryDate }
  wrappedDomain { expiryDate fuses }
`

const DOMAIN_FIELDS = domainFields()

export const DOMAIN_BY_ID = /* GraphQL */ `
  query DomainById($id: String!, $names: [String!]!) {
    domain(id: $id) { ${DOMAIN_FIELDS} }
    domains(first: 1, where: { name_in: $names, includeUnreachable: true, includeUnnormalized: true }) { ${DOMAIN_FIELDS} }
  }
`

export const DOMAINS_BY_NAMES = /* GraphQL */ `
  query DomainsByNames($names: [String!]!, $first: Int!) {
    domains(first: $first, where: { name_in: $names, includeUnreachable: true, includeUnnormalized: true }) { ${DOMAIN_FIELDS} }
  }
`

export const domainsQuery = (counts = false) => /* GraphQL */ `
  query Domains(
    $where: DomainFilter!
    $first: Int!
    $skip: Int!
    $orderBy: Domain_orderBy
    $orderDirection: OrderDirection
  ) {
    domains(
      where: $where
      first: $first
      skip: $skip
      orderBy: $orderBy
      orderDirection: $orderDirection
    ) { ${domainFields(counts)} }
  }
`

export const DOMAINS = domainsQuery()

export const SUBDOMAINS = /* GraphQL */ `
  query Subdomains($id: String!, $first: Int!, $skip: Int!) {
    domain(id: $id) {
      subdomains(first: $first, skip: $skip, orderBy: name, orderDirection: asc,
        where: { includeUnreachable: true, includeUnnormalized: true }
      ) { ${DOMAIN_FIELDS} }
    }
  }
`

/** The names currently pointing at a resolver contract. */
export const RESOLVER_BINDINGS = /* GraphQL */ `
  query ResolverBindings($address: String!, $first: Int!, $after: String) {
    domainConnection(
      where: { resolver: $address, includeUnnormalized: true }
      first: $first
      after: $after
      orderBy: name
      orderDirection: asc
    ) {
      pageInfo { hasNextPage endCursor }
      edges { cursor node {
        id name labelhash parent { name } owner { id } registrant { id } wrappedOwner { id } resolver { address }
      } }
    }
  }
`

/** Whether zigens v1 has ever seen a resolver contract. */
export const RESOLVER_EXISTS = /* GraphQL */ `
  query ResolverExists($address: String!) {
    resolvers(first: 1, where: { address: $address }) { id }
  }
`
