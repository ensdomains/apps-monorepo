import eslintReact from '@eslint-react/eslint-plugin'
import query from '@tanstack/eslint-plugin-query'
import type { ESLint, Linter } from 'eslint'
import testingLibrary from 'eslint-plugin-testing-library'
import tseslint from 'typescript-eslint'
import { agentPlugin } from '../rules/index.ts'
import { typescriptEslintPlugin } from './namingConvention.ts'
import { TEST_LIKE_GLOBS } from './testLike.ts'

const TYPED_FILES = ['**/*.ts', '**/*.tsx', '**/*.mts', '**/*.cts']
const TEST_FILES = [
  '**/*.test.ts',
  '**/*.test.tsx',
  '**/*.spec.ts',
  '**/*.spec.tsx',
]

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null

/** An object whose every rule has a create function, which is what ESLint runs. */
export const isPlugin = (value: unknown): value is ESLint.Plugin =>
  isRecord(value) &&
  isRecord(value.rules) &&
  Object.values(value.rules).every(
    (rule) => isRecord(rule) && typeof rule.create === 'function',
  )

/**
 * The TanStack Query plugin and the agent rules type their rules with
 * typescript-eslint's RuleModule, which ESLint 10's Plugin type does not
 * accept although ESLint runs them unchanged, so each is checked when the
 * configuration is built. Only a broken install fails the check.
 */
export const asPlugin = (name: string, plugin: unknown): ESLint.Plugin => {
  if (isPlugin(plugin)) return plugin
  throw new TypeError(
    `${name} is not an ESLint plugin: a rule has no create function`,
  )
}

/**
 * The workspace packages that can import invariant: utils itself and every
 * package that depends on @ens-apps/utils. test/config.test.ts keeps the list
 * equal to the package.json files.
 */
export const INVARIANT_PACKAGES: ReadonlyArray<string> = [
  'apps/manager',
  'apps/portal',
  'packages/dev-migration-tool',
  'packages/dev-time-travel',
  'packages/indexer',
  'packages/migration',
  'packages/smart-account',
  'packages/transaction-manager',
  'packages/utils',
  'packages/weave-loader',
  'workers/api-worker',
]

const BOOLEAN_NAME =
  '^(?:(?:is|has|should|can)[0-9]*[A-Z]|(?:IS|HAS|SHOULD|CAN)_[A-Z0-9_]+$)'

/** Boolean attributes of the DOM and of Radix, which a class field may mirror. */
const DOM_BOOLEAN_NAMES =
  '^(?:_.*|disabled|checked|required|readOnly|open|hidden|selected|multiple|autoFocus|autoPlay|controls|loop|muted|playsInline|defaultChecked|defaultOpen|indeterminate|inert|draggable|spellCheck|noValidate|formNoValidate|allowFullScreen|async|defer|reversed|modal|asChild|forceMount)$'

/**
 * The ESLint half of agent-lint: only rules that need type information,
 * scope analysis or comments, which Biome cannot express. Everything Biome
 * can check lives in biome/agent.jsonc.
 */
