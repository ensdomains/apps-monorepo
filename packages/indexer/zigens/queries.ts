// zigens GraphQL: lists hide unreachable and non-normalized rows by default; connections page by Relay cursor.

const domainFields = (resolverFields: string) => /* GraphQL */ `
  id
  name
  labelName
  labelhash
  normalizedName
  protocol
  owner { id }
  registrant { id }
  resolver { ${resolverFields} }
  resolvedAddress { id }
  subregistry { address }
  expiryDate
  registrationDate
  createdAt
  isReachable
  isMigrated
  tokenId
  subdomainCount
  roleHolderCount
  parent { subregistry { address } }
`

const DOMAIN_FIELDS = domainFields('address')

export const RESOLVER_RECORD_FIELDS = /* GraphQL */ `
  address
  texts
  dataKeys
  interfaces { interfaceId }
  coinTypes
  contentHash
  abis
`

const PAGE_FIELDS = /* GraphQL */ `
  pageInfo { hasNextPage endCursor }
  totalCount
`

export const DOMAIN_BY_ID = /* GraphQL */ `
  query DomainById($id: String!, $names: [String!]!) {
    domain(id: $id) { ${DOMAIN_FIELDS} }
    domains(first: 1, where: { name_in: $names, includeUnreachable: true, includeUnnormalized: true }) { ${DOMAIN_FIELDS} }
  }
`

export const DOMAINS_BY_NAMES = /* GraphQL */ `
  query DomainsByNames($names: [String!]!, $first: Int!) {
    domains(
      first: $first
      where: { name_in: $names, includeUnreachable: true, includeUnnormalized: true }
    ) { ${DOMAIN_FIELDS} }
  }
`

export const domainConnectionQuery = (counts = false) => /* GraphQL */ `
  query DomainConnection(
    $where: DomainFilter!
    $first: Int!
    $after: String
    $orderBy: Domain_orderBy
    $orderDirection: OrderDirection
  ) {
    domainConnection(
      where: $where
      first: $first
      after: $after
      orderBy: $orderBy
      orderDirection: $orderDirection
    ) {
      ${PAGE_FIELDS}
      edges { cursor node { ${counts ? domainFields(RESOLVER_RECORD_FIELDS) : DOMAIN_FIELDS} } }
    }
  }
`

export const DOMAIN_CONNECTION = domainConnectionQuery()

const ROLE_FIELDS = /* GraphQL */ `
  id
  resource
  account
  contractAddress
  roleBitmap
  permissions
  blockNumber
  transactionHash
  timestamp
  name
`

export const ROLE_CONNECTION = /* GraphQL */ `
  query RoleConnection(
    $first: Int!
    $after: String
    $account: String
    $contract: String
    $resource: String
  ) {
    roleConnection(
      first: $first
      after: $after
      account: $account
      contract: $contract
      resource: $resource
      protocol: "v2"
    ) {
      ${PAGE_FIELDS}
      edges { cursor node { ${ROLE_FIELDS} } }
    }
  }
`

export const RESOLVER_ROLES = /* GraphQL */ `
  query ResolverRoles($first: Int!, $after: String, $contract: String!) {
    resolver(id: $contract) {
      namedResources { protocol resource recordKind recordKey coinType }
    }
    roleConnection(first: $first, after: $after, contract: $contract, protocol: "v2") {
      ${PAGE_FIELDS}
      edges { cursor node { ${ROLE_FIELDS} } }
    }
  }
`

export const REGISTRY = /* GraphQL */ `
  query Registry($address: String!, $first: Int!, $after: String) {
    registry(address: $address) {
      address
      name
      namehash
      parentRegistry
      createdBlock
      createdAt
      labelCount
      referencedByCount
      referencedByConnection(first: $first, after: $after) {
        ${PAGE_FIELDS}
        edges { cursor node { id name normalizedName } }
      }
    }
  }
`

export const REGISTRY_LABELS = /* GraphQL */ `
  query RegistryLabels(
    $address: String!
    $where: DomainFilter
    $first: Int!
    $after: String
    $orderBy: Domain_orderBy
    $orderDirection: OrderDirection
  ) {
    registry(address: $address) {
      labelConnection(
        where: $where
        first: $first
        after: $after
        orderBy: $orderBy
        orderDirection: $orderDirection
      ) {
        ${PAGE_FIELDS}
        edges { cursor node { ${DOMAIN_FIELDS} } }
      }
    }
  }
`

