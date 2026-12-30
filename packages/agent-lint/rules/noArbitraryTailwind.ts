import type { TSESLint, TSESTree } from '@typescript-eslint/utils'
import { isNoReason } from '../src/text.ts'
import { isAbsent, isFunction } from './ast.ts'
import { createRule } from './create.ts'

/**
 * One literal in brackets after a utility: a number with any CSS length or
 * angle unit or none, a hex colour, or a colour function of literal channels
 * such as rgba(...) or oklch(...), with the important modifier on either side.
 * It stands at the start of the text or after a space, quote or variant colon,
 * and ends the text or comes before a space, quote or opacity slash.
 */
const ARBITRARY_CLASS =
  /(?<=^|[\s'"\x60:])!?-?(?:w|h|size|min-w|min-h|max-w|max-h|p[xytblrse]?|m[xytblrse]?|gap(?:-[xy])?|space-[xy]|inset(?:-[xy])?|top|right|bottom|left|rounded(?:-[a-z]{1,2})?|text|leading|tracking|font|ring|border(?:-[xytblr])?|bg|fill|stroke|accent|outline|shadow|opacity|z|translate-[xy]|scale|rotate|basis|aspect|order|indent|decoration|ring-offset|divide|caret|from|via|to|blur|backdrop-blur|outline-offset|underline-offset|skew-[xy]|scroll-[mp][xytblrse]?|border-spacing(?:-[xy])?|placeholder)-\[(?<value>-?[0-9]*\.?[0-9]+(?:px|r?em|ch|ex|cap|ic|r?lh|%|[sld]?v(?:[whib]|min|max)|cq(?:[whib]|min|max)|pt|pc|in|cm|mm|Q|deg|g?rad|turn)?|#[0-9a-fA-F]{3,8}|(?:rgba?|hsla?|hwb|ok(?:lab|lch)|lab|lch|color)\([^()[\]\s'"\x60]*\))\]!?(?=$|[\s'"\x60/])/gu

/** A number and its unit: `-0.24px` is named as `-0.24px` or `-0.24`. */
const NUMBER_AND_UNIT = /^(?<number>-?[0-9]*\.?[0-9]+)[a-zA-Z%]+$/u

/** What a comment names rather than says: a bracketed class, a colour, a number with its unit. */
const VALUE_WORD =
  /\S*\[[^\]\s]*\]\S*|#[0-9a-fA-F]{3,8}\b|(?:rgba?|hsla?|hwb|ok(?:lab|lch)|lab|lch|color)\([^()]*\)|-?[0-9]*\.?[0-9]+[a-zA-Z%]*/gu

const SUPPRESSION = /^[\s*]*(?:biome-ignore|eslint-disable|eslint-enable|@ts-)/u

/** The shortest reason a comment can give beside the value it names. */
const REASON_LENGTH = 15

type CommentGroup = {
  readonly startLine: number
  readonly endLine: number
  /** A comment after code on its own line: it stands alone and counts for that line only. */
  readonly isTrailing: boolean
  /** The text of its comments, suppressions left out. */
  readonly text: string
}

