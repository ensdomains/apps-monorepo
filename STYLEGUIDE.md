# ENS Apps Monorepo Style Guide

What is specific to this repository: its stack, its layout, its shared helpers, its transactions, the older places a Must still allows, its performance budgets and its Biome setup.

The general rules, their tiers (🔴 Must, 🟡 Default, 🟢 Guideline) and how a rule is broken are the ENS Labs engineering styleguide in the wiki. A rule stands in one place: this file repeats none of them, and nothing here may contradict the wiki.

## The General Rules Are in the Wiki

A rule a tool checks comes back as a message of the lint tool (`pnpm -w lint:agent`), with the rule's name on the wiki's automated-rules pages. Every other general rule is on the wiki page for the work at hand. The pages, by their path in the wiki clone, each followed by its automated rules where it has them:

- Every change: `standards/engineering/core.md` (principles, tiers, breaking a rule); `standards/engineering/automated-rules.md`.
- Any TypeScript: `standards/engineering/typescript/README.md` and `standards/engineering/typescript/explicit-types.md`; `standards/engineering/typescript/automated-rules.md`, with the lists for TanStack Query, Valibot, Drizzle, Web3, Testing and Vite at its end.
- Components, hooks, effects, routing, error boundaries, performance, accessibility: `standards/engineering/typescript/libraries/react.md`; `standards/engineering/typescript/libraries/react-automated-rules.md`.
- Queries and other async state: `standards/engineering/typescript/libraries/tanstack-query.md`.
- Errors and `Result`s: `standards/engineering/typescript/libraries/neverthrow.md`; `standards/engineering/typescript/libraries/neverthrow-automated-rules.md`.
- State machines, stores and transaction flows: `standards/engineering/typescript/libraries/xstate.md`; `standards/engineering/typescript/libraries/xstate-automated-rules.md`.
- Contracts, wallets, writes, viem, wagmi and ENSjs: `standards/engineering/typescript/libraries/web3.md`.
- Styling with Tailwind, variants and icons: `standards/engineering/typescript/libraries/styling.md`; `standards/engineering/typescript/libraries/tailwind-automated-rules.md`.
- Tests: `standards/engineering/typescript/libraries/testing.md`.
- The Manager's server functions and routes (TanStack Start): `standards/engineering/typescript/libraries/tanstack-start.md`.
- Validation schemas: `standards/engineering/typescript/libraries/valibot.md`.
- The API worker's database: `standards/engineering/typescript/libraries/drizzle.md`.
- Reviewing a change: `standards/engineering/review-rigor.md`.

## Table of Contents

