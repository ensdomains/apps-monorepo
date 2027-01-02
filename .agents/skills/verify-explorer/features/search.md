# Explorer search

`pnpm verify check <session> search` checks the landing input with external requests blocked. Run `pnpm verify check <session> search-results` in dev or preview for [live results and navigation](../../../../e2e/verification/explorer/search-results.spec.ts). This uses `gregskril.eth`, `nick.eth`, an address and a fresh label.

**Known mobile issue:** selecting a sidebar result navigates to the name but can leave the Sidebar dialog open over the destination. The check asserts that the sheet closes. Report this failure with its screenshot. For an exploratory drive, dismiss the sheet to inspect the destination.

Wait for the result description after typing. On mobile long labels are truncated. The desktop keyboard dialog has a separate combobox from the sidebar.
