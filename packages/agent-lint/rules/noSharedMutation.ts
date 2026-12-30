import {
  AST_NODE_TYPES,
  ASTUtils,
  ESLintUtils,
  type TSESLint,
  type TSESTree,
} from '@typescript-eslint/utils'
import { match, P } from 'ts-pattern'
import type ts from 'typescript'
import {
  ARRAY_MUTATING_METHODS,
  COLLECTION_WRITES,
  descendants,
  enclosingFunction,
  isFunction,
  withoutWrappers,
} from './ast.ts'
import { createRule } from './create.ts'

/** The built-in keyed collections. */
const COLLECTIONS: ReadonlySet<string> = new Set([
  'Map',
  'Set',
  'WeakMap',
  'WeakSet',
])

/** `Array` and the typed arrays: `Uint8Array`, `Float64Array`, `BigInt64Array` and their kin. */
const ARRAY_CONSTRUCTOR =
  /^(?:(?:Big)?(?:Int|Uint|Float)\d+(?:Clamped)?)?Array$/u

/**
 * Calls that run a callback argument at once and keep no hold of it: array
 * iteration, `Array.from`, the replacer or reviver of JSON and of `replace`,
 * and the steps of a Result that is not a ResultAsync.
 */
const IMMEDIATE_CALLBACK_METHODS: ReadonlySet<string> = new Set([
  'forEach',
  'map',
  'flatMap',
  'filter',
  'reduce',
  'reduceRight',
  'some',
  'every',
  'find',
  'findIndex',
  'findLast',
  'findLastIndex',
  'sort',
  'toSorted',
  'from',
  'stringify',
  'parse',
  'replace',
  'replaceAll',
  'andThen',
  'orElse',
  'mapErr',
  'match',
])

/** A file of neverthrow, whose Result runs its steps at once. */
const NEVERTHROW_FILE = /[/\\]node_modules[/\\]neverthrow[/\\]/u

/** A declaration file of TypeScript's DOM or web-worker library. */
const DOM_LIBRARY_FILE =
  /[/\\]typescript[/\\]lib[/\\]lib\.(?:dom|webworker)[^/\\]*\.d\.ts$/u

/** React's own declarations, whatever version or package manager installed them. */
const REACT_TYPES_FILE = /[/\\]node_modules[/\\]@types[/\\]react[/\\]/u

/** React's ref types: `useRef` gives a `RefObject`; `MutableRefObject` is its older name. */
const REF_TYPES: ReadonlySet<string> = new Set([
  'RefObject',
  'MutableRefObject',
])

/** A const alias is followed back this many steps at most. */
const ALIAS_DEPTH = 8

/** Accessors made to be written: React refs and component display names. */
const WRITABLE_PROPERTIES: ReadonlySet<string> = new Set([
  'current',
  'displayName',
])

/** The array methods whose callback gets the value built so far as its first parameter. */
const REDUCE_METHODS: ReadonlySet<string> = new Set(['reduce', 'reduceRight'])

/** The writes of a Map or Set that give back the collection itself. */
const SELF_RETURNING_WRITES: ReadonlySet<string> = new Set(['set', 'add'])

type Root = TSESTree.Identifier | TSESTree.ThisExpression

/** The variable or `this` at the bottom of `a.b[c].d`, or nothing for a fresh value. */
const rootOf = (node: TSESTree.Node): Root | undefined =>
  match(withoutWrappers(node))
    .with(
      {
        type: P.union(AST_NODE_TYPES.Identifier, AST_NODE_TYPES.ThisExpression),
      },
      (root) => root,
    )
    .with({ type: AST_NODE_TYPES.MemberExpression }, (member) =>
      rootOf(member.object),
    )
    .otherwise(() => undefined)

const propertyName = (node: TSESTree.MemberExpression): string | undefined =>
  node.property.type === 'Identifier' && !node.computed
    ? node.property.name
    : undefined

/** `ref.current` or `Component.displayName`: written by design. */
const isWritableProperty = (node: TSESTree.Node): boolean => {
  const inner = withoutWrappers(node)
  return (
    inner.type === 'MemberExpression' &&
    WRITABLE_PROPERTIES.has(propertyName(inner) ?? '')
  )
}

