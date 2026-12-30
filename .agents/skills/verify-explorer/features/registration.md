# Registration

A connected wallet registers an available `.eth` name. The search result's `Register` link opens `/register?name=<name>`, which shows the name, the duration and a payment section. The user picks USDC and starts; a transaction dialog walks through each step (deploy a resolver, submit the commitment, approve the payment, wait about a minute, register the name, set its ETH address), each confirmed in the wallet. At the end the app shows `Congratulations!` and `You are the owner of <name>`, which it does only once bigname has indexed the registration. This feature needs the wallet, so it runs only on a stack run, where the chain is the run's own.

## Sub-features

- `register-connect` connects the headless wallet through the app's connect dialog.
- `register-available` shows an unregistered label as available, with a `Register` link to the register page.
- `register-form` shows the name, a duration that can be raised, and the payment section; starts the flow with USDC.
- `register-transactions` runs the transaction dialog to the end, with every wallet request approved.
- `register-success` shows `Congratulations!`, `You are the owner of <name>`, the years and the price paid.
- `register-owner` shows the wallet's address as the owner on the name's overview.
- `register-onchain` has the ETH registry hold the name for the wallet, expiring exactly the chosen years after the registration, and bigname list it.
- `register-declined` stops on a declined signature: nothing is written to the chain.

## How to get to it (user POV)

- The hero search for an unregistered label, then the `Register` link of the result.
- The overview of an unregistered name, `/<label>.eth`, which shows the same available card.
- Direct URL `/register?name=<label>.eth` (the way in for `register-declined`).

## Driving it with drive.mjs

Preconditions:

- A stack run (`pnpm verify explorer start --fork`) whose doctor passed. `evidence/stack/wallet-accounts.txt` lists 10,000 USDC on account 0.
- Every drive of this recipe passes `--wallet`. Your script uses `connectWallet()`, `approve()`, `wallet`, `Web3RequestKind`, `accounts` (account 0 first) and `stack` (see `SKILL.md`, Drive).
- A label of the run's own, new on its chain: lower case, at least 8 characters, made from the run's port and the time, such as `` `ve${port}x${Date.now().toString(36)}` ``. Never a name that existed before the copy's starting point: bigname's view of those is missing or incomplete.
- Write your own script from this recipe for each run, outside the skill folder (`SKILL.md`, Drive); `drive.mjs` copies it into each evidence folder.

Use `--viewport desktop --wallet` once per label. A second viewport would register a second name. One passing drive took 96 s on 2026-12-15. A cold run took 137 s. Wait for the states below instead of timing the drive against these examples.

- **Connect (`register-connect`).** Go to `/` and call `connectWallet()`. The `Connect` button disappears. Under `Your names`, `getByRole('button', { name: /^Wallet menu for / })` shows account 0's primary name or shortened address (`0xf39…266`).
- **Find the name (`register-available`).** Fill the hero combobox `Search for a name, wallet, or contract` with the label. The first `getByRole('option')` with text `Available to register` holds `getByRole('link', { name: 'Register' })` with `href` `/register?name=<label>.eth`. Wait for it, end the step there (its screenshot is the proof of the result), then click the link in the next step.
- **Form (`register-form`).** `getByText('<label>.eth').first()` is visible. Click `getByRole('button', { name: 'Add a year' })`; `getByLabel('2.00 years').first()` is visible (`Remove a year` lowers it). In `page.locator('section:has-text("Select payment method")')` click `getByRole('button', { name: 'USDC' }).first()`, then `getByRole('button', { name: /^Start$/i })`.
- **Transactions (`register-transactions`).** The dialog is `page.locator('[data-slot="dialog-content"]')`. Click its `Start`; `Transaction flow` shows. Then repeat until the console reports `Transaction tx-reg-set-eth-address state: success` (listen with `page.on('console')`) or 7 minutes pass:
  - a transaction waits in the wallet (`wallet.getPendingRequestCount(Web3RequestKind.SendTransaction) > 0`): `approve(Web3RequestKind.SendTransaction, 60_000)`, one step each (it returns once the wallet has sent the transaction, which can take more than 5 s);
  - else the dialog's `getByRole('button', { name: /open wallet/i })` is visible: click it, then `approve(Web3RequestKind.SendTransaction, 60_000)`;
  - else `getByRole('button', { name: /^(Start|Next|Done)$/i })` is visible and enabled: click it;
  - if no action is available, wait one second before checking again.
  After the first request the app sends each following one by itself; the registration request comes about 60 s after the commitment. Do not click the icon button beside `Waiting...`: it leads to no request. A wallet's first registration has five transactions; later ones skip the resolver and, while the USDC allowance lasts, the approval (four or three).
