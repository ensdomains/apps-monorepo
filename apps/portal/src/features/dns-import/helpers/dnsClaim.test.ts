import { extendChainWithEns } from '@ensdomains/ensjs/chain'
import { dnsRegistrarClaimSnippet } from '@ensdomains/ensjs/contracts'
import {
  ContractFunctionExecutionError,
  ContractFunctionRevertedError,
  encodeErrorResult,
  type Hex,
  toHex,
  zeroAddress,
} from 'viem'
import { sepolia } from 'viem/chains'
import { packetToBytes } from 'viem/ens'
import { describe, expect, it } from 'vitest'
import {
  buildDnsClaim,
  getDnsClaimErrorMessage,
  isAlreadyImported,
  isOwnResolver,
  isUsableResolver,
  needsManagerSync,
} from './dnsClaim'

const FROM = '0x55e55C649895940826a852820d9e1A076Ec47b09'
const REGISTRAR = '0x1111111111111111111111111111111111111111'
const RESOLVER = '0x2222222222222222222222222222222222222222'

const revertWith = (data: Hex) =>
  new ContractFunctionExecutionError(
    new ContractFunctionRevertedError({
      abi: dnsRegistrarClaimSnippet,
      functionName: 'claim',
      data,
    }),
    { abi: dnsRegistrarClaimSnippet, args: [], functionName: 'claim' },
  )

describe('buildDnsClaim', () => {
  it('claims with the resolver and no subregistry', () => {
    const dnsImportData = [{ rrset: '0x0102', sig: '0x0304' } as const]
    const claim = buildDnsClaim({
      chain: extendChainWithEns(sepolia),
      registrarAddress: REGISTRAR,
      name: 'example.com',
      dnsImportData,
      from: FROM,
      resolverAddress: RESOLVER,
    })

    expect(claim.address).toBe(REGISTRAR)
    expect(claim.account.address).toBe(FROM)
    expect(claim.args).toEqual([
      toHex(packetToBytes('example.com')),
      zeroAddress,
      RESOLVER,
      dnsImportData,
    ])
  })
})

describe('isAlreadyImported', () => {
  const owner = { owner: FROM, registryAddress: REGISTRAR } as const

  it.each([
    [undefined, true, false],
    ['ENSv1', false, true],
    ['ENSv1', true, false],
    ['ENSv2', true, true],
  ] as const)(
    '%s with a v2 registrar %s: %s',
    (protocolVersion, hasV2, expected) => {
      expect(
        isAlreadyImported(
          protocolVersion && { ...owner, protocolVersion },
          hasV2,
        ),
      ).toBe(expected)
    },
  )
})

describe('isUsableResolver', () => {
  it.each([
    [RESOLVER, true],
    [zeroAddress, false],
    ['0x1234', false],
    ['', false],
  ])('%s: %s', (value, expected) => {
    expect(isUsableResolver(value)).toBe(expected)
  })
})

describe('getDnsClaimErrorMessage', () => {
  const abi = dnsRegistrarClaimSnippet
  const messages = [
    encodeErrorResult({ abi, errorName: 'StaleProof' }),
    encodeErrorResult({ abi, errorName: 'NoOwnerRecordFound' }),
    encodeErrorResult({ abi, errorName: 'MissingRegistry' }),
    encodeErrorResult({ abi, errorName: 'UnsupportedName', args: ['0x00'] }),
    encodeErrorResult({
      abi,
      errorName: 'PermissionDenied',
      args: [FROM, RESOLVER],
    }),
  ].map((data) => getDnsClaimErrorMessage(revertWith(data)))
  const unknown = getDnsClaimErrorMessage(new Error('fetch failed'))

  it('has its own message for each error of the registrar', () => {
    expect(new Set([...messages, unknown]).size).toBe(6)
  })

  it('uses the general message for a revert it does not know', () => {
    expect(getDnsClaimErrorMessage(revertWith('0xdeadbeef'))).toBe(unknown)
  })
})

describe('needsManagerSync', () => {
  const OTHER = '0x3333333333333333333333333333333333333333'

  it.each([
    ['a different v1 manager', OTHER, null, true],
    ['the DNS owner as v1 manager', FROM, null, false],
    ['no v1 manager', null, null, false],
    ['a custom resolver, which does not read v1', OTHER, RESOLVER, false],
  ] as const)('%s', (_, v1Owner, customResolver, expected) => {
    expect(needsManagerSync({ v1Owner, dnsOwner: FROM, customResolver })).toBe(
      expected,
    )
  })
})

describe('isOwnResolver', () => {
  it.each([
    ['another contract', '0x9F823e71024A295c2ab83972761158103562cEB5', true],
    ['the PublicResolver', '0xF29100983E058B709F3D539b0c765937B804AC15', false],
    ['an older one', '0x4976fb03C32e5B8cfe2b6cCB31c09Ba78EBaBa41', false],
    ['the default resolver', RESOLVER, false],
    ['no resolver', zeroAddress, false],
  ] as const)('%s: %s is %s', (_, resolver, expected) => {
    expect(
      isOwnResolver({ resolver, defaultResolver: RESOLVER, chainId: 1 }),
    ).toBe(expected)
  })
})