/** Comments on consecutive lines of their own, read as one comment; a trailing comment stands alone. */
const commentGroups = (
  sourceCode: Readonly<TSESLint.SourceCode>,
): ReadonlyArray<CommentGroup> => {
  const comments = sourceCode.getAllComments()
  // Only spaces, or the brace of a JSX comment, may stand before a comment of its own.
  const isTrailing = comments.map((comment) =>
    /[^\s{]/u.test(
      (sourceCode.lines[comment.loc.start.line - 1] ?? '').slice(
        0,
        comment.loc.start.column,
      ),
    ),
  )
  const starts = comments.flatMap((comment, index) =>
    isTrailing[index] === true ||
    isTrailing[index - 1] === true ||
    comment.loc.start.line > (comments[index - 1]?.loc.end.line ?? -1) + 1
      ? [index]
      : [],
  )
  return starts.map((start, order) => {
    const group = comments.slice(start, starts[order + 1])
    return {
      startLine: group[0]?.loc.start.line ?? 0,
      endLine: group.at(-1)?.loc.end.line ?? 0,
      isTrailing: isTrailing[start] === true,
      text: group
        .filter((comment) => !SUPPRESSION.test(comment.value))
        .map((comment) => comment.value.replace(/^[ \t]*\*+/gmu, ''))
        .join('\n'),
    }
  })
}

const escaped = (text: string): string =>
  text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')

const COLOUR_FUNCTION =
  /(?<![\w.#])(?:rgba?|hsla?|hwb|ok(?:lab|lch)|lab|lch|color)\([^()]*\)/gu

/** No space around brackets and slashes; one space between channels, for a comma too. */
const withoutSpaces = (colour: string): string =>
  colour.replace(/[\s_]*([()/])[\s_]*/gu, '$1').replace(/[\s_,]+/gu, ' ')

/**
 * `value` as a word of its own: a number with or without its unit, a hex
 * colour in any case, a colour function with or without spaces.
 */
const names = (text: string, value: string): boolean => {
  if (value.endsWith(')')) {
    return [...text.matchAll(COLOUR_FUNCTION)].some(
      ([written]) => withoutSpaces(written) === withoutSpaces(value),
    )
  }
  const number = NUMBER_AND_UNIT.exec(value)?.groups?.number
  return [value, ...(number === undefined ? [] : [number])].some((name) =>
    new RegExp(
      `(?<![\\w.#])${escaped(name)}(?![\\w%]|\\.\\d)`,
      value.startsWith('#') ? 'iu' : 'u',
    ).test(text.replace(COLOUR_FUNCTION, ' ')),
  )
}

/** The comment says something beside the values it names, and not a stock phrase. */
const saysWhy = (text: string): boolean => {
  const reason = text
    .replace(VALUE_WORD, ' ')
    .replace(/^[\s\p{P}\p{S}]+|[\s\p{P}\p{S}]+$/gu, '')
    .replace(/\s+/gu, ' ')
  return reason.length >= REASON_LENGTH && !isNoReason(reason)
}

const isStatement = (node: TSESTree.Node): boolean =>
  /(?:Statement|Declaration)$/u.test(node.type)

const ancestorsOf = (node: TSESTree.Node): ReadonlyArray<TSESTree.Node> =>
  isAbsent(node.parent) ? [] : [node.parent, ...ancestorsOf(node.parent)]

const isFunctionOrMarkup = (node: TSESTree.Node): boolean =>
  isFunction(node) || node.type === 'JSXElement' || node.type === 'JSXFragment'

/**
 * The lines a comment may end directly above: the string's own, and those of
 * the JSX attribute and the opening tag that hold it, and of the property and
 * the statement that hold it with no function or markup in between.
 */
const holderLines = (node: TSESTree.Node): ReadonlyArray<number> => {
  const ancestors = ancestorsOf(node)
  const boundary = ancestors.findIndex(isFunctionOrMarkup)
  const near = boundary === -1 ? ancestors : ancestors.slice(0, boundary)
  const attribute = ancestors.find(
    (ancestor) => ancestor.type === 'JSXAttribute',
  )
  return [
    node,
    attribute,
    attribute?.parent,
    near.find((ancestor) => ancestor.type === 'Property'),
    near.find(isStatement),
  ].flatMap((holder) => (holder === undefined ? [] : [holder.loc.start.line]))
}

/** A string Biome reads as a name or a type, not as an expression: an object key, a module, a literal type. */
const isNameOrType = (
  node: TSESTree.Literal | TSESTree.TemplateElement,
): boolean => {
  const parent = node.parent
  return (
    parent.type === 'TSLiteralType' ||
    parent.type === 'TSTemplateLiteralType' ||
    (parent.type === 'TSEnumMember' && parent.id === node) ||
    ('key' in parent &&
      parent.key === node &&
      !('computed' in parent && parent.computed)) ||
    ('source' in parent &&
      parent.source === node &&
      parent.type !== 'ImportExpression')
  )
}

/**
 * styling.md "Design tokens over arbitrary values" (Default). Reports each
 * bracketed literal after a utility in a string or a template chunk (see
 * ARBITRARY_CLASS); calc(), var(), a colour built on var(), grids,
 * transitions and [property:value] have no token to use instead. A value
 * passes when a comment on its line or directly above it names it and says
 * why: above the string, the JSX attribute, the opening tag, or the property
 * or statement that holds it with no function or markup in between. Comments
 * on consecutive lines of their own read as one; a comment after code stands
 * alone and counts for its own line only. It names the value as a word of its
 * own (its number without the unit will do; a colour in any case, spaces
 * aside), and says at least 15 more characters that are not a stock reason.
 * Suppressions do not count.
 */
export const noArbitraryTailwind = createRule({
  name: 'no-arbitrary-tailwind',
  meta: {
    type: 'suggestion',
    docs: { description: 'Use design tokens, not bracketed values' },
    messages: {
      arbitrary:
        "`{{className}}`: use the theme's token, or add one if the value will be used again. A value that belongs to one picture or one place only passes with a comment on its line or directly above it that names the value and says why, such as `// 101px: the exported badge's exact width`.",
    },
    schema: [],
  },
  create(context) {
    const sourceCode = context.sourceCode
    const groups = commentGroups(sourceCode)
    const reportUnexplained = (
      node: TSESTree.Literal | TSESTree.TemplateElement,
      text: string,
    ) => {
      if (!text.includes('[') || isNameOrType(node)) return
      const offset = node.range[0] + 1
      const lines = holderLines(node)
      for (const match of text.matchAll(ARBITRARY_CLASS)) {
        const start = sourceCode.getLocFromIndex(offset + match.index)
        const value = match.groups?.value ?? ''
        const isExplained = groups.some(
          (group) =>
            ((group.startLine <= start.line && start.line <= group.endLine) ||
              (!group.isTrailing && lines.includes(group.endLine + 1))) &&
            names(group.text, value) &&
            saysWhy(group.text),
        )
        if (!isExplained) {
          context.report({
            loc: {
              start,
              end: sourceCode.getLocFromIndex(
                offset + match.index + match[0].length,
              ),
            },
            messageId: 'arbitrary',
            data: { className: match[0] },
          })
        }
      }
    }
    return {
      Literal(node) {
        if (typeof node.value === 'string')
          reportUnexplained(node, node.raw.slice(1, -1))
      },
      TemplateElement(node) {
        reportUnexplained(node, node.value.raw)
      },
    }
  },
})
