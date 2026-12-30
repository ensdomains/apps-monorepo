// JSON-RPC pass-through between the avatar worker and Anvil that fails one
// kind of request on purpose, so e2e can reach the worker's "permission could
// not be checked" path without breaking the chain for everything else.
//
// Every request is forwarded to UPSTREAM unchanged, except an `eth_call` whose
// `from` is FAULT_FROM: that one gets a JSON-RPC error that is not a revert
// (code -32000, no revert data), which is what a flaky or rate-limited RPC
// returns. The worker sends `from` only on its `setText` dry runs, so the
// owner, resolver and HCA reads of that signer still reach the chain.
//
// Unset FAULT_FROM to make the proxy fully transparent.
import { createServer } from 'node:http'

const PORT = Number(process.env.PORT ?? 8546)
const UPSTREAM = process.env.UPSTREAM ?? 'http://anvil:8545'
const FAULT_FROM = process.env.FAULT_FROM?.toLowerCase()

const isFaulted = (req) =>
  Boolean(FAULT_FROM) &&
  req?.method === 'eth_call' &&
  req.params?.[0]?.from?.toLowerCase() === FAULT_FROM

const fault = (req) => ({
  jsonrpc: '2.0',
  id: req.id,
  error: { code: -32000, message: 'e2e injected RPC fault' },
})

async function forward(body) {
  const res = await fetch(UPSTREAM, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return res.json()
}

async function handle(payload) {
  if (!Array.isArray(payload))
    return isFaulted(payload) ? fault(payload) : forward(payload)
  // Batch: forward the healthy part, splice the faults back in by position.
  const healthy = payload.filter((req) => !isFaulted(req))
  const answers = healthy.length ? await forward(healthy) : []
  const byId = new Map(answers.map((answer) => [answer.id, answer]))
  return payload.map((req) => (isFaulted(req) ? fault(req) : byId.get(req.id)))
}

createServer(async (req, res) => {
  try {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const answer = await handle(JSON.parse(Buffer.concat(chunks).toString()))
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(answer))
  } catch (error) {
    res.writeHead(502, { 'content-type': 'text/plain' })
    res.end(String(error))
  }
}).listen(PORT, '127.0.0.1', () => {
  console.log(
    `[rpc-fault-proxy] :${PORT} → ${UPSTREAM}, faulting eth_call from ${FAULT_FROM ?? 'nobody'}`,
  )
})