const resolverDomainFields = `protocol owner { id } resolver { ${RESOLVER_RECORD_FIELDS} }`

// Keep the plural lookup for unreachable domains hidden by domain(id:).
const resolverOfName = (encoded: boolean) => /* GraphQL */ `
  query ResolverOfName($names: [String!]!${encoded ? ', $id: String!' : ''}) {
    ${encoded ? `domain(id: $id) { ${resolverDomainFields} }` : ''}
    domains(
      first: 5
      where: { name_in: $names, includeUnreachable: true, includeUnnormalized: true }
    ) {
      ${resolverDomainFields}
    }
  }
`

export const RESOLVER_OF_NAME = resolverOfName(false)
export const RESOLVER_OF_NODE = resolverOfName(true)

/** One name's records at one resolver contract. */
export const RESOLVER_AT = /* GraphQL */ `
  query ResolverAt($address: String!, $node: String!, $protocol: String!) {
    resolvers(first: 1, where: { address: $address, namehash: $node, protocol: $protocol }) {
      ${RESOLVER_RECORD_FIELDS}
    }
  }
`

/** Resolver.domain is canonical per contract, not the domain of each binding. */
export const RESOLVER_BINDINGS = /* GraphQL */ `
  query ResolverBindings($address: String!, $first: Int!, $after: String) {
    domainConnection(where: { resolver: $address }, first: $first, after: $after, orderBy: name, orderDirection: asc) {
      pageInfo { hasNextPage endCursor }
      edges { cursor node { id name protocol owner { id } } }
    }
  }
`

export const RESOLVER_LINKS = /* GraphQL */ `
  query ResolverLinks($address: String!, $first: Int!, $skip: Int!) {
    resolvers(
      where: { address: $address, protocol: "v2" }
      first: $first
      skip: $skip
    ) {
      linkedNames { name namehash recordId }
    }
  }
`

/** The name a versioned token id belongs to. */
export const DOMAIN_BY_TOKEN = /* GraphQL */ `
  query DomainByToken($tokenId: String!) {
    domains(
      first: 1
      where: { tokenId: $tokenId, includeUnreachable: true, includeUnnormalized: true }
    ) { id registrationDate }
  }
`

export const HISTORY_CHILDREN = /* GraphQL */ `
  query HistoryChildren($id: String!, $first: Int!) {
    domain(id: $id) {
      subdomains(first: $first) { id name }
    }
  }
`

/** Look up distinct EAC emitters together, including those with no remaining role holders. */
export const roleEmitters = (addresses: readonly string[]) => {
  const keys = addresses.map((_, index) => `r${index}`)
  return {
    query: `query RoleEmitters(${keys.map((key) => `$${key}: String!`).join(', ')}) {
      ${keys.map((key) => `${key}: registry(address: $${key}) { address }`).join('\n')}
    }`,
    variables: Object.fromEntries(
      keys.map((key, index) => [key, addresses[index]]),
    ),
  }
}

const EVENT_FIELDS = /* GraphQL */ `
  id
  type
  blockNumber
  transactionHash
  timestamp
  contractAddress
  name
  namehash
  domain { id name tokenId registrationDate }
  data
`

export const EVENT_CONNECTION = /* GraphQL */ `
  query EventConnection(
    $where: EventFilter!
    $first: Int!
    $after: String
    $orderDirection: OrderDirection
  ) {
    eventConnection(
      where: $where
      first: $first
      after: $after
      orderBy: blockNumber
      orderDirection: $orderDirection
    ) {
      ${PAGE_FIELDS}
      edges { cursor node { ${EVENT_FIELDS} } }
    }
  }
`

export const META = /* GraphQL */ `
  query Meta {
    _meta { block { number } hasIndexingErrors }
  }
`

/** What zigens has seen of a resolver; it answers `resolver(id)` for any address, used or not. */
export const RESOLVER_ACTIVITY = /* GraphQL */ `
  query ResolverActivity($address: String!) {
    resolver(id: $address) {
      roleHolderCount
      events(first: 1) { id }
    }
    resolvers(first: 1, where: { address: $address, protocol: "v2" }) { id }
  }
`
