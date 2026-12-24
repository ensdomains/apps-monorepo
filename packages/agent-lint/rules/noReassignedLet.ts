import {
  AST_NODE_TYPES,
  type TSESLint,
  type TSESTree,
} from '@typescript-eslint/utils'
import { match } from 'ts-pattern'
import { isFunction } from './ast.ts'
import { createRule } from './create.ts'

type Node = TSESTree.Node

/**
 * The most writes on the paths through a statement, by how each path ends:
 * running on to the next statement, jumping out with `break` or `continue`,
 * or leaving the function with `return` or `throw`. `NONE` marks an ending
 * no path has.
 */
type Paths = {
  readonly through: number
  readonly jump: number
  readonly leave: number
}

const NONE = Number.NEGATIVE_INFINITY

const STEP: Paths = { through: 0, jump: NONE, leave: NONE }

/** A `let` in a `for` head is the loop's own counter or binding. */
const isLoopHead = (declaration: TSESTree.VariableDeclaration): boolean => {
  const parent = declaration.parent
  return (
    (parent.type === 'ForStatement' && parent.init === declaration) ||
    ((parent.type === 'ForInStatement' || parent.type === 'ForOfStatement') &&
      parent.left === declaration)
  )
}

/** The node and every node above it, nearest first. */
const lineage = (node: Node): ReadonlyArray<Node> => {
  const parent = node.parent
  // The program node's parent is null.
  return parent === undefined || parent === null
    ? [node]
    : [node, ...lineage(parent)]
}

const lowestCommonAncestor = (nodes: ReadonlyArray<Node>): Node | undefined => {
  const [first, ...rest] = nodes
  if (first === undefined) return undefined
  const others = rest.map((node) => new Set(lineage(node)))
  return lineage(first).find((candidate) =>
    others.every((above) => above.has(candidate)),
  )
}

/** The child of `ancestor` on the way down to `node`. */
const childToward = (node: Node, ancestor: Node): Node =>
  node.parent === ancestor || node.parent === undefined
    ? node
    : childToward(node.parent, ancestor)

const sum = (counts: ReadonlyArray<number>): number =>
  counts.reduce((total, count) => total + count, 0)

/** Writes inside one expression; the two arms of a ternary count as one. */
const writesInExpression = (writes: ReadonlyArray<Node>): number => {
  const common = lowestCommonAncestor(writes)
  if (writes.length < 2 || common === undefined) return writes.length
  const children = [
    ...new Set(writes.map((write) => childToward(write, common))),
  ]
  const counted = children.map((child) => ({
    child,
    count: writesInExpression(
      writes.filter((write) => childToward(write, common) === child),
    ),
  }))
  const isArm = (child: Node): boolean =>
    common.type === 'ConditionalExpression' &&
    (child === common.consequent || child === common.alternate)
  return (
    sum(
      counted.filter(({ child }) => !isArm(child)).map(({ count }) => count),
    ) +
    Math.max(
      0,
      ...counted.filter(({ child }) => isArm(child)).map(({ count }) => count),
    )
  )
}

const either = (first: Paths, second: Paths): Paths => ({
  through: Math.max(first.through, second.through),
  jump: Math.max(first.jump, second.jump),
  leave: Math.max(first.leave, second.leave),
})

const after = (count: number, paths: Paths): Paths => ({
  through: count + paths.through,
  jump: count + paths.jump,
  leave: count + paths.leave,
})

/** Statements one after another: a jump or a leave ends the run. */
const sequence = (paths: ReadonlyArray<Paths>): Paths =>
  paths.reduce(
    (run, next) => ({
      through: run.through + next.through,
      jump: Math.max(run.jump, run.through + next.jump),
      leave: Math.max(run.leave, run.through + next.leave),
    }),
    STEP,
  )

/** A loop body or a switch case: its jumps end it, and the code after it runs on. */
const absorbJumps = (paths: Paths): Paths => ({
  through: Math.max(paths.through, paths.jump),
  jump: NONE,
  leave: paths.leave,
})

