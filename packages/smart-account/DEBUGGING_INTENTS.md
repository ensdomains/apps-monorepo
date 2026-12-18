# Debugging Rhinestone HCA intents

Field notes for the standalone-HCA registration flow (`src/providers/rhinestone/`).
Written after several production bugs that all surfaced as the same useless
error. None of them were signature problems.

## 1. `InvalidSignature()` almost never means the signature is wrong

A failed intent comes back from the orchestrator as:

```
Failed to submit transaction: Simulation failed: InvalidSignature()
  errorSelector: 0x8baa579f  category: INVALID_SIGNATURE
```

`0x8baa579f` is the **emissary re-wrapping whatever the validator actually
reverted with**. Both real bugs so far were policy failures with valid
signatures. Do not start debugging signing — get the inner revert first.

## 2. Get the inner revert with `cast`, no fork needed

The error payload contains everything required to replay the call: `call.to`,
`call.data`, `details.relayer`, `details.blockNumber`, and
`details.stateOverride`. Feed them to `cast call --trace` against an archive
RPC:

```bash
cast call <call.to> "$(cat calldata.hex)" \
  --from <details.relayer> \
  --block <details.blockNumber> \
  --rpc-url "$ARCHIVE_RPC" \
  --trace \
  --override-balance <relayer>:0xffffffffffffffffffffffffffffffff \
  --override-state-diff <token>:<slot>:<value>,<token>:<slot>:<value>
```

Notes:
- Use `--override-state-diff`, **not** `--override-state` — the latter replaces
  the account's entire storage and will wipe unrelated token state.
- A stale local Anvil fork will fail with `historical state ... is not
  available` / archive-token 403 once the upstream provider prunes. Point at an
  archive endpoint and pass `--block` instead of keeping a long-lived fork.
- The trace bottoms out at the real revert, e.g. `← [Revert] custom error
  0xe50c42ea`.

## 3. Decode the selector against the validator source

Read the source the validator was **built from**, not a contracts-v2 branch —
branches carry variants that differ. Each deployment artifact names its
build-info, which embeds every source file verbatim. Do not grep the repo (it
will match thousands of lines in `deployments/` and `lib/`):

```bash
NS=contracts/deployments/sepolia
BI=$(git -C ../contracts-v2 show "HEAD:$NS/HCAOwnerAndSessionValidator.json" | jq -r .buildInfoId)
git -C ../contracts-v2 show "HEAD:$NS/build-info/$BI.json" \
  | jq -r '.input.sources["project/src/hca/HCAOwnerAndSessionValidator.sol"].content' > /tmp/HCAV.sol
rg -o "error \w+\([^)]*\);" /tmp/HCAV.sol | sed 's/error //; s/;//' \
  | while read -r s; do printf "%-42s %s\n" "$s" "$(cast sig "$s")"; done
```

The policy libraries (`HCAResolverPolicyLib.sol`, `HCARegistrarPolicyLib.sol`)
are in the same build-info under `project/src/hca/libraries/`.

Known selectors:

| selector | error | meaning |
|---|---|---|
| `0xe50c42ea` | `PolicyRuleFailed()` | a hardcoded policy argument check failed |
| `0xde1834f2` | `ActionNotAllowed(address,bytes4)` | target/selector outside the allowlist |
| `0x0672e151` | `GasRefundNotAllowed()` | quoted executor refund exceeded the session caps (§6) |
| `0x815e1d64` | `InvalidSigner()` | a bad key **or** a session that was never enabled — see below |
| `0x9bdfc59f` | `InvalidSessionData()` | payload is not the Smart Session USE form, or the enable proof is expired (`validUntil`), carries a stale session nonce, or has zero refund caps |
| `0x037b5679` | `CallerNotIntentExecutor()` | presented by someone other than the IntentExecutor |
| `0xf679d4db` | `InvalidOperationEncoding()` | operation data is not an ERC-7579 operation payload |
| `0xbff8a462` | `OwnerUnavailable()` | the account returned no owner from `ownerAndSessionNonce` |