/** True when `node` gives back the accumulator `name`: the name, `name.set(…)` or `name.add(…)`, or a comma list ending in one of these. */
const givesBack = (node: TSESTree.Node, name: string): boolean =>
  match(withoutWrappers(node))
    .with(
      { type: AST_NODE_TYPES.Identifier },
      (identifier) => identifier.name === name,
    )
    .with({ type: AST_NODE_TYPES.SequenceExpression }, (sequence) =>
      sequence.expressions.slice(-1).some((last) => givesBack(last, name)),
    )
    .with(
      {
        type: AST_NODE_TYPES.CallExpression,
        callee: {
          type: AST_NODE_TYPES.MemberExpression,
          object: { type: AST_NODE_TYPES.Identifier, name },
        },
      },
      (call) => SELF_RETURNING_WRITES.has(propertyName(call.callee) ?? ''),
    )
    .otherwise(() => false)

const inConstructor = (node: TSESTree.Node): boolean => {
  const fn = enclosingFunction(node)
  return (
    fn?.parent?.type === 'MethodDefinition' && fn.parent.kind === 'constructor'
  )
}

/** Who owns a variable a function mutates, or nothing when the function does. */
const describeOwner = (
  variable: TSESLint.Scope.Variable,
  name: string,
  here: TSESLint.Scope.Scope,
): string | undefined => {
  const definition = variable.defs[0]
  if (definition === undefined) return undefined
  if (definition.type === 'Parameter') return `the parameter \`${name}\``
  if (definition.type === 'ImportBinding') return `the import \`${name}\``
  const home = variable.scope.variableScope
  if (home === here) return undefined
  return home.type === 'module' || home.type === 'global'
    ? `the module-level \`${name}\``
    : `\`${name}\`, captured from an outer function`
}

/** The initial value of a `const`, for a variable declared by one. */
const constInitializer = (
  variable: TSESLint.Scope.Variable,
): TSESTree.Expression | undefined => {
  const definition = variable.defs[0]
  if (definition?.type !== 'Variable') return undefined
  const declarator = definition.node
  return declarator.parent.kind === 'const' && declarator.init !== null
    ? declarator.init
    : undefined
}