const pathsThrough = (
  statement: Node | null | undefined,
  writes: ReadonlyArray<Node>,
): Paths => {
  if (statement === null || statement === undefined) return STEP
  const count = (node: Node | null | undefined): number =>
    node === null || node === undefined
      ? 0
      : writesInExpression(
          writes.filter((write) => lineage(write).includes(node)),
        )
  const through = (node: Node | null | undefined): Paths =>
    pathsThrough(node, writes)
  switch (statement.type) {
    case 'BlockStatement':
    case 'StaticBlock':
      return sequence(statement.body.map(through))
    case 'IfStatement':
      return after(
        count(statement.test),
        either(through(statement.consequent), through(statement.alternate)),
      )
    case 'ReturnStatement':
    case 'ThrowStatement':
      return { through: NONE, jump: NONE, leave: count(statement.argument) }
    case 'BreakStatement':
    case 'ContinueStatement':
      return { through: NONE, jump: 0, leave: NONE }
    case 'LabeledStatement':
      return through(statement.body)
    case 'ForStatement':
      return after(
        count(statement.init) + count(statement.test),
        either(
          STEP,
          after(count(statement.update), absorbJumps(through(statement.body))),
        ),
      )
    case 'ForInStatement':
    case 'ForOfStatement':
      return after(
        count(statement.right),
        either(
          STEP,
          after(count(statement.left), absorbJumps(through(statement.body))),
        ),
      )
    case 'WhileStatement':
    case 'DoWhileStatement':
      return after(
        count(statement.test),
        either(STEP, absorbJumps(through(statement.body))),
      )
    case 'SwitchStatement':
      return after(
        count(statement.discriminant),
        statement.cases.reduce(
          (paths, switchCase) =>
            either(
              paths,
              after(
                count(switchCase.test),
                absorbJumps(sequence(switchCase.consequent.map(through))),
              ),
            ),
          STEP,
        ),
      )
    case 'TryStatement':
      return sequence([
        either(through(statement.block), through(statement.handler?.body)),
        through(statement.finalizer),
      ])
    default:
      return { through: count(statement), jump: NONE, leave: NONE }
  }
}

/** The body whose paths are counted: the declaring function's, or the module's. */
const bodyOf = (block: Node): Node => (isFunction(block) ? block.body : block)

/**
 * The most writes one run through the code can make: writes in exclusive
 * branches (if, ternary, switch cases, try against catch) and writes on paths
 * that a `return`, `throw`, `break` or `continue` separates count once. A
 * write inside a loop body counts once per write as written.
 */
const mostWritesOnOnePath = (
  variable: TSESLint.Scope.Variable,
  writes: ReadonlyArray<Node>,
): number => {
  if (writes.length < 2) return writes.length
  const body = bodyOf(variable.scope.variableScope.block)
  const paths = match(body)
    .with({ type: AST_NODE_TYPES.Program }, (program) =>
      sequence(program.body.map((node) => pathsThrough(node, writes))),
    )
    .otherwise(() => pathsThrough(body, writes))
  return Math.max(paths.through, paths.jump, paths.leave)
}

/**
 * core.md "Composition over ad-hoc control flow" (a temporary variable mutated
 * across several steps) and the TypeScript README's "Immutability constructs"
 * (prefer const over let; never reassign through let across several steps):
 * a `let` written two or more times after its declaration on one run through
 * the code. Writes in exclusive branches count once, so `let x; if (a) x = 1;
 * else x = 2` passes; a loop's own `let` in its head is left alone. Only
 * writes in the declaring function's own body count: a `let` that nested
 * functions write is state a closure keeps between calls (a timer, a
 * subscription, a store), not a temporary built up in steps.
 */
export const noReassignedLet = createRule({
  name: 'no-reassigned-let',
  meta: {
    type: 'suggestion',
    docs: {
      description:
        'No let reassigned two or more times after its declaration, outside a for head',
    },
    messages: {
      reassigned:
        '`{{name}}` is reassigned {{count}} times after its declaration. Build the value in one expression bound with const (map, filter, reduce, a ternary or match), or move the steps into a function that returns it.',
    },
    schema: [],
  },
  create(context) {
    return {
      VariableDeclaration(declaration) {
        if (
          declaration.kind !== 'let' ||
          declaration.declare === true ||
          isLoopHead(declaration)
        ) {
          return
        }
        for (const declarator of declaration.declarations) {
          for (const variable of context.sourceCode.getDeclaredVariables(
            declarator,
          )) {
            const writes = variable.references
              .filter(
                (reference) =>
                  reference.isWrite() &&
                  !reference.init &&
                  reference.from.variableScope === variable.scope.variableScope,
              )
              .map((reference) => reference.identifier)
            const count = mostWritesOnOnePath(variable, writes)
            const name = variable.identifiers[0]
            if (count >= 2 && name !== undefined) {
              context.report({
                node: name,
                messageId: 'reassigned',
                data: { name: variable.name, count: String(count) },
              })
            }
          }
        }
      },
    }
  },
})
