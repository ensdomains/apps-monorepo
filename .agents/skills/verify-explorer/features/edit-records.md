# Edit records

The owner of a name changes a text record in the editor at `/<name>/edit-records`, reached by the `Edit records` link of the records page. The editor queues changes in a bar (`Save N change` or `Save N changes`); saving opens a transaction dialog with one wallet request, then the app shows `Syncing changes...` until bigname has the change and returns to `/<name>/records` with the new value. A wallet that is not the owner sees no link and `Permission Denied` in the editor; with no wallet the editor shows `Wallet not connected`. It needs the wallet, so it runs on a stack run, on a name the run registered.

## Sub-features

- `edit-add` adds a text record (type, key, value) through `Add record` and saves it; the records page lists it, also after a reload.
- `edit-change` changes an existing value in its row of the editor and saves it.
- `edit-onchain` has the name's resolver and bigname return the saved value.
- `edit-stranger` gives another account no link, `Permission Denied` in the editor, and a resolver that refuses the write.
- `edit-disconnected` gives no wallet no link and `Wallet not connected` in the editor.

## How to get to it (user POV)

- The name page, sidebar `Records` (mobile: the `Records set N` card), then `Edit records`.
- Direct URL `/<name>/edit-records` (the way in for the stranger and with no wallet).
- The `Address Resolution` page edits address records (this file maps text records only).

## Driving it with drive.mjs

Preconditions:

- A stack run whose doctor passed and a name the run registered (`registration.md`): ENSv2, owner `accounts[0]`, its own resolver. Every drive passes `--wallet` and `--path /<label>.eth`; the script is written for each run, outside the skill folder.
- Owner drive at one viewport (a second would save again); the stranger drive writes nothing and can run at both. On 2026-12-15 the owner drive took 24 s, the stranger 7 s per viewport.

- **Open.** `connectWallet()`, open `/<label>.eth`, click `getByRole('listitem').getByRole('link', { name: /(^|\s)Records$/ })`, then `getByRole('main').getByRole('link', { name: 'Edit records' })`. The URL is `/<label>.eth/edit-records`.
- **Add (`edit-add`).** `getByLabel('Type', { exact: true }).selectOption('text')` (the `Key` field appears only after the type), `getByLabel('Key', { exact: true }).fill('description')`, `getByLabel('Value', { exact: true }).fill(<value>)`, click `getByRole('button', { name: 'Add record' })`; `getByRole('button', { name: 'Save 1 change' })` shows. Click it, then drive the dialog `page.locator('[data-slot="dialog-content"]')` as in `registration.md` (approve what waits in the wallet, `Open wallet`, enabled `Start|Next|Done`) until the console reports `Transaction tx-save-resolver-records` (the id may carry a suffix) `state: success`; one transaction. Within 60 s the URL is `/<label>.eth/records` and `getByRole('row', { name: /^text description / })` holds the value, also after `page.reload()`.
- **Change (`edit-change`).** `Edit records` again; fill the textbox of the row `getByRole('row').filter({ hasText: 'description' }).filter({ has: page.getByRole('textbox') })` with a new value; `Save 1 change`; save as above. The records page shows the new value and not the old one.
- **On the chain (`edit-onchain`).** `pnpm --silent verify api <session> /v1/names/<label>.eth` gives `resolver.address`, `namehash` and `records.texts.description`. A direct `text(bytes32,string)` on an ENSv2 resolver reverts; read through `resolve(bytes,bytes)`: the name in DNS wire format, `0x` + `printf '%02x' ${#label}` + `printf '%s' <label> | xxd -p` + `0365746800`; the data from `pnpm --silent verify cast <session> calldata 'text(bytes32,string)' <namehash> description`; then `pnpm --silent verify cast <session> call <resolver> 'resolve(bytes,bytes)(bytes)' <dns name> <data>` returns an ABI-encoded string whose bytes after the 64-byte head decode with `xxd -r -p` to the value on the page.
- **Stranger (`edit-stranger`).** Open `/`, call `switchAccount(3)`, then `connectWallet()`. Under `Your names`, check `getByRole('button', { name: /^Wallet menu for / })` for the active account's primary name or shortened address (`0x90F…906`). On a name page, the same button is in the desktop sidebar footer or the mobile `Sidebar` sheet after clicking `Open navigation`.
  The records page has no `Edit records` link. `/<label>.eth/edit-records` shows `Permission Denied` and `You don't have permission to edit records for`, with no `Add record` and no `Save N change`. `wallet.jsonl` holds the two connect approvals only. On the chain, `pnpm --silent verify cast <session> call --from <accounts[3]> <resolver> 'setText(bytes,string,string)' <dns name> description x` reverts with `EACUnauthorizedAccountRoles`. The same `--from <accounts[0]>` returns `0x` (`cast call` writes nothing).
- **No wallet (`edit-disconnected`).** Before connecting: the records page shows the row and no `Edit records` link; `/<label>.eth/edit-records` shows `Wallet not connected` and no `Add record`.
- **Proof.** `video.webm` and the screenshots of the queued change, the saved and the changed value after the reload, `Permission Denied` per viewport; `wallet.jsonl` with one `eth_sendTransaction` per save; the `evidence/chain/` files.

## Gotchas

- A name from before the copy's start, or on a resolver its owner holds no roles on, is refused by the editor or shows `No resolver set`: use the run's own name.
- Saving waits for bigname; a stopped runner (`SKILL.md`, Stack mode, Limits) makes `Syncing changes...` last forever.
- After `switchAccount()` the app shows a `Funding wallet` toast at the top right; it covers no control.
- Driven on 2026-12-15 and again with `switchAccount()`.
