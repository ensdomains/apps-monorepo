const DOMAIN_FIELDS = /* GraphQL */ `
  id
  name
  isLegacy
  labelName
  labelhash
  owner { id }
  registrant { id }
  wrappedOwner { id }
  resolver { address }
  resolvedAddress { id }
  expiryDate
  registrationDate
  createdAt
  subdomainCount
  parent { id name }
  registration { registrationDate expiryDate }
  wrappedDomain { expiryDate fuses }
`

export const DOMAINS_BY_NAMES = /* GraphQL */ `
  query DomainsByNames($names: [String!]!, $first: Int!) {
    domains(first: $first, where: { name_in: $names, includeUnreachable: true, includeUnnormalized: true }) { ${DOMAIN_FIELDS} }
  }
`

export const DOMAINS = /* GraphQL */ `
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
    ) { ${DOMAIN_FIELDS} }
  }
`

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
  query ResolverBindings($address: String!, $first: Int!, $skip: Int!) {
    resolvers(
      where: { address: $address }
      first: $first
      skip: $skip
      orderBy: id
    ) {
      domain {
        id
        name
        owner { id }
        registrant { id }
        wrappedOwner { id }
        resolver { address }
      }
    }
  }
`

/** Whether zigens v1 has ever seen a resolver contract. */
export const RESOLVER_EXISTS = /* GraphQL */ `
  query ResolverExists($address: String!) {
    resolvers(first: 1, where: { address: $address }) { id }
  }
`
