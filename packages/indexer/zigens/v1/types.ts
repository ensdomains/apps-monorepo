import type { ResolverRecords } from '../records'
import type { AccountRef } from '../zigens.types'

export type V1Domain = Readonly<{
  id: string
  name: string | null
  isLegacy: boolean
  labelName: string | null
  labelhash: string | null
  /** The ENSv1 registry owner: the manager, or the NameWrapper when wrapped. */
  owner: AccountRef
  /** The BaseRegistrar token holder of a `.eth` 2LD. */
  registrant: AccountRef | null
  /** The NameWrapper token holder. */
  wrappedOwner: AccountRef | null
  resolver: Readonly<{ address: string }> | ResolverRecords | null
  resolvedAddress: AccountRef | null
  /** For a `.eth` 2LD, the lease plus the 90-day grace (subgraph semantics). */
  expiryDate: number | string | null
  createdAt: string
  registrationDate: number | null
  subdomainCount: number
  parent: Readonly<{ id: string; name: string | null }> | null
  registration: Readonly<{
    registrationDate: number | string
    /** The bare lease, without grace. */
    expiryDate: number | string
  }> | null
  wrappedDomain: Readonly<{ expiryDate: number | string; fuses: number }> | null
}>
