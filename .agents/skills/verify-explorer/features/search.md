# Explorer search

`pnpm verify check <session> search` checks the landing input with external requests blocked. Run `pnpm verify check <session> search-results` in dev or preview for [live results and navigation](../../../../e2e/verification/explorer/search-results.spec.ts). This uses `gregskril.eth`, `nick.eth`, an address and a fresh label.

On mobile, selecting a sidebar result should close the sheet and reveal the destination heading.

Wait for the result description after typing. On mobile long labels are truncated. The desktop keyboard dialog has a separate combobox from the sidebar.
