import { RuleTester } from '@typescript-eslint/rule-tester'
import { afterAll, describe, it } from 'vitest'
import { noArbitraryTailwind } from '../../rules/noArbitraryTailwind.ts'

// RuleTester takes the test runner's hooks through static fields.
RuleTester.afterAll = afterAll
RuleTester.describe = describe
RuleTester.it = it
RuleTester.itOnly = it.only

const ruleTester = new RuleTester({
  languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } },
})

const tsx = (code: string) => ({ code, filename: 'react.tsx' })

const arbitrary = (className: string) => ({
  messageId: 'arbitrary' as const,
  data: { className },
})

const reported = (code: string, ...classNames: ReadonlyArray<string>) => ({
  ...tsx(code),
  errors: classNames.map(arbitrary),
})

ruleTester.run('no-arbitrary-tailwind', noArbitraryTailwind, {
  valid: [
    // The cases the Biome plugin left alone.
    tsx('export const Grid = () => <div className="grid-cols-[auto_1fr]" />'),
    tsx(
      'export const Indent = () => <div className="[--detail-indent:36px]" />',
    ),
    tsx('export const Centre = () => <div className="top-[calc(50%-1px)]" />'),
    tsx('export const Token = () => <div className="w-5.5" />'),
    tsx('export const ForcedToken = () => <div className="!w-5.5 p-2!" />'),
    tsx(
      'export const ForcedGrid = () => <div className="!grid-cols-[auto_1fr]" />',
    ),
    tsx(
      'export const ColourFromVariable = () => <div className="bg-[rgb(var(--brand))]" />',
    ),
    tsx(
      'export const ShadowWithColour = () => <div className="shadow-[0_0_0_1px_rgba(0,0,0,0.1)]" />',
    ),
    tsx(
      'export const BlurToken = () => <div className="blur-sm backdrop-blur-md outline-offset-2" />',
    ),
    tsx(
      'export const SidebarVariable = () => <div className="w-[--sidebar-width]" />',
    ),
    // A key, a module and a type are names, not class strings.
    tsx("export const keyed = { 'w-[13px]': true }"),
    tsx("export type Width = 'w-[13px]'"),
    tsx("export enum Keyed { 'w-[20px]' = 1 }"),
    // A colour in any case, a colour function with or without spaces.
    tsx(
      `export const Media = () => <video className="bg-[#f5f1ef]" /> // #F5F1EF continues the video's own edge colour`,
    ),
    tsx(`export const pill = cn(
  // Literal rgba(219, 240, 248, 0.15), not the /15 token, which compiles to an oklab color-mix.
  'bg-[rgba(219,240,248,0.15)]',
  // oklch(0.7 0.1 200) is the chart artwork's exact line colour.
  'text-[oklch(0.7_0.1_200)]',
)`),
    tsx(
      `export const Logo = () => <svg className="text-[rgb(10_20_30)]" /> // rgb(10 20 30) is the brand hue from the logo file`,
    ),
    tsx(
      `export const Logo = () => <svg className="text-[rgb(10_20_30)]" /> // rgb(10, 20, 30) is the brand hue from the logo file`,
    ),
    // A comment on the line, naming the value with or without its unit.
    tsx(
      `export const Badge = () => <img className="w-[101px]" /> // 101px: the exported badge's exact width`,
    ),
    tsx(
      `export const Badge = () => <img className="w-[101px]" /> // 101 is the exported badge's exact width`,
    ),
    // A comment directly above the string, the attribute, the tag, the property or the statement.
    tsx(`export const Badge = () => (
  <img
    // 101px: the exported badge's exact width
    className="w-[101px]"
  />
)`),
    tsx(`export const Card = () => (
  <div>
    {/* The Figma export includes the shadow outside the card's frame: -0.89% and -4.18%. */}
    <img
      alt=""
      className="-top-[0.89%] -left-[4.18%]"
    />
  </div>
)`),
    tsx(`export const styles = {
  // #f5f1ef fills letterboxed video edges to match the card art.
  media: cn(
    'flex',
    'bg-[#f5f1ef]',
  ),
}`),
    // Above the statement, a whole component's included.
    tsx(`// tracking-[-0.24px] and 1.15: Figma's label metrics, which no shared token matches.
export const label = cn(
  'leading-[1.15]',
  'tracking-[-0.24px]',
)`),
    tsx(`export const pill = cn(
  // Literal rgba(219,240,248,0.15), not the /15 token, which compiles to an oklab color-mix.
  'bg-[rgba(219,240,248,0.15)]',
)`),
    // Several comment lines in a row are one comment, and one comment may name several values.
    tsx(`export const Logo = () => (
  // Match the SVG's artwork bounds,
  // 33.3 by 15.3, so the logo is not resampled.
  <svg className="h-[15.3px] w-[33.3px]" />
)`),
    // A suppression above the reason does not break the run of comments.
    tsx(`export const Close = () => (
  // 313px: the dismiss card's exported artwork width.
  // biome-ignore lint/style/noNestedTernary: three sizes read as one table here
  <div className="max-w-[313px]" />
)`),
  ],
  invalid: [
    // The Biome plugin's fixture, every reported case.
    reported(
      'export const Tile = () => <div className="w-[37px]" />',
      'w-[37px]',
    ),
    reported(
      'export const Brand = () => <p className="text-[#3B82F6]" />',
      'text-[#3B82F6]',
    ),
    reported(
      'export const Ring = () => <input className="focus-visible:ring-[3px]" />',
      'ring-[3px]',
    ),
    reported(
      'export const Forced = () => <div className="!w-[13px] p-2" />',
      '!w-[13px]',
    ),
    reported(
      'export const ForcedAfter = () => <div className="p-2 w-[13px]!" />',
      'w-[13px]!',
    ),
    reported(
      'export const ForcedNegative = () => <div className="hover:!-mt-[4px]" />',
      '!-mt-[4px]',
    ),
    reported(
      'export const ForcedColour = () => <div className="bg-[#fff]!" />',
      'bg-[#fff]!',
    ),
    reported(
      'export const LargeViewport = () => <div className="h-[10lvh]" />',
      'h-[10lvh]',
    ),
    reported(
      'export const Container = () => <div className="w-[10cqw]" />',
      'w-[10cqw]',
    ),
    reported(
      'export const Points = () => <div className="w-[2pt]" />',
      'w-[2pt]',
    ),
    reported(
      'export const ViewportMin = () => <div className="max-w-[80vmin]" />',
      'max-w-[80vmin]',
    ),
    reported(
      'export const LineHeight = () => <p className="leading-[1.5lh]" />',
      'leading-[1.5lh]',
    ),
    reported(
      'export const Angle = () => <div className="rotate-[17deg]" />',
      'rotate-[17deg]',
    ),
    reported(
      'export const Blur = () => <div className="blur-[2px]" />',
      'blur-[2px]',
    ),
    reported(
      'export const BackdropBlur = () => <div className="backdrop-blur-[6.3px]" />',
      'backdrop-blur-[6.3px]',
    ),
    reported(
      'export const OutlineOffset = () => <a className="focus-visible:outline-offset-[-4px]" />',
      'outline-offset-[-4px]',
    ),
    reported(
      'export const UnderlineOffset = () => <a className="underline-offset-[3px]" />',
      'underline-offset-[3px]',
    ),
    reported(
      'export const Skew = () => <div className="skew-x-[12deg]" />',
      'skew-x-[12deg]',
    ),
    reported(
      'export const ScrollMargin = () => <div className="scroll-mt-[72px]" />',
      'scroll-mt-[72px]',
    ),
    reported(
      'export const Rgb = () => <div className="bg-[rgba(120,118,118,0.5)]" />',
      'bg-[rgba(120,118,118,0.5)]',
    ),
    reported(
      'export const Oklch = () => <div className="text-[oklch(0.7_0.1_200)]" />',
      'text-[oklch(0.7_0.1_200)]',
    ),
    reported(
      'export const Hsl = () => <div className="border-[hsl(200_50%_40%)]" />',
      'border-[hsl(200_50%_40%)]',
    ),
    // One finding for each value, at its place in the string, in a string and a template chunk.
    {
      ...tsx(`export const two = \`w-[13px] ${'$'}{size} h-[14px]\``),
      errors: [
        { ...arbitrary('w-[13px]'), line: 1, column: 21, endColumn: 29 },
        { ...arbitrary('h-[14px]'), line: 1, column: 38, endColumn: 46 },
      ],
    },
    // A section label, a comment about something else, a description.
    reported(
      `export const Avatar = () => (
  // Avatar
  <img className="size-[113px]" />
)`,
      'size-[113px]',
    ),
    reported(
      `export const Group = () => (
  // biome-ignore lint/style/noNestedTernary: 3px is the input group's own focus ring width
  <div className="ring-[3px]" />
)`,
      'ring-[3px]',
    ),
    reported(
      `export const Hero = () => (
  // Hero section with the supporting copy and the call to action
  <div className="pt-[20vh]" />
)`,
      'pt-[20vh]',
    ),
    // The value named, with no reason beside it, or a stock one.
    reported(
      `export const Badge = () => <img className="w-[101px]" /> // 101px`,
      'w-[101px]',
    ),
    reported(
      `export const Badge = () => <img className="w-[101px]" /> // w-[101px] h-[12px] rounded-[3px]`,
      'w-[101px]',
    ),
    reported(
      `export const Badge = () => <img className="w-[101px]" /> // 101px: on purpose`,
      'w-[101px]',
    ),
    // Another value's number, or the value inside a longer number.
    reported(
      `export const Badge = () => <img className="w-[10px]" /> // 101px: the exported badge's exact width`,
      'w-[10px]',
    ),
    reported(
      `export const Badge = () => <img className="w-[1px]" /> // 1.5px: the exported badge's hairline`,
      'w-[1px]',
    ),
    reported(
      `export const Badge = () => <img className="w-[2px]" /> // 12px: the exported badge's baseline nudge`,
      'w-[2px]',
    ),
    // Too far: a blank line between, or above the element around the one that holds it.
    reported(
      `export const Badge = () => (
  // 101px: the exported badge's exact width

  <img className="w-[101px]" />
)`,
      'w-[101px]',
    ),
    reported(
      `export const Badge = () => (
  <div>
    {/* 101px: the exported badge's exact width */}
    <span>
      <img className="w-[101px]" />
    </span>
  </div>
)`,
      'w-[101px]',
    ),
    // A number inside a colour names no length; channels do not run together.
    reported(
      `export const Pill = () => <div className="w-[240px]" /> // rgba(219, 240, 248, 0.16) is literal, not the token's oklab mix`,
      'w-[240px]',
    ),
    reported(
      `export const Logo = () => <svg className="text-[rgb(10_20_30)]" /> // rgb(102 0 30) is the brand hue from the logo file`,
      'text-[rgb(10_20_30)]',
    ),
    // An enum member's value is a class string like any other.
    reported("export enum Kind { Wide = 'w-[17px]' }", 'w-[17px]'),
    // A comment after code stands alone: it counts for its own line only.
    reported(
      `export const badge = cn(
  'w-[109px]', // badge
  // 109px: the exported badge's exact width
  'flex',
)`,
      'w-[109px]',
    ),
    reported(
      `export const previous = 'flex' // 124px: the exported badge's exact width
export const next = 'w-[124px]'`,
      'w-[124px]',
    ),
    // A comment above a component does not reach into its markup.
    reported(
      `// The card is drawn from the Figma frame: 13px gutters and a 2px hairline border.
export const Card = () => (
  <section className="px-[13px]">
    <h2 className="text-[13px]">Title</h2>
    <div className="border-[2px]" />
  </section>
)`,
      'px-[13px]',
      'text-[13px]',
      'border-[2px]',
    ),
    reported(
      `// The card is drawn from the Figma frame: 13px gutters and a 2px hairline border.
export function Other() {
  const width = 'w-[13px]'
  return <div className={cn(width, 'h-[2px]')} />
}`,
      'w-[13px]',
      'h-[2px]',
    ),
    // Each value needs its own name: one named does not free the other.
    reported(
      `export const Logo = () => (
  // 33.3px: the SVG artwork's exact width, so the logo is not resampled.
  <svg className="h-[15.3px] w-[33.3px]" />
)`,
      'h-[15.3px]',
    ),
  ],
})