/** An owner as reached through the aliases a function mutates it by. */
const throughAliases = (
  owner: string,
  aliases: ReadonlyArray<string>,
): string =>
  aliases.length === 0
    ? owner
    : `${owner} (through ${aliases.map((alias) => `\`${alias}\``).join(', ')})`

/** The declaration that names a local function: its own, or a `const` holding it. */
const localDeclaration = (
  functionNode: TSESTree.FunctionLike,
): TSESTree.FunctionDeclaration | TSESTree.VariableDeclarator | undefined => {
  if (functionNode.type === 'FunctionDeclaration') return functionNode
  const declarator = functionNode.parent
  return declarator?.type === 'VariableDeclarator' &&
    declarator.init === functionNode &&
    declarator.parent.kind === 'const'
    ? declarator
    : undefined
}

/** A value made where it is written: an array or object literal (a spread copy too), or a `new` array, typed array, Map or Set. */
const isFreshValue = (node: TSESTree.Node): boolean => {
  const inner = withoutWrappers(node)
  return (
    inner.type === 'ArrayExpression' ||
    inner.type === 'ObjectExpression' ||
    (inner.type === 'NewExpression' &&
      inner.callee.type === 'Identifier' &&
      (COLLECTIONS.has(inner.callee.name) ||
        ARRAY_CONSTRUCTOR.test(inner.callee.name)))
  )
}

/** The receiver of a write to a built-in Map, Set, WeakMap or WeakSet. */
const collectionWritten = (
  call: TSESTree.CallExpression,
  isCollection: (node: TSESTree.Node) => boolean,
): TSESTree.Node | undefined => {
  const callee = call.callee
  if (callee.type !== 'MemberExpression') return undefined
  const method = propertyName(callee)
  return method !== undefined &&
    COLLECTION_WRITES.has(method) &&
    isCollection(callee.object)
    ? callee.object
    : undefined
}

/** The value a call mutates: the receiver of push and its kin, or Object.assign's target. */
const mutatedBy = (
  call: TSESTree.CallExpression,
): TSESTree.Node | undefined => {
  const callee = call.callee
  if (callee.type !== 'MemberExpression') return undefined
  const method = propertyName(callee)
  if (method !== undefined && ARRAY_MUTATING_METHODS.has(method))
    return callee.object
  const [target] = call.arguments
  const isObjectAssign =
    callee.object.type === 'Identifier' &&
    callee.object.name === 'Object' &&
    method === 'assign'
  return isObjectAssign &&
    target !== undefined &&
    target.type !== 'SpreadElement'
    ? target
    : undefined
}

/**
 * core.md "Minimal mutation" (Must), the TypeScript README "Immutability
 * constructs" (no in-place mutation, Must), Greptile no-mutation: never mutate
 * shared state. A function may build a value and fill it in, also through
 * helpers and callbacks written inside it that run only during its call; it
 * may not mutate what it does not own: a parameter, an import, a module-level
 * value, any other variable captured from an outer function, or `this`
 * outside a constructor, also through a `const` that aliases one of them.
 * Writes to a built-in Map, Set, WeakMap or WeakSet count as mutation.
 * A `reduce` callback may fill its accumulator when the initial value is
 * made in the same call. Platform objects (a variable whose type the DOM
 * or web-worker library declares, browser globals, and any value that is an
 * event target, such as an element reached as `event.target`), React refs,
 * the properties of the object a value typed as a React ref holds (also
 * through a `const` alias of its `current` in the same function) and display
 * names have no immutable form and are left alone. An async
 * helper or callback counts as running during the call only when the
 * function awaits it. Limits, reported although safe: a write before an
 * un-awaited helper's first `await`; a helper's promise kept in a variable
 * and awaited later; one returned through another awaited helper. Not seen:
 * a write after the function has handed the value out, by the function
 * itself or by its helper.
 */
export const noSharedMutation = createRule({
  name: 'no-shared-mutation',
  meta: {
    type: 'problem',
    docs: { description: 'Do not mutate state this function does not own' },
    messages: {
      shared:
        'Do not mutate {{owner}}: it is shared state this function does not own. Build a new value and return it instead.',
    },
    schema: [],
  },
  create(context) {
    const services = ESLintUtils.getParserServices(context)
    const checker = services.program.getTypeChecker()

    const typeOf = (node: TSESTree.Node): ts.Type =>
      checker.getTypeAtLocation(services.esTreeNodeToTSNodeMap.get(node))

    const isPlatformObject = (root: TSESTree.Identifier): boolean => {
      const type = typeOf(root)
      const symbol = type.getSymbol() ?? type.aliasSymbol
      return (symbol?.getDeclarations() ?? []).some((d) =>
        DOM_LIBRARY_FILE.test(d.getSourceFile().fileName),
      )
    }

    /** True when the type is `EventTarget` of a DOM or web-worker library, or an interface there that descends from it. */
    const descendsFromEventTarget = (type: ts.Type): boolean => {
      const symbol = type.getSymbol()
      const isDomType = (symbol?.getDeclarations() ?? []).some((declaration) =>
        DOM_LIBRARY_FILE.test(declaration.getSourceFile().fileName),
      )
      return (
        isDomType &&
        (symbol?.getName() === 'EventTarget' ||
          (type.isClassOrInterface() &&
            checker.getBaseTypes(type).some(descendsFromEventTarget)))
      )
    }

    /**
     * True when the value is a DOM node, an element, the window or another
     * event target: every member of its type (a union's or an
     * intersection's, null and undefined aside) descends from `EventTarget`.
     */
    const isEventTarget = (node: TSESTree.Node): boolean => {
      const type = checker.getNonNullableType(typeOf(node))
      const members = type.isUnionOrIntersection() ? type.types : [type]
      return members.every(descendsFromEventTarget)
    }

    /** True when every member of the value's type, null and undefined aside, is one of React's ref types. */
    const isReactRef = (node: TSESTree.Node): boolean => {
      const type = checker.getNonNullableType(typeOf(node))
      const members = type.isUnion() ? type.types : [type]
      return members.every((member) => {
        const symbol = member.getSymbol() ?? member.aliasSymbol
        return (
          REF_TYPES.has(symbol?.getName() ?? '') &&
          (symbol?.getDeclarations() ?? []).some((declaration) =>
            REACT_TYPES_FILE.test(declaration.getSourceFile().fileName),
          )
        )
      })
    }

    /** `ref.current` read from a value typed as a React ref. */
    const isHeldByRef = (node: TSESTree.Node): boolean => {
      const inner = withoutWrappers(node)
      return (
        inner.type === 'MemberExpression' &&
        propertyName(inner) === 'current' &&
        isReactRef(inner.object)
      )
    }

    const isBuiltIn = (declaration: ts.Declaration): boolean =>
      /[/\\]typescript[/\\]lib[/\\]lib\.[^/\\]*\.d\.ts$/u.test(
        declaration.getSourceFile().fileName,
      )

    /** True when the value is, or may be, a built-in Map, Set, WeakMap or WeakSet. */
    const isCollection = (node: TSESTree.Node): boolean => {
      const type = checker.getNonNullableType(typeOf(node))
      const members = type.isUnion() ? type.types : [type]
      return members.some((member) => {
        const symbol = member.getSymbol()
        return (
          symbol !== undefined &&
          COLLECTIONS.has(symbol.getName()) &&
          (symbol.getDeclarations() ?? []).some(isBuiltIn)
        )
      })
    }

    /** True when `node` is a callback argument of a call that runs it at once, never one on a promise or a ResultAsync. */
    const isImmediateCallback = (node: TSESTree.Node): boolean => {
      const call = node.parent
      return (
        call?.type === 'CallExpression' &&
        call.arguments.some((argument) => argument === node) &&
        call.callee.type === 'MemberExpression' &&
        IMMEDIATE_CALLBACK_METHODS.has(propertyName(call.callee) ?? '') &&
        isKnownReceiver(call.callee.object)
      )
    }

    /** True when every member of the value's type is a tuple, a built-in or neverthrow's own Result, none with a `then`. */
    const isKnownReceiver = (node: TSESTree.Node): boolean => {
      const type = checker.getApparentType(
        checker.getNonNullableType(typeOf(node)),
      )
      return (type.isUnion() ? type.types : [type]).every((member) => {
        const apparent = checker.getApparentType(member)
        const declarations = apparent.getSymbol()?.getDeclarations() ?? []
        return (
          checker.isTupleType(member) ||
          (apparent.getProperty('then') === undefined &&
            declarations.length > 0 &&
            declarations.every(
              (declaration) =>
                isBuiltIn(declaration) ||
                NEVERTHROW_FILE.test(declaration.getSourceFile().fileName),
            ))
        )
      })
    }

    /**
     * True when the promise `node` gives is awaited: it sits inside an
     * `await`, also through the value or the `return` of a callback run at
     * once (the `map` inside `await Promise.all(…)`).
     */
    const isAwaited = (node: TSESTree.Node): boolean => {
      const parent = node.parent
      if (parent === undefined) return false
      if (parent.type === 'AwaitExpression') return true
      const callback = match(parent)
        .with({ type: AST_NODE_TYPES.ReturnStatement }, (returnStatement) =>
          enclosingFunction(returnStatement),
        )
        .otherwise(() => parent)
      if (callback !== undefined && isFunction(callback)) {
        return isImmediateCallback(callback) && isAwaited(callback)
      }
      return (
        !parent.type.endsWith('Statement') &&
        parent.type !== 'VariableDeclarator' &&
        isAwaited(parent)
      )
    }

    /** A use of a local function that runs it now: a direct call, or a callback run at once. */
    const isRunInPlace = (use: TSESTree.Node): boolean =>
      (use.parent?.type === 'CallExpression' && use.parent.callee === use) ||
      isImmediateCallback(use)

    /**
     * Who owns what `root` names, seen from `at` in the function `here`. A
     * local `const` whose value is another variable, a property of one or
     * `this` is an alias: its owner is the owner of what it aliases, and
     * `aliases` names the aliases followed so far. `isWholeTarget` says the
     * mutation changes the value `root` names itself, not a property of it,
     * so an alias of `ref.current` is as exempt as `ref.current`.
     */
    const ownerOf = (
      root: Root,
      at: TSESTree.Node,
      here: TSESLint.Scope.Scope,
      aliases: ReadonlyArray<string>,
      isWholeTarget: boolean,
    ): string | undefined => {
      if (root.type === 'ThisExpression') {
        return inConstructor(at) ? undefined : throughAliases('`this`', aliases)
      }
      const variable = ASTUtils.findVariable(
        context.sourceCode.getScope(root),
        root.name,
      )
      // An unresolved name is a browser or runtime global: the imperative shell.
      if (variable === null || isPlatformObject(root)) return undefined
      const owner = describeOwner(variable, root.name, here)
      if (owner !== undefined) return throughAliases(owner, aliases)
      const initializer = constInitializer(variable)
      if (
        initializer === undefined ||
        aliases.length >= ALIAS_DEPTH ||
        (isWholeTarget && isWritableProperty(initializer))
      ) {
        return undefined
      }
      const aliased = rootOf(initializer)
      return aliased === undefined
        ? undefined
        : ownerOf(
            aliased,
            at,
            here,
            [...aliases, root.name],
            isWholeTarget && withoutWrappers(initializer) === aliased,
          )
    }

    /** True when every return of `callback`, or its expression body, gives back the accumulator `name`. */
    const givesBackAlways = (
      callback: TSESTree.FunctionLike,
      name: string,
    ): boolean => {
      const body = callback.body
      if (body === null || body === undefined) return false
      if (body.type !== 'BlockStatement') return givesBack(body, name)
      const returns = descendants(
        body,
        context.sourceCode.visitorKeys,
        isFunction,
      ).filter((node) => node.type === 'ReturnStatement')
      return (
        returns.length > 0 &&
        returns.every(
          (returned) =>
            returned.argument !== null && givesBack(returned.argument, name),
        )
      )
    }

    /**
     * True when a `reduce` or `reduceRight` callback changes, in its own body,
     * its accumulator or sets a property of it, while the initial value is made
     * in the same call and every return gives the accumulator back: the
     * callback fills the value its call makes.
     */
    const isOwnAccumulator = (
      target: TSESTree.Node,
      root: Root,
      at: TSESTree.Node,
    ): boolean => {
      const written = withoutWrappers(target)
      const isAccumulatorOrProperty =
        written === root ||
        (at.type !== 'CallExpression' &&
          written.type === 'MemberExpression' &&
          withoutWrappers(written.object) === root)
      if (root.type !== 'Identifier' || !isAccumulatorOrProperty) return false
      const variable = ASTUtils.findVariable(
        context.sourceCode.getScope(root),
        root.name,
      )
      const definition = variable?.defs[0]
      if (variable === null || definition?.type !== 'Parameter') return false
      const callback = definition.node
      const call = callback.parent
      return (
        isFunction(callback) &&
        !callback.async &&
        callback.params[0] === definition.name &&
        enclosingFunction(at) === callback &&
        call?.type === 'CallExpression' &&
        call.arguments[0] === callback &&
        call.arguments[1] !== undefined &&
        isFreshValue(call.arguments[1]) &&
        call.callee.type === 'MemberExpression' &&
        REDUCE_METHODS.has(propertyName(call.callee) ?? '') &&
        isImmediateCallback(callback) &&
        variable.references.every((reference) => !reference.isWrite()) &&
        givesBackAlways(callback, root.name)
      )
    }

    const check = (target: TSESTree.Node, report: TSESTree.Node): void => {
      if (
        target.type === 'MemberExpression' &&
        WRITABLE_PROPERTIES.has(propertyName(target) ?? '')
      ) {
        return
      }
      const root = rootOf(target)
      if (
        root === undefined ||
        isOwnBuildUp(root, report) ||
        isOwnAccumulator(target, root, report)
      ) {
        return
      }
      const here = context.sourceCode.getScope(report).variableScope
      const isWholeTarget = withoutWrappers(target) === root
      const owner = ownerOf(root, report, here, [], isWholeTarget)
      if (owner !== undefined) {
        context.report({ node: report, messageId: 'shared', data: { owner } })
      }
    }

    /** The reads of the variable that names a local function. */
    const usesOf = (
      functionNode: TSESTree.FunctionLike,
    ): ReadonlyArray<TSESLint.Scope.Reference> | undefined => {
      const declaration = localDeclaration(functionNode)
      const name = match(declaration?.id)
        .with(
          { type: AST_NODE_TYPES.Identifier },
          (identifier) => identifier.name,
        )
        .otherwise(() => undefined)
      const variable =
        declaration === undefined
          ? undefined
          : context.sourceCode
              .getDeclaredVariables(declaration)
              .find((declared) => declared.name === name)
      return variable?.references.filter((reference) => reference.isRead())
    }

    /**
     * True when a write changes a value that an enclosing function made itself
     * (an array, object, Map or Set), from functions that stay inside that
     * call: the list a recursive walk fills, the seen set of a `filter`.
     */
    const isOwnBuildUp = (root: Root, at: TSESTree.Node): boolean => {
      if (root.type !== 'Identifier') return false
      const variable = ASTUtils.findVariable(
        context.sourceCode.getScope(root),
        root.name,
      )
      const initializer =
        variable === null ? undefined : constInitializer(variable)
      if (
        variable === null ||
        initializer === undefined ||
        !isFreshValue(initializer) ||
        variable.scope.variableScope.type !== 'function'
      ) {
        return false
      }
      const owner = variable.scope.variableScope.block
      /**
       * True when a function cannot run once the owner's call has returned:
       * a callback run at once, or a local function whose every use is a
       * direct call or such a callback made from code that itself runs only
       * inside the owner's call. `visiting` holds the functions already being
       * asked about, so the recursive call of a walk counts as inside.
       */
      const staysInside = (
        functionNode: TSESTree.FunctionLike,
        visiting: ReadonlySet<TSESTree.FunctionLike>,
      ): boolean => {
        if (isImmediateCallback(functionNode)) {
          return !functionNode.async || isAwaited(functionNode)
        }
        const withThis = new Set([...visiting, functionNode])
        return (
          usesOf(functionNode)?.every(
            (reference) =>
              isRunInPlace(reference.identifier) &&
              (!functionNode.async || isAwaited(reference.identifier)) &&
              insideOut(reference.identifier, withThis),
          ) ?? false
        )
      }
      const insideOut = (
        node: TSESTree.Node,
        visiting: ReadonlySet<TSESTree.FunctionLike>,
      ): boolean => {
        const surroundingFunction = enclosingFunction(node)
        if (surroundingFunction === undefined) return false
        if (surroundingFunction === owner || visiting.has(surroundingFunction))
          return true
        return (
          staysInside(surroundingFunction, visiting) &&
          insideOut(surroundingFunction, visiting)
        )
      }
      return insideOut(at, new Set())
    }

    /**
     * True when `target` is a property of the object a React ref holds:
     * `ref.current.x`, or `held.x` for a `const held = ref.current` declared
     * in the function the write is in, where `ref` is typed as a ref.
     */
    const isRefObjectProperty = (
      target: TSESTree.MemberExpression,
      at: TSESTree.Node,
    ): boolean => {
      const object = withoutWrappers(target.object)
      if (isHeldByRef(object)) return true
      if (object.type !== 'Identifier') return false
      const variable = ASTUtils.findVariable(
        context.sourceCode.getScope(object),
        object.name,
      )
      const initializer =
        variable === null ? undefined : constInitializer(variable)
      return (
        initializer !== undefined &&
        isHeldByRef(initializer) &&
        variable?.scope.variableScope ===
          context.sourceCode.getScope(at).variableScope
      )
    }

    /** A write to a property (assigned, counted up or down, or deleted) of a value that is neither a ref's object nor an event target. */
    const checkPropertyWrite = (
      target: TSESTree.MemberExpression,
      report: TSESTree.Node,
    ): void => {
      if (
        !isRefObjectProperty(target, report) &&
        !isEventTarget(target.object)
      ) {
        check(target, report)
      }
    }

    const listener: TSESLint.RuleListener = {
      AssignmentExpression(node) {
        if (node.left.type === 'MemberExpression')
          checkPropertyWrite(node.left, node)
      },
      UpdateExpression(node) {
        if (node.argument.type === 'MemberExpression')
          checkPropertyWrite(node.argument, node)
      },
      UnaryExpression(node) {
        if (
          node.operator === 'delete' &&
          node.argument.type === 'MemberExpression'
        ) {
          checkPropertyWrite(node.argument, node)
        }
      },
      CallExpression(node) {
        const target = collectionWritten(node, isCollection) ?? mutatedBy(node)
        if (target !== undefined) check(target, node)
      },
    }
    return listener
  },
})