export const eslintConfig = (root: string): ReadonlyArray<Linter.Config> => [
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/.wrangler/**',
      '**/*.gen.ts',
      '**/*.gen.d.ts',
      '**/worker-configuration.d.ts',
      '**/packages/agent-lint/fixtures/**',
      '**/packages/agent-lint/test/rule-fixtures/**',
    ],
  },
  {
    files: TYPED_FILES,
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        projectService: true,
        tsconfigRootDir: root,
        ecmaFeatures: { jsx: true },
      },
    },
    linterOptions: {
      reportUnusedDisableDirectives: 'off',
      reportUnusedInlineConfigs: 'off',
    },
    plugins: {
      '@typescript-eslint': asPlugin(
        'typescript-eslint',
        typescriptEslintPlugin,
      ),
      '@eslint-react': eslintReact,
      '@tanstack/query': asPlugin('@tanstack/eslint-plugin-query', query),
      agent: asPlugin('the agent rules', agentPlugin),
      'testing-library': testingLibrary,
    },
  },
  {
    // Source code: test-like files are exempt from these.
    files: TYPED_FILES,
    ignores: [...TEST_LIKE_GLOBS],
    rules: {
      // core.md "Type-safety first" (no unchecked cast around a type error,
      // Must).
      'agent/no-unchecked-cast': 'error',
      // TypeScript README: camelCase values and functions, PascalCase types,
      // UPPER_SNAKE constants; booleans are prefixed is, has, should or can.
      '@typescript-eslint/naming-convention': [
        'error',
        {
          // A component held in a variable or a parameter is PascalCase.
          selector: 'variable',
          format: ['camelCase', 'PascalCase', 'UPPER_CASE'],
          leadingUnderscore: 'allowSingleOrDouble',
        },
        {
          selector: 'function',
          format: ['camelCase', 'PascalCase'],
          leadingUnderscore: 'allowSingleOrDouble',
        },
        {
          selector: 'parameter',
          format: ['camelCase', 'PascalCase'],
          leadingUnderscore: 'allowSingleOrDouble',
        },
        { selector: 'typeLike', format: ['PascalCase'] },
        {
          // A destructured name is the source object's.
          selector: ['variable', 'parameter'],
          modifiers: ['destructured'],
          format: null,
        },
        {
          // A class field, unless it mirrors a DOM attribute.
          selector: ['classProperty', 'parameterProperty', 'accessor'],
          types: ['boolean'],
          format: null,
          custom: { regex: BOOLEAN_NAME, match: true },
          filter: { regex: DOM_BOOLEAN_NAMES, match: false },
        },
        {
          selector: ['variable', 'parameter'],
          types: ['boolean'],
          format: null,
          custom: { regex: BOOLEAN_NAME, match: true },
          // An underscore name marks a value deliberately left unused.
          filter: { regex: '^_', match: false },
        },
        {
          // A destructured name is the source object's, such as a prop.
          selector: ['variable', 'parameter'],
          modifiers: ['destructured'],
          types: ['boolean'],
          format: null,
          filter: { regex: '^_', match: false },
        },
      ],
      // react.md: no && whose left side can render 0, NaN or 0n.
      '@eslint-react/no-leaked-conditional-rendering': 'error',
      // react.md: the same for a branded number or bigint, which that rule reads as an object.
      'agent/no-leaked-branded-number': 'error',
      // TypeScript README and react.md: a test for one variant of a state takes match.
      'agent/match-state-variants': 'error',
      // core.md and the TypeScript README: never mutate shared state.
      'agent/no-shared-mutation': 'error',
      // react.md: helpers that use nothing from their component live at module scope.
      'agent/hoist-pure-helpers': 'error',
      // react.md, tanstack-query.md, xstate.md and web3.md: no fetch, request or transaction start from an effect through a helper.
      'agent/no-effect-helper-io': 'error',
      // tanstack-query.md: no effect reacts to a mutation's state, also one a
      // custom use…Mutation hook made.
      'agent/no-effect-on-mutation-result': 'error',
      // tanstack-query.md and web3.md: no network or chain read while a component or hook renders.
      'agent/no-read-in-render': 'error',
      // tanstack-query.md: each resource is an options factory.
      '@tanstack/query/prefer-query-options': 'error',
      // neverthrow.md and core.md: never discard a failure Result.
      'agent/must-use-result': 'error',
      // TypeScript README "Type-safety: strict and no holes": an exported
      // function that returns a plain value states its return type.
      'agent/exported-plain-return-type': 'error',
      // web3.md: on-chain quantities stay bigint.
      'agent/no-number-on-bigint': 'error',
      // tanstack-query.md: a key factory's params are one object type, never a
      // single value, an array or a tuple.
      'agent/query-key-params-object': 'error',
      // styling.md: size icons with size-* classes.
      'agent/icon-size-classes': 'error',
      // core.md and the TypeScript README: no let reassigned across several steps.
      'agent/no-reassigned-let': 'error',
      // tanstack-query.md: a Result-returning queryFn goes through resultQueryOptions.
      'agent/result-query-fn-wrapper': 'error',
      // neverthrow.md: every member of a Result error channel is a tagged error, also when inferred.
      'agent/tagged-error-channel': 'error',
      // web3.md: a TaggedError that wraps an ENSjs call types its cause with
      // the function's ENSjs ErrorType.
      'agent/ensjs-error-cause': 'error',
      // drizzle.md: a column type that shared-schema exports is imported, not re-spelled.
      'agent/shared-schema-types': 'error',
      // TypeScript README and core.md: names say what a value means, not its
      // type, an abbreviation or a placeholder.
      'agent/no-vague-names': 'error',
      // tanstack-query.md › Define data as query-options factories, not custom
      // hook wrappers: a use… hook that only returns a query hook’s result,
      // without a comment giving the reason.
      'agent/no-wrapper-query-hook': 'error',
      // tanstack-query.md: a query client this file does not make itself takes a
      // resource's options factory, not an inline queryKey or queryFn.
      'agent/client-query-options': 'error',
      // web3.md: in a flow whose Result return type is inferred, a client
      // comes from the safe accessor, not from a bare wagmi getter.
      'agent/safe-client-accessor-inferred': 'error',
      // TypeScript automated rules, no-deprecated-apis: no API that its
      // library, or our own code, marks as deprecated.
      '@typescript-eslint/no-deprecated': 'error',
    },
  },
  {
    // drizzle.md: outside its database folder, the API worker reaches a table
    // as TABLE.name or schema.name from the connection module, never by
    // importing it from one schema file.
    files: ['**/workers/api-worker/src/**/*.{ts,tsx,mts,cts}'],
    ignores: [...TEST_LIKE_GLOBS, '**/workers/api-worker/src/core/database/**'],
    rules: { 'agent/tables-through-registry': 'error' },
  },
  {
    // tanstack-query.md: each query's error is handled on its own, also where
    // a component copied it into a name of its own.
    files: ['**/*.tsx'],
    ignores: [...TEST_LIKE_GLOBS],
    rules: { 'agent/independent-query-errors': 'error' },
  },
  {
    // react.md "Measure before optimising": no useCallback for a function
    // that plain DOM elements only get as an event handler, since they are
    // neither a memoised child nor a hook's dependency list. shadcn's own
    // components in components/ui are left as generated.
    files: ['**/*.tsx'],
    ignores: [...TEST_LIKE_GLOBS, '**/components/ui/**'],
    rules: { 'agent/no-callback-for-html': 'error' },
  },
  {
    // react.md "Use route-level error boundaries": route error screens offer
    // a way out, routers log caught errors, no boundary wraps the whole app.
    files: ['**/apps/**/*.ts', '**/apps/**/*.tsx'],
    ignores: [...TEST_LIKE_GLOBS],
    rules: { 'agent/route-error-recovery': 'error' },
  },
  {
    // core.md "Errors as values": test helpers such as e2e stand-ins are held
    // to it too, since a dropped failure there hides a broken test.
    files: TYPED_FILES,
    ignores: [
      '**/*.test.*',
      '**/*.spec.*',
      '**/*.stories.tsx',
      '**/*.mock.ts',
      '**/*.mocks.ts',
      '**/MOCK.ts',
      '**/_fixtures/**',
      '**/*.fixture.ts',
      '**/*.test-d.ts',
    ],
    rules: { 'agent/no-silent-fallback': 'error' },
  },
  {
    // core.md "Errors as values": a throw is an invariant or what a library
    // expects, in the packages that can import invariant. Tests, e2e code,
    // test helpers, build config and scripts may throw, and so may the
    // helpers that throw for everyone else: invariant and the Result adapters
    // for neverthrow, TanStack Query and XState.
    files: INVARIANT_PACKAGES.map((dir) => `**/${dir}/**/*.{ts,tsx,mts,cts}`),
    ignores: [
      ...TEST_LIKE_GLOBS,
      '**/scripts/**',
      '**/*.config.*',
      '**/packages/agent-lint/**',
      // A standalone debug app inside the Manager, not shipped code.
      '**/apps/manager/rhinestone-browser-debug/**',
      '**/packages/utils/src/invariant.ts',
      '**/packages/utils/src/neverthrow/**',
      '**/packages/utils/src/tanstack-query/neverthrow/**',
      '**/packages/utils/src/xstate/**',
    ],
    rules: {
      'agent/no-throw': 'error',
      // neverthrow.md "Result for sync, ResultAsync for async" and "The
      // generator runner does not catch", core.md "Errors as values": no
      // rejection leaves a fallible function.
      'agent/no-escaping-rejection': 'error',
    },
  },
  {
    // web3.md "Every write goes through the transaction manager": in
    // components and use* hooks, the plugin no-chained-writes' ground, a write
    // chained after a mutation whose function writes.
    files: ['**/*.tsx', '**/use*.ts'],
    ignores: [...TEST_LIKE_GLOBS, '**/rhinestone-browser-debug/**'],
    rules: { 'agent/no-chained-mutation-writes': 'error' },
  },
  {
    // styling.md "Design tokens over arbitrary values": a bracketed value
    // passes only with a comment beside it that names it and says why.
    files: ['**/*.ts', '**/*.tsx'],
    ignores: ['**/*.test.*', '**/*.spec.*', '**/e2e/**', '**/*.stories.tsx'],
    rules: { 'agent/no-arbitrary-tailwind': 'error' },
  },
  {
    // STYLEGUIDE "Accessibility", Greptile button-type-attr: the shadcn Button
    // renders a native button with no default type. shadcn's own components
    // in components/ui are left as generated.
    files: ['**/*.tsx'],
    ignores: [...TEST_LIKE_GLOBS, '**/components/ui/**'],
    rules: { 'agent/button-type': 'error' },
  },
  {
    // STYLEGUIDE "Number of Props" and react.md: a component takes at most
    // ten props. shadcn's own components in components/ui are left as
    // generated.
    files: ['**/*.tsx'],
    ignores: [...TEST_LIKE_GLOBS, '**/components/ui/**'],
    rules: { 'agent/max-component-props': 'error' },
  },
  {
    // react.md "Split components by complexity, not by line count": a file
    // exports one component, where agent/max-component-props looks.
    files: ['**/*.tsx'],
    ignores: [...TEST_LIKE_GLOBS, '**/components/ui/**'],
    rules: { 'agent/one-exported-component': 'error' },
  },
  {
    // TypeScript README "Type-safety: strict and no holes": a ts-expect-error
    // or ts-ignore directive carries its reason, in tests too
    // (suppression-with-reason); a ts-nocheck directive suppresses a whole
    // file, which no reason excuses.
    files: TYPED_FILES,
    rules: {
      '@typescript-eslint/ban-ts-comment': [
        'error',
        {
          'ts-expect-error': 'allow-with-description',
          'ts-ignore': 'allow-with-description',
          'ts-nocheck': true,
          'ts-check': false,
          minimumDescriptionLength: 3,
        },
      ],
    },
  },
  {
    // STYLEGUIDE "File Naming Conventions": a file holding a Vitest suite is
    // named *.test.ts or *.test.tsx. The rule judges test files' names, so it
    // runs on every file, tests included.
    files: ['**/*.ts', '**/*.tsx'],
    rules: { 'agent/test-file-name': 'error' },
  },
  {
    files: TEST_FILES,
    // Testing Library's own queries only: a helper or a Durable Object's
    // getByName is not a query with a findBy form.
    settings: { 'testing-library/custom-queries': 'off' },
    rules: {
      // testing.md: query the way a user does, and wait with findBy.
      'agent/no-foreign-testid': 'error',
      'testing-library/prefer-find-by': 'error',
      // testing.md: the braced and unawaited waitFor forms prefer-find-by misses.
      'agent/find-by-in-wait-for': 'error',
    },
  },
  {
    // testing.md: drive interaction with userEvent. Only the Explorer and the
    // Manager have @testing-library/user-event installed;
    // test/userEventProjects.test.ts keeps these paths equal to the projects
    // that install it.
    files: [
      '**/apps/portal/**/*.test.ts',
      '**/apps/portal/**/*.test.tsx',
      '**/apps/portal/**/*.spec.ts',
      '**/apps/portal/**/*.spec.tsx',
      '**/apps/manager/**/*.test.ts',
      '**/apps/manager/**/*.test.tsx',
      '**/apps/manager/**/*.spec.ts',
      '**/apps/manager/**/*.spec.tsx',
    ],
    rules: { 'testing-library/prefer-user-event': 'error' },
  },
]

