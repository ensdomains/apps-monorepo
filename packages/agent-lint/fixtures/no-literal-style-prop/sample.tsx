declare const width: number
declare const Chart: (props: { readonly style: object }) => null

export const Box = () => (
  <div>
    <div style={{ display: 'flex', gap: 8 }} /> {/* expect: no-literal-style-prop */}
    <span style={{ fontWeight: 600 }}>Bold</span> {/* expect: no-literal-style-prop */}
    <p style={{ marginTop: -4 }}>Up</p> {/* expect: no-literal-style-prop */}
    <div style={{ width }} />
    <div style={{ width: `${width}px` }} />
    <div style={{ display: 'flex', width }} />
    <div style={{ '--offset': '4px' }} />
    <div style={{ ...{ display: 'flex' } }} />
    <Chart style={{ display: 'flex' }} />
    <div className="flex gap-2" />
  </div>
)