The previous validator reverted `SessionExpired()` (`0x1fd05a4a`) for an elapsed
`validUntil`; the 2026-09-15 one folds that into `InvalidSessionData()`.

A trace only ever reveals the **first** violation. After fixing one, re-check
the remaining calls against the policy loop rather than assuming.

`InvalidSigner()` is the misleading one — it has three call sites in
`_validateFixedSessionPayload` alone, and only the last is an actual key
mismatch. **Use the trace depth to tell them apart:** if it reverts *before*
`5aa6d3a9` (`ownerAndSessionNonce`) and *before* `ecrecover`, nothing was
recovered and it is the very first check,
`config.sessionKey == address(0)` — an unenabled session (§7), not a bad key.

If it reverts *after* `ownerAndSessionNonce` and `ecrecover`, the session
authorization recovered to someone other than the owner: the wallet signed a
different digest. The app now runs the same recovery before it stores or reuses
a session (`session-authorization.ts`), so that case fails at authorization with
an explanatory error instead of on every intent.

## 4. The policy pins exact calldata — not just arguments

`HCAResolverPolicyLib.checkDeployment` decodes `deployProxy`'s arguments,
checks them, then **re-encodes the call around its own constants and compares
keccak hashes** (validator `0xD7B6F9a5`, the 2026-12-07 Sepolia deployment):

```solidity
(address impl, uint256 salt, bytes memory initData) = abi.decode(args, ...);
if (impl != implementation || selector(initData) != initialize.selector) revert PolicyRuleFailed();
(Grant[] memory grants, bytes[] memory calls) = abi.decode(args(initData), ...);
if (grants.length != 2 ||
    grants[0] != (account, ALL_ROLES) ||          // the HCA
    grants[1] != (owner,   ALL_ROLES)             // the wallet
) revert PolicyRuleFailed();
_checkCalls(calls);                                // each must be a record setter
expectedCallData = abi.encodeCall(deployProxy,
    (implementation, salt, abi.encodeCall(initialize, (grants, calls))));
if (keccak256(callData) != keccak256(expectedCallData) ||
    resolverAddress(account, salt, factory, proxyLogic) != resolver
) revert PolicyRuleFailed();
```

The wallet's roles are granted **here**, as `grants[1]` — there is no trailing
`authorizeNameRoles` call any more. That function is gone from
`PermissionedResolver` (`0xbbd9abb5`) and the policy does not accept it.

Consequences:
- The grants array is exactly two entries in that order. The older single-grant
  form reverts `PolicyRuleFailed()`.
- `initialize`'s `calls` may carry record setters — `checkCall` accepts
  `setAddress`, `setText`, `setContenthash`, `setABI`, `setData`,
  `setInterface`, `setName`, `linkToNode`, `linkToRecord` and a `multicall` of
  those. The previous (hackathon) validator hardcoded `calls` empty, so do not
  assume either without reading the deployed source (§3). We send it empty and
  write records as standalone calls, which both validators accept.
- The CREATE2 address derived from the salt must equal the session's resolver, so
  a stale `verifiableFactoryProxyLogic` fails here even when the calldata matches.
- Record setters are the **V2** shapes, which take the DNS-encoded name:
  `setAddress` `0xb4436dde`, `setText` `0xc7279f88`. The v1 `PublicResolver`
  shapes (`setAddr` `0x8b95dd71`, `setText` `0x10f13a8c`) are rejected twice
  over — not accepted by the policy, and not implemented by the resolver.
- Any change to how the resolver is deployed or initialized breaks this check.
  `registration-calls.test.ts` reconstructs the policy's expected calldata and
  asserts keccak equality; keep that in step.

