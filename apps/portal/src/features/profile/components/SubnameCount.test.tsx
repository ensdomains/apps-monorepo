import { render, screen } from '@testing-library/react'
import type { ComponentType } from 'react'
import { type Address, namehash, zeroAddress } from 'viem'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestWrapper } from '@/test-utils'
import type { ProtocolVersion } from '@/utils/types'
import { SubnameCount } from './SubnameCount'

const NAME = 'salmon.eth'
const SUBREGISTRY: Address = '0xb56eeea0afcebfea3e740ce71830381382a4f032'

vi.mock('@tanstack/react-router', () => ({
  createLink:
    (Component: ComponentType<Record<string, unknown>>) =>
    ({ to: _to, params: _params, ...props }: Record<string, unknown>) => (
      <Component {...props} />
    ),
}))

/** Every read the card made, in order. */
let reads: string[] = []

/** The name's registries, subregistry first; `null` fails the read. */
let registries: readonly Address[] | null = [SUBREGISTRY]
vi.mock('@/features/registry/hooks/useNameRegistryDiscovery', () => ({
  getNameRegistriesQueryOptions: () => ({
    queryKey: ['nameRegistries', NAME],
    queryFn: () => {
      reads.push('registries')
      return registries ?? Promise.reject(new Error('rpc down'))
    },
  }),
}))

/** The name bigname files the subregistry's labels under; `null` fails the read. */
let registryServes: string | null = NAME
vi.mock('@/features/registry/hooks/useRegistry', () => ({
  getRegistryInfoQueryOptions: ({
    address,
  }: {
    readonly address: Address
  }) => ({
    queryKey: ['registryInfo', address],
    queryFn: () => {
      reads.push('registry')
      return registryServes === null
        ? Promise.reject(new Error('bigname down'))
        : {
            address,
            name: registryServes,
            namehash: namehash(registryServes),
            labelCount: 7,
          }
    },
  }),
}))

vi.mock('../hooks/useSubnames', () => ({
  getSubnamesCountQueryOptions: (params: Record<string, unknown>) => ({
    queryKey: ['subnamesCount', params],
    queryFn: () => {
      reads.push('count by name')
      return 4
    },
  }),
}))

const renderCard = (protocolVersion: ProtocolVersion) =>
  render(<SubnameCount name={NAME} protocolVersion={protocolVersion} />, {
    wrapper: createTestWrapper(),
  })

beforeEach(() => {
  reads = []
  registries = [SUBREGISTRY]
  registryServes = NAME
})

describe('SubnameCount', () => {
  it.each<[string, ProtocolVersion, () => void, string, readonly string[]]>([
    ['an ENSv1 name', 'ENSv1', () => {}, '4', ['count by name']],
    [
      'an ENSv2 name with no subregistry',
      'ENSv2',
      () => {
        registries = [zeroAddress]
      },
      '4',
      ['registries', 'count by name'],
    ],
    [
      'an ENSv2 name with a registry filed under it',
      'ENSv2',
      () => {},
      '4',
      ['registries', 'registry', 'count by name'],
    ],
    [
      'an ENSv2 name sharing a registry filed under another name',
      'ENSv2',
      () => {
        registryServes = 'anchovy.eth'
      },
      '7',
      ['registries', 'registry'],
    ],
  ])('counts %s', async (_, protocolVersion, setUp, count, expectedReads) => {
    setUp()
    renderCard(protocolVersion)

    expect(await screen.findByText(count)).toBeInTheDocument()
    expect(reads).toEqual(expectedReads)
  })

  it.each([
    [
      'its registries',
      () => {
        registries = null
      },
    ],
    [
      'its registry',
      () => {
        registryServes = null
      },
    ],
  ])(
    'says it failed, rather than counting by name, when reading %s fails',
    async (_, fail) => {
      fail()
      renderCard('ENSv2')

      expect(
        await screen.findByText('Failed to load subnames'),
      ).toBeInTheDocument()
      expect(reads).not.toContain('count by name')
    },
  )
})
