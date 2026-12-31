import {
  AST_NODE_TYPES,
  type TSESLint,
  type TSESTree,
} from '@typescript-eslint/utils'
import { createRule } from './create.ts'

/** Vitest's names for a suite or a test. */
const SUITE_NAMES: ReadonlySet<string> = new Set(['describe', 'it', 'test'])

/** Vitest's modifiers read as a property: `describe.skip(…)`, `it.concurrent.each(…)`. */
const MODIFIERS: ReadonlySet<string> = new Set([
  'each',
  'for',
  'skip',
  'only',
  'todo',
  'concurrent',
  'sequential',
  'shuffle',
  'fails',
  'skipIf',
  'runIf',
])

/** Vitest's modifiers called before the test itself: `describe.each(rows)('…', …)`, `it.skipIf(flag)('…', …)`. */
const CALLED_MODIFIERS: ReadonlySet<string> = new Set([
  'each',
  'for',
  'skipIf',
  'runIf',
])

/**
 * A test file, a type test (`*.test-d.ts`, `*.spec-d.ts`) or a benchmark
 * (`*.bench.ts`, `*.benchmark.ts`): Vitest's own names for the last two.
 */
const EXEMPT_NAME = /\.(?:test|test-d|spec-d|bench|benchmark)\./u

const SCRIPT_EXTENSION = /\.tsx?$/u

const baseName = (path: string): string =>
  path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1)

/**
 * The name the file takes, keeping its own extension: `flow.spec.ts` and
 * `flow.ts` both become `flow.test.ts`, `Card.tsx` becomes `Card.test.tsx`.
 */
const testName = (name: string): string => {
  const extension = SCRIPT_EXTENSION.exec(name)?.[0] ?? '.ts'
  return `${name.slice(0, -extension.length).replace(/\.spec$/u, '')}.test${extension}`
}

const propertyName = (member: TSESTree.MemberExpression): string | undefined =>
  !member.computed && member.property.type === AST_NODE_TYPES.Identifier
    ? member.property.name
    : undefined

/**
 * The name a test call's callee starts from: `describe` of `describe(…)`,
 * `it.skip(…)`, `test.concurrent.each(rows)(…)` or `it.runIf(flag)(…)`. Any
 * other callee, such as `test.extend(…)` or `test.describe(…)`, has none.
 */
const calleeRoot = (callee: TSESTree.Node): TSESTree.Identifier | undefined => {
  if (callee.type === AST_NODE_TYPES.Identifier) return callee
  if (callee.type === AST_NODE_TYPES.MemberExpression) {
    const modifier = propertyName(callee)
    return modifier !== undefined && MODIFIERS.has(modifier)
      ? calleeRoot(callee.object)
      : undefined
  }
  if (
    callee.type === AST_NODE_TYPES.CallExpression &&
    callee.callee.type === AST_NODE_TYPES.MemberExpression
  ) {
    const modifier = propertyName(callee.callee)
    return modifier !== undefined && CALLED_MODIFIERS.has(modifier)
      ? calleeRoot(callee.callee)
      : undefined
  }
  return undefined
}

/** `import { test } from 'vitest'`, also as `import { test as check } from 'vitest'`. */
const isVitestImport = (definition: TSESLint.Scope.Definition): boolean => {
  if (
    definition.type !== 'ImportBinding' ||
    definition.node.type !== AST_NODE_TYPES.ImportSpecifier ||
    definition.parent.type !== AST_NODE_TYPES.ImportDeclaration
  ) {
    return false
  }
  const imported = definition.node.imported
  const importedName =
    imported.type === AST_NODE_TYPES.Identifier ? imported.name : imported.value
  return (
    definition.parent.source.value === 'vitest' &&
    definition.parent.importKind !== 'type' &&
    definition.node.importKind !== 'type' &&
    SUITE_NAMES.has(importedName)
  )
}

/**
 * A suite or test name Vitest gives: imported from `vitest`, or a global no
 * declaration in the file resolves, as `globals: true` provides. A name
 * declared or imported from anywhere else, such as Playwright's `test` or
 * `node:test`, is not Vitest's.
 */
const isVitestName = (
  identifier: TSESTree.Identifier,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  const reference = sourceCode
    .getScope(identifier)
    .references.find((candidate) => candidate.identifier === identifier)
  if (reference === undefined) return false
  const variable = reference.resolved
  if (variable === null || variable.defs.length === 0) {
    return SUITE_NAMES.has(identifier.name)
  }
  return variable.defs.every(isVitestImport)
}

/** A module-level statement that calls a Vitest suite or test. */
const isSuiteStatement = (
  statement: TSESTree.ProgramStatement,
  sourceCode: Readonly<TSESLint.SourceCode>,
): boolean => {
  if (
    statement.type !== AST_NODE_TYPES.ExpressionStatement ||
    statement.expression.type !== AST_NODE_TYPES.CallExpression
  ) {
    return false
  }
  const root = calleeRoot(statement.expression.callee)
  return root !== undefined && isVitestName(root, sourceCode)
}

/**
 * STYLEGUIDE.md "File Naming Conventions" (test files are `*.test.ts(x)`): a
 * `.ts` or `.tsx` file whose name has no `.test.` holds no module-level call
 * of a Vitest `describe`, `it` or `test`, bare or through a modifier. A call
 * inside a function (a shared suite helper), `beforeEach` or `vi` in a setup
 * file, Playwright's or `node:test`'s `test`, type tests (`*.test-d.ts`,
 * `*.spec-d.ts`) and benchmarks (`*.bench.ts`, `*.benchmark.ts`) pass. One
 * finding per file, on the first call.
 */
export const testFileName = createRule({
  name: 'test-file-name',
  meta: {
    type: 'suggestion',
    docs: {
      description:
        'A file holding a Vitest suite is named *.test.ts or *.test.tsx; type tests and benchmarks keep their own names',
    },
    messages: {
      testFileName:
        'Name this file {{name}}: a file holding a Vitest suite is named *.test.ts or *.test.tsx; type tests and benchmarks keep their own names.',
    },
    schema: [],
  },
  create(context) {
    const name = baseName(context.filename)
    if (!SCRIPT_EXTENSION.test(name) || EXEMPT_NAME.test(name)) return {}
    return {
      Program(program) {
        const suite = program.body.find((statement) =>
          isSuiteStatement(statement, context.sourceCode),
        )
        if (suite !== undefined) {
          context.report({
            node: suite,
            messageId: 'testFileName',
            data: { name: testName(name) },
          })
        }
      },
    }
  },
})
