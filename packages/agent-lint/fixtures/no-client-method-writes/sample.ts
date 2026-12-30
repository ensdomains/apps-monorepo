type Wallet = {
  writeContract(request: object): Promise<string>
  sendTransaction(request: object): Promise<string>
  sendCalls(request: object): Promise<string>
  deployContract(request: object): Promise<string>
  readContract(request: object): Promise<string>
  signMessage(request: object): Promise<string>
}
declare const wallet: Wallet
declare const connected: Wallet | undefined

export const mint = () => wallet.writeContract({}) // expect: no-client-method-writes
export const pay = () => connected?.sendTransaction({}) // expect: no-client-method-writes
export const batch = () => wallet.sendCalls({}) // expect: no-client-method-writes
export const deploy = () => wallet.deployContract({}) // expect: no-client-method-writes

// Reads and signatures are not writes.
export const read = () => wallet.readContract({})
export const sign = () => wallet.signMessage({})
