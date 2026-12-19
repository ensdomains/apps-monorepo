function containsRawTransaction(value, depth = 0) {
  if (value === 'eth_sendRawTransaction' || depth > 32) return true
  if (value === null || typeof value !== 'object') return false
  return Object.values(value).some((entry) => containsRawTransaction(entry, depth + 1))
}

// Only Manager's own top-level EIP-1193 bridge can submit an ordinary transaction.
export function walletRequestAllowed(mainFrame, origin, app, method, payload) {
  return mainFrame === true && origin === app && method === 'request' &&
    typeof payload?.method === 'string' && containsRawTransaction(payload) === false
}

export function canApprove(connected, origin, app, pending) {
  return connected === true && origin === app && pending === 1
}