/** The rules above that read types, so they need a tsconfig that covers the file. */
const TYPED_RULES: ReadonlyArray<string> = [
  'agent/no-unchecked-cast',
  '@typescript-eslint/naming-convention',
  '@eslint-react/no-leaked-conditional-rendering',
  'agent/no-leaked-branded-number',
  'agent/match-state-variants',
  'agent/no-shared-mutation',
  'agent/no-effect-helper-io',
  'agent/no-chained-mutation-writes',
  'agent/no-effect-on-mutation-result',
  'agent/no-read-in-render',
  'agent/must-use-result',
  'agent/exported-plain-return-type',
  'agent/no-number-on-bigint',
  'agent/query-key-params-object',
  'agent/result-query-fn-wrapper',
  'agent/tagged-error-channel',
  'agent/ensjs-error-cause',
  'agent/shared-schema-types',
  'agent/tables-through-registry',
  'agent/client-query-options',
  'agent/safe-client-accessor-inferred',
  '@typescript-eslint/no-deprecated',
  'agent/independent-query-errors',
  'agent/route-error-recovery',
  'agent/no-throw',
  'agent/no-escaping-rejection',
]

/**
 * `eslintConfig` for a file that no tsconfig covers: parsed without a project,
 * and with the rules that read types switched off.
 */
export const untypedEslintConfig = (
  root: string,
): ReadonlyArray<Linter.Config> => [
  ...eslintConfig(root),
  {
    files: TYPED_FILES,
    languageOptions: { parserOptions: { projectService: false } },
    rules: Object.fromEntries(TYPED_RULES.map((id) => [id, 'off'] as const)),
  },
]
