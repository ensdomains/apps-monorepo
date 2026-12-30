declare const useState: <T>(value: T) => readonly [T, (value: T) => void]
type Mutation = {
  readonly isPending: boolean
  readonly isSuccess: boolean
  readonly error: Error | null
  readonly mutate: () => void
}
declare const useMutation: (options: object) => Mutation
declare const useSaveNameMutation: () => Mutation
declare const saveMutation: Mutation

// A value bound by a use...Mutation( call is a mutation, whatever its name.
export const useView = () => {
  const save = useMutation({})
  const busy = save.isPending // expect: no-copied-mutation-state
  const [failed] = useState(save.error) // expect: no-copied-mutation-state
  const label = save.isPending ? 'saving' : 'idle'
  return [busy, failed, label]
}

export const useOther = () => {
  const rename = useSaveNameMutation()
  const done = rename.isSuccess // expect: no-copied-mutation-state
  return done
}

// Destructuring its state from a mutation already bound is a copy.
export const useDestructured = () => {
  const remove = useMutation({})
  const { isPending, error } = remove // expect: no-copied-mutation-state
  return [isPending, error]
}

export const useDestructuredByName = () => {
  const { isPending } = saveMutation // expect: no-copied-mutation-state
  return isPending
}

// Reading the hook straight away, or taking only its functions, passes.
export const useReadsTheHook = () => {
  const { isPending, mutate } = useMutation({})
  const add = useMutation({})
  const { mutate: run } = add
  return [isPending, mutate, run]
}

// A value of the same name bound by another call is not a mutation.
declare const useQuery: () => { readonly isPending: boolean; readonly data: number }
export const useQueryView = () => {
  const save = useQuery()
  const busy = save.isPending
  const { data } = save
  return [busy, data]
}

// Named ...Mutation and bound by the hook: one finding.
export const useBoth = () => {
  const claimMutation = useMutation({})
  const busy = claimMutation.isPending // expect: no-copied-mutation-state
  const { error } = claimMutation // expect: no-copied-mutation-state
  return [busy, error]
}