- **Success (`register-success`).** `getByText('Congratulations!')` within 60 s and `getByText(/You are the owner of <label>\.eth/)`; the banner shows the years and the price paid (`2 years`, `$14.02` on 2026-12-15). The banner lives in the page's history state and survives a reload, so the owner row below is the proof, not the banner.
- **Owner (`register-owner`).** Go to `/<label>.eth`. The `h1` is `<label>.eth`, and the first `getByRole('main').getByRole('link', { name: 'Wallet Address' })` has `href` `/addr/<accounts[0]>` (compare without case). The overview shows `ENSv2`.
- **On the chain (`register-onchain`).** After the drive, with the run's tools; each call keeps its output under `evidence/chain/`:
  - The ETH registry's address comes from ensjs in the checkout (`0x8883AD83d864B980E4E59616064435a3E4e13Da0` at `99f65566f`): `node --input-type=module -e 'import { createRequire } from "node:module"; const r = createRequire(process.cwd() + "/e2e/package.json"); const { ensL1Contracts, supportedL1Chains } = await import(r.resolve("@ensdomains/ensjs/chain")); console.log(ensL1Contracts[supportedL1Chains.sepolia].ensRegistry.address)'`, run from the repository root.
  - `pnpm --silent verify cast <session> keccak <label>` gives the label hash. Check that `pnpm --silent verify cast` succeeds before parsing its output. Line 1 echoes the `cast` command. Read the first field of line 2 for the result. For a numeric `cast call` result such as `123456 [1.234e5]`, use `123456`.
  - `pnpm --silent verify cast <session> call <registry> 'getTokenId(uint256)(uint256)' <label hash>` gives the token id; `pnpm --silent verify cast <session> call <registry> 'ownerOf(uint256)(address)' <token id>` is `accounts[0]`.
  - `pnpm --silent verify cast <session> call <registry> 'getExpiry(uint256)(uint64)' <label hash>` is bigname's `registered_at` for the name (from the `api` call below) plus the years (63,158,400 s for two).
  - `pnpm --silent verify api <session> /v1/names/<label>.eth` answers `HTTP 200` with `owner` and `manager` `accounts[0]` (lower case), `authority` `ens_v2`, `status` `active` and the same `expires_at`.
  - `pnpm --silent verify cast <session> call <USDC> 'balanceOf(address)(uint256)' <accounts[0]>` dropped by the price.
- **Declined (`register-declined`).** A separate drive with a new label: open `/register?name=<label>.eth` after `connectWallet()`, read the chain's head (`eth_blockNumber` on `stack.rpcUrl`), pay with USDC, start, click `Open wallet`, then `wallet.reject(Web3RequestKind.SendTransaction)` once the request waits. The app logs `user rejected the request`, retries and asks again three times; decline each. Then the dialog shows `Transaction Error` with `Failed to submit transaction`, the step stays `Commit to register <name>`, `Close` closes it, and the chain's head has not moved.
- **Proof.** The drive folder: `video.webm`, a screenshot and ARIA snapshot per step (the available result, the payment section, each approval, the success banner, the owner row), `wallet.jsonl` with every approval and `console.jsonl` with the success lines. The `evidence/chain/` files of the checks above. A doctor log written after the drive (`pnpm verify doctor "$RUN_DIR" --quick`).

## Gotchas

- The wallet's keys are Anvil's public test keys. `drive.mjs` refuses `--wallet` on a dev or preview run, which read live Sepolia.
- One registration per label: a failed drive leaves a resolver, a commitment or a name behind on the run's chain. Retry with a new label.
- Do not move the chain's clock or rewind it during the flow. A rewind of more than 32 blocks stops bigname's runner while `/v1/status` still says ready; the app then waits for the index forever. `pnpm verify doctor` reports it and names the `docker restart` command that brings it back.
- The analytics banner covers the bottom right at desktop, beside the dialog; it covered no control on 2026-12-15.
- The app also asks public L2 RPCs (`sepolia-rpc.scroll.io`) from the browser; CORS refuses them and the console logs errors. They do not stop the flow.
- Driven on 2026-12-15 at `99f65566f` (ensjs 6.0.0).