The validator exposes its pinned addresses as public getters
(`VERIFIABLE_PROXY_LOGIC()`, `PERMITTED_RESOLVER_IMPL()`, `VERIFIABLE_FACTORY()`,
`ETH_REGISTRY()`, `DEFAULT_REVERSE_REGISTRAR_HCA_ADAPTER()`,
`REVERSE_REGISTRAR_HCA_ADAPTER()`), so after any redeploy read them off chain
rather than trusting the manifest. Selectors are not exposed; they come from the
interfaces in the source.

## 5. Reproduce end-to-end with a real signed intent

You can build and submit a genuinely signed intent outside the app — drive the
SDK exactly as the app does. No need to hand-roll the quote schema.

```ts
const init = await initializeRhinestoneAccount({
  ownerAccount: owner, eoaAddress: owner.address, chain: sepolia,
  publicClient: pc, rhinestoneApiKey: API_KEY,
})
const account = init.value.client        // NOT .account
const hca = init.value.address

const sess = await createDestinationSession({
  rhinestoneAccount: account, publicClient: pc, chain: sepolia,
  hca, resolver, sessionAccount, validUntil,
  alreadyDeployed: init.value.alreadyDeployed,
})

// leg 1: commit, leg 2: reveal — BOTH carry enableData (§7)
const tx = await account.sendTransaction({
  sourceChains: [sepolia], targetChain: sepolia,
  calls, sponsored: { gas: false, bridging: false, swaps: false },
  feeAsset: 'USDC', tokenRequests: [], gasLimit: HCA_LEG_GAS_LIMITS.register,
  signers: { type: 'experimental_session', session, enableData: sess.enableData, verifyExecutions: true },
})
await account.waitForExecution(tx, false)
```

Gotchas that will silently invalidate the test:

- **Use a fresh owner.** The resolver is per-HCA, not per-name — an account that
  has registered before already has a deployed resolver and skips `deployProxy`
  entirely, so it cannot reproduce fresh-deploy bugs.
- **Fund the HCA with USDC directly** to skip the EIP-2612 permit leg when the
  permit isn't what you're testing.
