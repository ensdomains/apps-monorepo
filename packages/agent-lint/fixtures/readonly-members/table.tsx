// The Portal's `DataTable` hands `data` and `columns` straight to TanStack Table, so an array
// field given to it is only asked for readonly on the field. A field given to another
// component's `data` prop, or to nothing, still takes a readonly array.
declare const DataTable: (props: Readonly<{ data: string[]; columns: number[] }>) => null
declare const Card: (props: Readonly<{ data: string[] }>) => null
declare const EventsDataTable: <T>(props: Readonly<{ data: T[] }>) => null

export const Names = ({ items, spans }: { readonly items: string[]; readonly spans: number[] }) => (
  <DataTable data={items} columns={spans} />
)
export const Rows = ({ values }: { readonly values?: string[] }) => (
  <DataTable data={values ?? []} columns={[]}>
  </DataTable>
)
export const Cards = ({ cards }: { readonly cards: string[] }) => <Card data={cards} /> // expect: readonly-members
export const Tags = ({ tags }: { readonly tags: string[] }) => tags.length // expect: readonly-members
export const Events = ({ events }: { readonly events: string[] }) => <EventsDataTable data={events} />
export const TypedEvents = ({ entries }: { readonly entries?: string[] }) => (
  <EventsDataTable<string> data={entries || []} />
)
