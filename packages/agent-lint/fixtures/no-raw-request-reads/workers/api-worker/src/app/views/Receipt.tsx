// A view file in the worker's app folder is a route file too.
export const receipt = async (c: any) => {
  const body = await c.req.json() // expect: no-raw-request-reads
  return <p>{String(body)}</p>
}