- Wait `MIN_COMMITMENT_AGE` (read it, don't hardcode) between the two legs.
- You do not need a *successful* registration to clear a policy bug: if the
  batch fails on something later (e.g. a missing commitment), the policy check
  already passed.

## 6. Session caps live in the salt

The three refund caps (`maxRefundExchangeRate`, `maxRefundGasOverhead`,
`maxRefundAmount`) are baked into the destination session salt via
`computeDestinationSessionSalt`, so the salt — and therefore the permissionId —
depends on them. A quoted refund above any cap reverts with
`GasRefundNotAllowed()`, surfaced as `InvalidSignature()` — or, when the
orchestrator accepted the intent and it failed at fill time, as a bare
`Intent failed (errorType=Unknown)` with no detail at all.

When reading a failing intent's fields, note the big `uint256` next to the
account address is the **nonce**, not the salt. Confirm with `cast to-dec`
before comparing it against anything.

### How the orchestrator sizes the refund

Measured against live quotes and filled transactions (2026-10-07):

```
gasOverhead  = base + relayFeeUsd ÷ ethUsd ÷ gasPrice     (base was ~49.5k, now 170k)
refundAmount ≈ 1.8 × (1.5M + gasOverhead) × gasPrice × ethUsd   (a ceiling)
exchangeRate = ethUsd in USDC base units
gasPrice     = base fee + eth_maxPriorityFeePerGas
pulled       = (measured gas + gasOverhead) × tx gas price × exchangeRate
```

The overhead carries a fixed dollar fee in **gas units**, so it grows as gas
gets cheaper. When Sepolia's block gas limit went to 200M (2026-10-06) the base
fee fell from ~1 gwei to ~20 wei, the gas price became ~1 Mwei of tip, and the
overhead went from ~52k to ~3M — every intent then failed a fixed 500k cap.

So the overhead cap is no longer a constant (`refund-caps.ts`):

- **Sized per session from a quote.** `quoteSessionRefundCaps` quotes before the
  wallet prompt and sets the cap to 4× the quoted overhead (floor 500k, ceiling
  100M). The cap is stored in the session record (`refundCaps`), because the
  session can only be rebuilt with the exact values it was signed with. Records
  without it were signed with `LEGACY_REFUND_CAPS` and rebuild with those.
- **Checked before signing.** The warp transport compares every quoted
  `gasRefund` against the session's `hcaSessionConfig` with
  `findGasRefundViolations` (a copy of `_checkGasRefund`) and throws
  `SessionRefundCapExceededError` instead of signing.
- **Re-authorized when outgrown.** An overhead-only miss is
  `isFixableByNewSession`: the registration machine enters
  `reauthorizingSession`, the app authorizes a session sized from the failing
  quote (one wallet signature), and the leg is resent. At most twice per run.
  A miss on `refundAmount` or `exchangeRate` is a fixed bound and is refused.

The same mismatch under-funds the HCA. `intentCost.tokensSpent` prices about
`(destinationGasUnits + ~880k) × gasPrice` (2026-10-07, at Sepolia's ~1 Mwei gas
price; on 2026-11-05 the added term was ~104k on Sepolia at 1 gwei and ~109k on
mainnet at 0.36 gwei) and does **not** include the relay
fee in `gasOverhead`: on 2026-10-07 a first commit pulled 0.010017 USDC while
both legs had been quoted at 0.007681 together, and the reveal then failed
simulation with `ERC20InsufficientBalance` 0.0023 USDC short of the price.
`legFeeUsdc` (`budget.ts`) therefore budgets each leg at the larger of the
spend and `(gasLimit + 2 × gasOverhead) × gasPrice × exchangeRate`, capped at
the signed `refundAmount`. Reported to Rhinestone.

A fill whose `pulled` exceeds the signed `refundAmount` reverts
`ExcessiveGasRefund()` (§9).

To see what the orchestrator would quote right now, `POST /intents/route` with
the API key and read
`intentOp.elements[].mandate.qualifier.settlementContext.gasRefund` —
`overhead` packs `refundAmount << 128 | gasOverhead`. `signedMetadata` carries
the `relayFeeUsd`, token prices and gas prices it used.

## 7. Every session signature carries the owner's authorization

The deployed validator (`0xD7B6F9a5` on Sepolia, contracts-v2 #426) is **stateless**.
There is no `enableSessionWithRefund`, no `revokeSessions()`, and
`isPermissionEnabled` always returns `false`. The only session envelopes it
accepts carry the owner's multi-chain authorization inline:

| mode | constant | meaning |
|---|---|---|
| `0x04` | `FIXED_SESSION_PERMIT2_ENABLE_MODE` | cross-chain (Permit2), with proof |
| `0x05` | `FIXED_SESSION_REFUND_ENABLE_MODE` | same-chain, with proof |

Anything else — including the old `0x01`/`0x02` steady-state modes — reverts
`InvalidSessionData()` in `_validateFixedSession`. So:

- **`enableData` goes on every session-signed intent**, commit and reveal
  alike. The Warp transport attaches the session's own proof
  (`RhinestoneSessionContext.enableData`) and refuses to submit a
  session-signed intent without one.
- **`enableData.hcaSessionConfig` is required.** The SDK patch packs the
  session config into the proof; without it, it falls back to decoding an
  `enableSessionWithRefund` call from the batch, and the policy rejects any
  execution that targets the validator.
- **No validator call in the batch.** `_checkRegistrationExecutions` has no
  branch for the validator itself, so such a call reverts `ActionNotAllowed`.
- **The authorization's EIP-712 domain is per validator.** Sepolia's
  (contracts-v2 #498) recovers the owner under `{ name: 'ENS HCA Authorization',
  version: '1' }`; mainnet's still uses the SDK's `SmartSessionEmissary` domain.
  `sessionAuthorizationDomain` in `manifest.ts` picks it; a mismatch recovers
  the wrong signer, so the validator rejects the authorization.

The SDK patch (`patches/@rhinestone%2Fsdk@1.8.0.patch`) must be the one
contracts-v2 ships for this validator (`patches/` at the deployment commit).
A stale patch still signs a valid-looking envelope, just in the wrong layout,
and the validator bails out after ~2k gas.

### Read the envelope before anything else

The validator signature starts after the 20-byte zero prefix. For mode
`0x05`, `_decodeSessionEnableProof` and `_validateFixedRefundSessionEnablePayload`
read it tightly packed:

| bytes | field |
|---|---|
| 1 | mode `0x05` |
| 32 | permissionId |
| 20 · 6 · 12 | sessionKey · validUntil (uint48) · sessionNonce (uint96) |
| 20 · 20 | resolver · refundToken |
| 12 · 6 · 12 | maxRefundExchangeRate · maxRefundGasOverhead · maxRefundAmount |
| 1 · 1 | sessionToEnableIndex · chainCount |
| 40 × n | chainId (uint64) ‖ sessionDigest, per chain |
| 65 | owner signature over the multi-chain authorization |
| 32 | intent nonce |
| 20 · 12 · 12 · 6 | refund token · exchangeRate · refundAmount · gasOverhead |
| … | packed ERC-7579 operation |
| 65 | session-key signature |

An ABI-encoded proof (32-byte words, a 4-byte length after the permissionId)
is the previous validator's layout: `chainCount` then reads a padding zero,
the decoder returns `proofEnd = 0`, and the call reverts `InvalidSessionData()`
almost immediately — the 2026-09-16 manager failure.

The previous (stateful) validator enabled sessions on-chain via
`enableSessionWithRefund` and accepted proof-less `0x01`/`0x02` envelopes
afterwards; its failure modes (and the SDK stripping the proof once a session
was enabled) are in this file's git history.

## 8. `UnclassifiedRevert` — replay it before guessing

```
Simulation failed: UnclassifiedRevert
  errorSelector: 0x00000000  category: UNCLASSIFIED_REVERT  retryable: false
```

A zero selector only means the orchestrator could not classify the revert
data it saw, and the router (`0x000000000004598d…`) re-reverts **empty** when
the IntentExecutor fails. So this can be either:

- a validator rejection — the IntentExecutor reverts `InvalidSignature()`
  (`0x8baa579f`) with the validator's error one frame below it, and the router
  swallows both; or
- a batched call reverting with data the orchestrator does not know (a plain
  `Error(string)` from an ERC-20, say).

Replay the `fill` call from §2 with the error's `details.stateOverride` and
read the deepest revert. On 2026-09-16 this was `InvalidSessionData()` from
`isValidSignatureWithSender` after 2338 gas — a stale SDK patch (§7), not a
batch problem.

If the validator passed, decode `simulations[].call.data` and check each
destination op against **live chain state for that user**. The ops decode
straightforwardly:

| `to` | selector | call |
|---|---|---|
| USDC | `0x095ea7b3` | `approve(paymaster, refund)` — the gas refund |
| USDC | `0xd505accf` | `permit(owner, spender, value, deadline, v, r, s)` |
| USDC | `0x23b872dd` | `transferFrom(wallet, HCA, value)` |
| registrar | `0xf14fcbc8` | `commit(bytes32)` |

```bash
cast call <usdc> 'balanceOf(address)(uint256)' <permit.owner> --rpc-url "$RPC"
cast call <usdc> 'nonces(address)(uint256)'    <permit.owner> --rpc-url "$RPC"
```

The first real instance: `permit`/`transferFrom` for `20196054` against a wallet
holding `20000000`. `transferFrom` reverts `ERC20: transfer amount exceeds
balance`, and since the batch is atomic the whole intent fails.

**Why it hits only some users.** The funding permit is signed for the whole HCA
budget — `registrationPrice + commitCost + registerCost` — while the pricing UI
gates on `registrationPrice` alone. On Sepolia the two legs have run to ~12 USDC
against an 8 USDC name, so any wallet holding between the price and the budget
clears checkout and then fails simulation. `signFundingPermitActor` now reads
`balanceOf(wallet)` and refuses before the wallet is ever prompted; if this
error resurfaces, check that gate first.

Note that `checkingHcaFunding` reads the **HCA's** balance, not the wallet's —
it decides whether a permit is needed at all, and never validated that the
wallet could honour one.

## 9. `ExcessiveGasRefund()` — the gas price moved after the quote

```
Simulation failed: ExcessiveGasRefund()
  errorSelector: 0xda334754  category: EXECUTION_FAILED  retryable: false
```

This comes from Rhinestone's IntentExecutor, not from our contracts. The check
lives in `StandaloneIntent.sol` of the implementation behind
`0x00000000005ad9ce…` (`0x194DE341…`, verified on Sourcify; the public
`warp-router` repo predates it). After running the ops, the executor prices the
refund and caps it at what was signed:

```solidity
uint256 gasAmount = getCostInToken(gasUsed * tx.gasprice, tx.gasprice, exchangeRate, overhead);
require(gasAmount <= maxGasRefund, ExcessiveGasRefund());
```

`overhead` packs `maxGasRefund << 128 | gasOverhead`, the same packing as the
quote's `refundAmount` (§6). Read both from the fill's calldata:

```bash
cast decode-calldata \
  'executeSinglechainOpsWithGasRefund_ERC20((address,uint256,(bytes),bytes),(address,uint256,uint256),address)' \
  "$(cat calldata.hex)"
# second tuple: (token, exchangeRate, overhead)
# maxGasRefund = overhead >> 128, gasOverhead = overhead & (2^128 - 1)
```

`maxGasRefund ≈ 1.8 × (1.5M + gasOverhead) × quotedGasPrice × exchangeRate`
(§6), so the gas price the intent was quoted at is
`maxGasRefund ÷ (1.8 × (1.5M + gasOverhead) × exchangeRate)`. Quoted at 1 Mwei,
`gasOverhead` is ~3.3M (the relay fee in gas units), and the fill trips the cap
once the relayer's gas price is about 2.5× the quoted one.

A `cast call` replay (§2) does not reproduce it. The call runs at `tx.gasprice`
0 even with `--gas-price`, so the refund is 0 and the fill passes. Compare gas
prices instead. The relayer (`0x46565eed…`) fills at exactly the gas price it
quoted, so its recent fills show what it is quoting:

```bash
TOPIC=$(cast keccak 'IntentExecuted(address,uint256)')
cast logs --from-block <n-5000> --to-block <n> \
  --address 0x00000000005ad9ce1f5035fd62ca96cef16adaaf "$TOPIC" \
  --rpc-url "$RPC" --json \
  | jq -r '.[].transactionHash' \
  | while read -r h; do cast receipt "$h" effectiveGasPrice --rpc-url "$RPC"; done
```

On 2026-11-03 these jumped between 1 Mwei, 50 Mwei and 1 gwei from one intent to
the next. A renewal quoted at ~1 Mwei (`maxGasRefund` 19830, `gasOverhead`
3.34M) failed while the fills just before it paid 50 Mwei, and Try again failed
the same way once before a third attempt filled. Rhinestone confirmed the cause:
the gas cost rose above the limit set when the user approved, and the rise is
not necessarily temporary.

`retryable: false` only means the same signed intent fails again. The
orchestrator refused it at submit (HTTP 400), so nothing was accepted that could
still fill, and a new quote is priced at the current gas price. The transaction
machine therefore resends it (`isStaleGasQuoteError` in `retry-policy.ts`),
which runs `prepareTransaction` again, up to the transaction's `retryCount`.
An owner-signed intent (a renewal, a primary name) asks the wallet to sign again
on each resend; a session-signed one does not. A failure at fill time never
matches: the SDK reports it as `IntentFailedError`, which carries only the
intent id.

## 10. Same-chain swaps: why Pay with ETH does not use Rhinestone

Paying for a registration with ETH (`helpers/eth-usdc-swap.ts` in
transaction-manager) does **not** go through an intent. The wallet buys the
USDC it is short on Uniswap v3 in one transaction (wrap, exact-output swap,
refund of unused ETH), held to the Chainlink ETH/USD feed, and the HCA is then
funded with the usual EIP-2612 permit. Rhinestone was tried first and ruled
out for testnets; the findings are kept here for whoever tries again.

**No testnet offers a same-chain swap.** On Sepolia, Base Sepolia, Arbitrum
Sepolia and OP Sepolia, every pair (ETH, WETH, USDC either way) and every venue
(`1inch`, `0x`, `velora`, `kyberswap`, `fynd`, `fynd-hosted`, `bebop`,
`relay`) answers `SWAP_INPUTS_REJECTED` / `chain_not_available`, although
`/chains` lists the tokens (checked 2026-11-03). The venues are DEX
aggregators, and none of them serves ETH → USDC on Sepolia: Relay is the only
one with a testnet deployment, and there it only wraps and unwraps ETH. LI.FI,
not a Rhinestone venue, has no Sepolia quote either. Uniswap does route it, but
is a single DEX, not a venue Rhinestone offers. Cross-chain testnet routes do
quote, ETH in and USDC out (e.g. Base Sepolia ETH → Sepolia USDC), because
Across fills them: `ACROSS` / `PERMIT2`, paid from a wallet on the other chain,
with a `wrap` and a WETH `approval` requirement on that chain.

**On mainnet a same-chain swap from the HCA does quote** (2026-11-03): one
`INTENT_EXECUTOR` element (`fundingMethod: NO_FUNDING`) delivering to the HCA,
with the gas refund in native ETH (`token` zero, `exchangeRate` 1e18). The swap
itself is the HCA's **destination op**: a call to the venue's router carrying
the ETH as value, with the HCA as recipient. `preClaimOps` holds the
orchestrator's Permit2 approval of the input token, which for native ETH is an
`approve` sent to the zero address and does nothing. `tokenRequirements` lists
a `wrap` for the ETH, which the SDK only acts on for EOA accounts. Exact input
is honoured, and the fee comes out of the ETH. Only the owner can sign such an
intent: the session policy (`_checkRegistrationExecutions`) rejects any
execution with value or outside the registration allowlist, while a 65-byte
owner signature skips the policy entirely, so the quote must be checked in
full before it is signed.

## 11. L2 payments: the quote is refused before anything is signed

Paying from USDC on an L2 (`l2-bridge.ts`) fails differently from everything
above. Nothing is submitted, so there is no simulation and no revert to decode:
the orchestrator answers the quote, and `validateL2BridgeQuote` refuses it.

**How it looks.** The L2 row in the payment sheet says "Paying from \<chain\>
isn't available right now", while the `POST /intents/route` request in the
network tab returns 200. A failed request is the orchestrator; a 200 with that
message is one of our rules. The quote query's `L2BridgeRejectedError` names
the rule in its message.

**Read the quote response.** Two fields decide the common cases:

- `intentOp.elements[0].mandate.qualifier.settlementContext`: rule 2 wants one
  element with `settlementLayer: 'ACROSS'` and `fundingMethod: 'PERMIT2'`.
- `tokenRequirements[<source chain id>][<source USDC>]`: the Permit2 `approval`
  the route needs, with or without a `permit` (the EIP-2612 typed data the
  wallet signs in place of an approve transaction).

**The route is Eco.** Rhinestone turned Across off on 2026-12-15, when Across
deprecated the version it used, so an Across quote fails with
`No single relayer has capacity for ACROSS`. `quoteL2Bridge` sends
`settlementLayers: ['ECO']`, and the quote comes back as `SAME_CHAIN` with an
`ECO` bridge fill. Pinning means no fallback: when Eco cannot fill, every L2
source shows as unavailable. Unpinned, the orchestrator may pick another bridge
(Relay, CCTP), whose payload `validateL2BridgeQuote` does not read.

What the wallet signs on an Eco route: a Permit2 transfer to Rhinestone's
same-chain arbiter, which on the L2 approves Eco's portal, calls
`publishAndFund` (an Eco intent whose one target call is
`USDC.transfer(recipient, amount)`, with the wallet as creator, so an unfilled
intent refunds it), then resets the approval, pays Rhinestone's fee and returns
leftovers to the wallet. Eco carries no target calls, so the route's `calls`
must be empty. Eco sometimes rotates these addresses (Rhinestone, 2026-12-17);
a rotation makes every quote fail as "the route runs other operations" or
"pays another account", and the constants in `l2-bridge-eco.ts` need updating.

**An unfilled Eco payment sits in escrow.** `publishAndFund` moves the USDC
into Eco's portal on the L2 as soon as the intent is claimed, before anything
arrives on the target. If Eco never fills, the USDC stays there until the
portal's `refund(destination, routeHash, reward)` is called after the reward
deadline, which pays the creator (the wallet). Eco refunds an unfilled intent
itself, and `COMPLETED` on the intent means delivered on the target
(Rhinestone, 2026-12-17), so the app does not call `refund`. It does keep the intent's hash with the pending payment (`escrow` on the quote),
and before paying again for one the orchestrator reports `FAILED`, `EXPIRED`
or no longer knows, reads the portal's `getRewardStatus(intentHash)` on the L2:
`1` (funded) stops the flow with the refund date and no new payment, `2`
(the solver was paid) counts as landed, `0` and `3` (never funded, refunded)
let the wallet pay again. A read that fails also stops the flow. Renewal runs
the same check before paying any other way (ETH, a mainnet token, bulk), but
only for a pending payment that has an escrow. The intent
status lists refunds the orchestrator has seen under `refunds`.

**Sepolia has no working route.** Across is off there too and Eco has no
testnet balance (`No single Eco origin balance can fund the requested
delivery`); the default testnet route is CCTP, which the app refuses. Test the
L2 path on mainnet.

**A delegated payer may get no permit.** The `approval` requirement carries a
`permit` for a wallet with no code. For a wallet with an EIP-7702 delegation it
may not, although the SDK sends `accountType: 'EOA'`. Two accounts from
2026-11-20, which do not fully agree:

- Rhinestone said a delegated payer needs the onchain approve for now, and that
  a permit for MetaMask-delegated payers was still to be built.
- Quotes run on Base later that day against eleven delegates returned a permit
  only for MetaMask's `EIP7702StatelessDeleGator` (`0x63c0c19a…`), and none for
  the others, Calibur (Rainbow, Uniswap) included, whose ERC-1271 accepts the
  permit (`HCA_7702_WALLETS.md` in transaction-manager).

So read `permit` in the quote rather than assume it from the wallet. A quote
without one is accepted with `needsOnchainApproval`, and the pay path sends
`approve(Permit2, max)` on the L2 before quoting again; that takes a little ETH
there, once per L2.

**The requirement is the allowance check.** It is listed only while the
wallet's Permit2 allowance falls short; an approved wallet gets none. So the
picker reads no allowance itself. The pay path waits two confirmations of the
approve before quoting again, and a fresh quote that still lists the approval
is refused rather than signed: the orchestrator has not seen the approval yet,
and the intent would fail at claim. Paying again skips the approve.

**Check the payer, not only the app.** A wallet can gain a delegation between
two tests (a wallet's own upgrade prompt is enough), which changes the quote
with no change on our side:

```bash
cast code <payer> --rpc-url <l2 rpc>
# 0xef0100… followed by 20 bytes: delegated. 0x: a plain wallet.
```

When reporting a quote to Rhinestone, include the payer address, the source
chain and the quote id (`quote:<uuid>`).
