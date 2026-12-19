import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'

/**
 * The axe rules for the part of "accessibility beyond the lintable" that only
 * a rendered page shows: correct heading order and landmark structure
 * (wiki `standards/engineering/typescript/libraries/react.md`).
 */
const HEADING_AND_LANDMARK_RULES = [
  // Heading order: levels step down one at a time from a level-one heading.
  'heading-order',
  'page-has-heading-one',
  // Landmarks: one main, at most one banner and one contentinfo, all three at
  // the top level, each landmark told apart from the others, and no content
  // left outside a landmark.
  'landmark-one-main',
  'landmark-no-duplicate-main',
  'landmark-no-duplicate-banner',
  'landmark-no-duplicate-contentinfo',
  'landmark-main-is-top-level',
  'landmark-banner-is-top-level',
  'landmark-contentinfo-is-top-level',
  'landmark-unique',
  'region',
] as const

type RuleId = (typeof HEADING_AND_LANDMARK_RULES)[number]

/** For each rule a page breaks, the number of elements axe reports for it. */
type KnownFaults = Readonly<Partial<Record<RuleId, number>>>

// The Explorer pages below have these faults; they are fixed after the
// code freeze, and then these lists are emptied.
export const EXPLORER_REGISTRATION_KNOWN_FAULTS: KnownFaults = {
  'page-has-heading-one': 1,
  'landmark-no-duplicate-main': 1,
  'landmark-main-is-top-level': 1,
  'landmark-unique': 1,
}
export const EXPLORER_NAME_KNOWN_FAULTS: KnownFaults = { region: 11 }

type AxeResults = Awaited<ReturnType<AxeBuilder['analyze']>>
type AxeNode = AxeResults['violations'][number]['nodes'][number]

const describeNode = (node: AxeNode): string => node.target.flat().join(' ')

const analyzeHeadingsAndLandmarks = async (page: Page): Promise<AxeResults> =>
  new AxeBuilder({ page }).withRules([...HEADING_AND_LANDMARK_RULES]).analyze()

/** One line per element that breaks a rule: `rule-id: selector`. */
const describeViolations = (results: AxeResults): readonly string[] =>
  results.violations.flatMap((violation) =>
    violation.nodes.map((node) => `${violation.id}: ${describeNode(node)}`),
  )

/** One line per rule whose element count differs from the known faults. */
const describeChangedFaults = (
  pageName: string,
  knownFaults: KnownFaults,
  results: AxeResults,
): readonly string[] =>
  HEADING_AND_LANDMARK_RULES.flatMap((ruleId) => {
    const expected = knownFaults[ruleId] ?? 0
    const nodes =
      results.violations.find((violation) => violation.id === ruleId)?.nodes ??
      []
    return nodes.length === expected
      ? []
      : [
          `${pageName}: ${ruleId} expected ${expected}, found ${nodes.length}: ${nodes.map(describeNode).join(', ') || 'no element'}`,
        ]
  })

/** The heading-order and landmark violations on the page as rendered now. */
export const findHeadingAndLandmarkViolations = async (
  page: Page,
): Promise<readonly string[]> =>
  describeViolations(await analyzeHeadingsAndLandmarks(page))

/**
 * The rules whose count on the page as rendered now differs from its known
 * faults, more or fewer, one line each with the elements axe reports.
 */
export const findChangedFaults = async (
  page: Page,
  pageName: string,
  knownFaults: KnownFaults,
): Promise<readonly string[]> =>
  describeChangedFaults(
    pageName,
    knownFaults,
    await analyzeHeadingsAndLandmarks(page),
  )
