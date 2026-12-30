import { join } from 'node:path'
import { RuleTester } from '@typescript-eslint/rule-tester'
import { afterAll, describe, it } from 'vitest'
import { noChainedMutationWrites } from '../../rules/noChainedMutationWrites.ts'

// RuleTester takes the test runner's hooks through static fields.
RuleTester.afterAll = afterAll
RuleTester.describe = describe
RuleTester.it = it
RuleTester.itOnly = it.only

const ruleTester = new RuleTester({
  languageOptions: {
    parserOptions: {
      projectService: true,
      tsconfigRootDir: join(import.meta.dirname, '..', 'rule-fixtures'),
    },
  },
})

const library = `
type Mutation = { mutate(variables?: unknown, options?: object): void; mutateAsync(variables?: unknown): Promise<string> }
declare function useMutation(options: object): Mutation
declare const transactionManager: { startTransaction(intent: unknown): Promise<string> }
declare function startTransaction(intent: unknown): Promise<string>
declare function readContract(args: unknown): Promise<bigint>
declare function remoteWrite(): Promise<string>
declare const isApproved: boolean
const sendApproval = () => transactionManager.startTransaction({ kind: 'approve' })
const sendRegistration = () => sendApproval()
const readPrice = () => readContract({ functionName: 'price' })
`

const twoWrites = `
  const approve = useMutation({ mutationFn: () => transactionManager.startTransaction({ kind: 'approve' }) })
  const register = useMutation({ mutationFn: sendRegistration })
`

const component = (body: string): string =>
  `${library}
export const Steps = () => {
${twoWrites}
${body}
  return null
}`

const chained = { messageId: 'chained' } as const

ruleTester.run('no-chained-mutation-writes', noChainedMutationWrites, {
  valid: [
    // No await between the two mutations.
    component(
      '  const onClick = () => { approve.mutate(); register.mutate() }',
    ),
    // The first mutation reads, it does not write.
    `${library}
    export const useSteps = () => {
      const price = useMutation({ mutationFn: readPrice })
      const register = useMutation({ mutationFn: sendRegistration })
      return async () => { await price.mutateAsync(); register.mutate() }
    }`,
    // A mutation function that cannot be followed does not write.
    `${library}
    export const useSteps = () => {
      const remote = useMutation({ mutationFn: remoteWrite })
      const register = useMutation({ mutationFn: sendRegistration })
      return async () => { await remote.mutateAsync(); register.mutate() }
    }`,
    // One of two, by branch.
    component(`  const onClick = async () => {
    if (isApproved) { await register.mutateAsync() } else { await approve.mutateAsync() }
  }`),
    // A first write in a block that then leaves the function.
    component(`  const onClick = async () => {
    if (!isApproved) { await approve.mutateAsync(); return }
    register.mutate()
  }`),
    // One mutation on two paths of a function, each awaited once.
    component(`  const onImport = async () => { const first = await approve.mutateAsync(); return first }
  const onRetry = async () => { const again = await approve.mutateAsync(); return again }`),
    // A write inside a nested callback belongs to the callback.
    component(`  const onClick = async () => {
    await approve.mutateAsync()
    return () => register.mutate()
  }`),
    // An awaited mutate call is no awaited write: mutate returns nothing.
    component(
      '  const onClick = async () => { await approve.mutate(); register.mutate() }',
    ),
    // A start after a start is the plugin's.
    component(`  const onClick = async () => {
    await startTransaction({ kind: 'approve' })
    await approve.mutateAsync()
    await startTransaction({ kind: 'register' })
  }`),
    // onSuccess of a mutation that does not write.
    `${library}
    export const useSteps = () => {
      const register = useMutation({ mutationFn: sendRegistration })
      return useMutation({ mutationFn: readPrice, onSuccess: () => register.mutate() })
    }`,
    // onError is not a settled success.
    component(
      '  const onClick = () => approve.mutate(undefined, { onError: () => register.mutate() })',
    ),
  ],
  invalid: [
    {
      code: component(
        '  const onClick = async () => { await approve.mutateAsync(); register.mutate() }',
      ),
      errors: [chained],
    },
    {
      // Destructured, and a start after the awaited mutation.
      code: `${library}
      export const useSteps = () => {
        const { mutateAsync: approveAsync } = useMutation({ mutationFn: sendApproval })
        return async () => {
          const hash = await approveAsync()
          if (hash.length > 0) await transactionManager.startTransaction({ kind: 'register', hash })
        }
      }`,
      errors: [chained],
    },
    {
      // A first write in a block that may go on.
      code: component(`  const onClick = async () => {
    if (isApproved) {
      await approve.mutateAsync()
      if (!isApproved) return
    }
    register.mutate()
  }`),
      errors: [chained],
    },
    {
      code: component(
        '  const onClick = () => approve.mutate(undefined, { onSuccess: () => register.mutate() })',
      ),
      errors: [chained],
    },
    {
      code: component(
        '  const onClick = () => approve.mutate(undefined, { onSettled() { register.mutate() } })',
      ),
      errors: [chained],
    },
    {
      // In useMutation's own options, and from our own hook in the same file.
      code: `${library}
      const useRegister = () => {
        const mutation = useMutation({ mutationFn: sendRegistration })
        return mutation
      }
      export const useSteps = () => {
        const register = useRegister()
        return useMutation({ mutationFn: sendApproval, onSuccess: () => { register.mutate() } })
      }`,
      errors: [chained],
    },
    {
      // Each write after an awaited mutation in a try.
      code: component(`  const onClick = async () => {
    try { await approve.mutateAsync() } catch { return }
    await register.mutateAsync()
    await register.mutateAsync()
  }`),
      errors: [chained, chained],
    },
    {
      // The mutation in onSuccess is reported; the start after it is the plugin's.
      code: component(`  const confirm = useMutation({
    mutationFn: sendApproval,
    onSuccess: async () => {
      await register.mutateAsync()
      await startTransaction({ kind: 'set' })
    },
  })`),
      errors: [{ ...chained, line: 21 }],
    },
  ],
})