- [The General Rules Are in the Wiki](#the-general-rules-are-in-the-wiki)
- [Tech Stack Overview](#tech-stack-overview)
- [File Structure \& Organization](#file-structure--organization)
- [Where the Shared Helpers Live](#where-the-shared-helpers-live)
- [Transactions in This Repository](#transactions-in-this-repository)
- [Data Fetching with TanStack Query](#data-fetching-with-tanstack-query)
- [Web3 \& Blockchain Patterns](#web3--blockchain-patterns)
- [Performance Budgets](#performance-budgets)
- [Code Formatting \& Linting with Biome](#code-formatting--linting-with-biome)
- [Internal Documentation](#internal-documentation)

## Tech Stack Overview

The apps use these libraries; their versions are in `pnpm-workspace.yaml` and each `package.json`.

### Core Framework
- **React** - UI framework
- **TypeScript** - strict mode
- **Vite** - build tool
- **TanStack Start** - the Manager's server functions and routes

### State & Data Management
- **TanStack Query** - Server state management and caching
- **TanStack Router** - Type-safe routing with code splitting
- **XState** - State machines for complex workflows, and `@xstate/store-react` for stores
- **neverthrow** - Functional error handling with Result types
- **ts-pattern** - Pattern matching

### Web3 Stack
- **wagmi** - React hooks for Ethereum
- **viem** - TypeScript Ethereum library
- **@ensdomains/ensjs** - ENS protocol interactions
- **Custom wallet modal** - Wallet connection UI (EIP-6963 discovery + WalletConnect)

### UI & Styling
- **Tailwind CSS** - Utility-first CSS framework
- **Shadcn UI** - Components built on Radix UI (in `components/ui/`)
- **Radix UI** - Unstyled, accessible component primitives
- **class-variance-authority** - Type-safe variant styling
- **Lucide React** - Icons in both apps; the Manager also uses Material Symbols through `MSymbol` (`apps/manager/src/components/ui/material-symbol.tsx`)

### Testing & Quality
- **Vitest** - Unit testing framework
- **Biome** - Fast formatter and linter
- **Testing Library** - Component testing utilities

## File Structure & Organization

### Project Structure

```
src/                    # apps/manager/src and apps/portal/src
├── components/          # Shared UI components
│   ├── ui/             # Shadcn UI components (built on Radix) - Base primitives
│   ├── atoms/          # Manager only: small single-purpose components
│   └── molecules/      # Manager only: a few ui/* components combined
├── features/           # Feature-based modules
│   └── profile/
│       ├── components/ # Feature-specific components (not reused elsewhere)
│       ├── hooks/      # Feature-specific hooks and query options
│       └── utils/      # Feature-specific utilities
├── hooks/              # Shared custom hooks
├── lib/                # Shared library code
│   ├── constants/      # Portal only: app constants
│   ├── utils.ts        # cn
│   └── wagmi/          # Wagmi helpers (safeGetClient)
├── routes/             # TanStack Router route files
├── styles/             # Global styles
└── utils/              # Shared utility functions
```

**Component hierarchy**:
- **`ui/`** → Single-purpose primitives (Button, Input, Dialog)
- **`atoms/`, `molecules/`** (Manager) → Small compositions of `ui/` components, minimal logic
- **`features/*/components/`** → Feature-specific components, any complexity, not reused outside the feature

### File Naming Conventions 🟡 Default

- **React Components**: `PascalCase.tsx` (e.g., `GlobalBackButton.tsx`)
- **Utility Files**: `camelCase.ts` (e.g., `clipboard.ts`)
- **Hooks**: `use*.ts` (e.g., `useProfile.ts`)
- **Types**: `*.types.ts` (e.g., `MigrationSuccessDialog.types.ts`)
- **Handlers**: `*.handlers.ts` (e.g., `RpcSettingsDialog.handlers.ts`)
- **Helpers**: `*.helpers.ts`, pure logic beside the one component that uses it (e.g., `GlobalBackButton.helpers.ts`)
- **State Machines**: `*.machine.ts` (e.g., `registration.machine.ts`)
- **Mock Data**: `*.mock.ts` or `MOCK.ts` (e.g., `NameRow.mock.ts`)
- **Test Files**: `*.test.ts(x)` (e.g., `GlobalBackButton.helpers.test.ts`)
- **Route Files**: TanStack Router conventions (e.g., `$name.tsx`)

**Co-location with handlers:** a component's event handlers sit beside it, as `apps/portal/src/components/RpcSettingsDialog.handlers.ts` beside `RpcSettingsDialog.tsx`, with its test `RpcSettingsDialog.handlers.test.ts`.

### Mock Data Policy 🟡 Default

**All mock data must live in `*.mock.ts` or `MOCK.ts` files and be gated by dev flags.**

For example, the Manager's debug profiles live in `apps/manager/src/features/profile/MOCK.ts`, and `apps/manager/src/utils/debug-features.ts` loads them only when `DEBUG_FEATURES_ENABLED` is true (a dev build, or `VITE_ENABLE_DEBUG_FEATURES=true`), importing the file beside that flag so production builds leave it out.

**Dev flags in this repository:** `import.meta.env.DEV` (Vite's dev mode, used in both apps), and in the Manager `DEBUG_FEATURES_ENABLED` above.

## Where the Shared Helpers Live

The wiki names most of these helpers, some only by their role, and does not say where they live. This is where each is imported from:

| Import | Helpers |
| --- | --- |
| `@ens-apps/utils/neverthrow` | `TaggedError`, `ResultFn`, `fromSync` |
| `@ens-apps/utils/tanstack-query/neverthrow` | `resultQueryOptions`, `resultInfiniteQueryOptions`, `resultMutationOptions` |
| `@ens-apps/utils/tanstack-query/queryKey` | `createQueryKey`; `$qk`, the scope key builder (`$qk({ $scope: 'profile', $action: 'get_records' })`) |
| `@/lib/wagmi/helpers` (each app) | `safeGetClient`, the safe client accessor |
| `@/lib/utils` (each app) | `cn`, the one class helper |
| `@ens-apps/transaction-manager` | `transactionManager`, `scopeTransactionId`, `useAtomicBatchSupport` |
| `@/features/transaction-manager/helpers/intents` (portal) | `toEoaCustomIntent`, the intent for one call from a key-held account |
| `@/features/registry/utils/signer.helpers` (portal) | `createEOASigner`, the `Signer` for the connected wallet |

A tagged error is declared as `class ProfileNotFoundError extends TaggedError('ProfileNotFoundError')<{ name: string }> {}`.

Files that show them in use:

- `apps/portal/src/features/profile/hooks/useRecords.ts`: a query resource end to end, with an ENSjs read wrapped in a `ResultFn`
- `apps/portal/src/features/registry/hooks/useNameRegistryDiscovery.ts`: the same with a typed error cause
- `packages/l2-primary/src/utils/setReverseName.ts`: a request builder
- `apps/portal/src/features/renew/hooks/useRenewalTransactions.ts`: dependent writes for the step runner

## Transactions in This Repository

### Every Write Goes Through the Transaction Manager 🔴 Must

The rule is in the wiki's `standards/engineering/typescript/libraries/web3.md`. In this repository a write is built as an intent and started with `transactionManager.startTransaction` and a `Signer`; the app's step runner shows its progress (`TransactionModal` in the portal).

The rule still tolerates the older direct writes below, which predate it. Each is to be moved to the transaction manager, and no place is added to this list; any other direct write breaks the rule:

- Setting an L2 primary name: `apps/portal/src/features/reverse-resolution/hooks/useSetL2ReverseName.ts`
- Renewing ENSv1 names in their grace period, USDC approval included: `apps/manager/src/features/migration/service/graceRenewal.ts`
- Claiming the commemorative NFT: `apps/manager/src/features/migration/commemorative-nft/contract.ts`
- Revoking a migration operator approval: `apps/manager/src/features/migration/components/revokeMigrationApproval.ts`
- Withdrawing leftover funds from the smart account: `apps/manager/src/features/wallet/service/leftoverFunds.ts`
- Revoking the smart account's sessions: `packages/smart-account/src/providers/rhinestone/revoke-sessions.ts`

For dependent writes in this repository, see [Combining Multiple Requests](#combining-multiple-requests).

## Data Fetching with TanStack Query

### File Organization for Queries

A feature's query functions and their option factories live in its `hooks/` folder, as `apps/portal/src/features/profile/hooks/useProfile.ts` (`getProfile`, `getProfileQueryOptions`) and `useRecords.ts` beside it; a component passes the factory's result to `useQuery`.

**File naming**: Keep `use*.ts` convention even though they export query options, not hooks. This maintains consistency and groups query-related code in the `hooks/` folder.

## Web3 & Blockchain Patterns

### Contract Interaction Patterns

ENS contract ABIs, calls and addresses come from ENSjs: the rule (🔴 Must) is in the wiki's `standards/engineering/typescript/libraries/web3.md`.

Local ENS ABIs and addresses already on `main` before this rule (for example `packages/transaction-manager/src/contracts/abis/`, `packages/migration/src/contracts/abis.ts`, `apps/manager/src/features/migration/contracts/abis.ts`, `packages/l2-primary/src/v1/L2ReverseRegistrar.ts`) are grandfathered: each moves to ENSjs once ENSjs covers it. The rule applies to added lines: a change that adds an ENS ABI fragment or a copied ENS address breaks it, even in a file that already holds one.

### Combining Multiple Requests

Dependent writes follow the rule in the wiki's `standards/engineering/typescript/libraries/web3.md`. In the portal the step runner is `TransactionModal`: it calls a step's `onDone` once that step's transaction succeeds. A flow's transaction ids come from `scopeTransactionId` with the attempt's scope from `useFlowAttempt`, since a fixed id would match the previous attempt's finished actor; whether the wallet can batch atomically comes from `useAtomicBatchSupport(chainId)`, fixed when the flow starts. A full flow is `apps/portal/src/features/renew/hooks/useRenewalTransactions.ts`.

## Performance Budgets

How to measure and when to optimise is in the wiki's `standards/engineering/typescript/libraries/react.md`. This repository's targets, which no tool checks today:

- **Initial render** - under 100 ms for most components
- **Bundle size** - route chunks under 200 KB gzipped

## Code Formatting & Linting with Biome

Format and lint with Biome, one tool for both (🔴 Must). Its settings are in `biome.jsonc` at the root, with overrides in `apps/manager/biome.jsonc` and `workers/api-worker/biome.jsonc`. The formatter's layout and the lint rules stand on the wiki's automated-rules pages; the settings say which of them this repository checks.

### Running Biome

```bash
pnpm biome check --write .  # Format + lint + fix
pnpm biome format --write . # Format only
```

### Editor Settings

The repository ships editor settings that make Biome the formatter: `.vscode/settings.json` (format on save, imports organized), `.vscode/extensions.json` (recommends the Biome extension) and `.zed/settings.json`.

### Ignoring Biome Rules

A suppression is a comment on the line before, as in `apps/manager/src/components/HcaFundingConfirmDialog.tsx:167`:

```tsx
// biome-ignore lint/suspicious/noArrayIndexKey: static cost lines, never reordered
key={index}
```

## Internal Documentation

- `CLAUDE.md` - Main development guidelines, and how to reach the wiki
- `docs/CODING_GUIDELINES.md` - Coding philosophy
- `packages/transaction-manager/docs/` - Transaction flow architecture
- `BEHAVIOUR.md` files beside the features they describe (`git ls-files '*BEHAVIOUR.md'`)
