import { join } from 'node:path'
import { RuleTester } from '@typescript-eslint/rule-tester'
import { afterAll, describe, it } from 'vitest'
import { iconSizeClasses } from '../../rules/iconSizeClasses.ts'

// RuleTester takes the test runner's hooks through static fields.
RuleTester.afterAll = afterAll
RuleTester.describe = describe
RuleTester.it = it
RuleTester.itOnly = it.only

const ruleTester = new RuleTester({
  languageOptions: {
    parserOptions: {
      projectService: true,
      tsconfigRootDir: join(import.meta.dirname, '..', 'rule-fixtures'),
    },
  },
})

const sized = (prop: string) => ({ messageId: 'prop' as const, data: { prop } })

ruleTester.run('icon-size-classes', iconSizeClasses, {
  valid: [
    {
      code: `import { SiX } from '@icons-pack/react-simple-icons'; export const A = () => <SiX className="size-4" />`,
      filename: 'react.tsx',
    },
    {
      code: `import * as Icons from 'lucide-react'; export const B = () => <Icons.Check className="size-4" />`,
      filename: 'react.tsx',
    },
    {
      code: `import { HistoryIcon } from '@/assets/icons'; export const C = () => <HistoryIcon className="size-5" />`,
      filename: 'react.tsx',
    },
    {
      code: `import ensLogo from '@/assets/icons/ens.svg'; export const D = () => <img alt="ENS" className="h-6.5" src={ensLogo} />`,
      filename: 'react.tsx',
    },
    // Not an icon: a picture from elsewhere, a local namespace, a name from another module.
    {
      code: `import photo from '@/assets/photos/team.png'; export const E = () => <img alt="" height={40} src={photo} width={40} />`,
      filename: 'react.tsx',
    },
    {
      code: `import * as Cards from './cards'; export const F = () => <Cards.Item size={2} />`,
      filename: 'react.tsx',
    },
    {
      code: `import { Sidebar } from '@/assets/iconsets'; export const G = () => <Sidebar size={2} />`,
      filename: 'react.tsx',
    },
    // A named import that is not a namespace is not read as one.
    {
      code: `import { Check } from 'lucide-react'; const Local = { Check }; export const H = () => <Local.Check size={16} />`,
      filename: 'react.tsx',
    },
  ],
  invalid: [
    {
      code: `import { SiOpensea } from '@icons-pack/react-simple-icons'; export const A = () => <SiOpensea size={16} />`,
      filename: 'react.tsx',
      errors: [sized('size')],
    },
    {
      code: `import SiSui from '@icons-pack/react-simple-icons/icons/SiSui'; export const B = () => <SiSui height={12} width={12} />`,
      filename: 'react.tsx',
      errors: [sized('height'), sized('width')],
    },
    {
      code: `import * as Icons from 'lucide-react'; export const C = () => <Icons.Check size={16} />`,
      filename: 'react.tsx',
      errors: [sized('size')],
    },
    {
      code: `import { HistoryIcon } from '@/assets/icons'; export const D = () => <HistoryIcon width={20} />`,
      filename: 'react.tsx',
      errors: [sized('width')],
    },
    {
      code: `import { EnsMobileIcon } from '../assets/icons/ens-mobile-icon'; export const E = () => <EnsMobileIcon size={24} />`,
      filename: 'react.tsx',
      errors: [sized('size')],
    },
    {
      code: `import ethCoinIcon from '@/assets/icons/eth-coin.svg'; export const F = () => <img alt="ETH" height={20} src={ethCoinIcon} width={20} />`,
      filename: 'react.tsx',
      errors: [sized('height'), sized('width')],
    },
    // The lucide cases rules.test.ts holds stay invalid.
    {
      code: "import { X as Close } from 'lucide-react'; export const G = () => <Close width={12} height={12} />",
      filename: 'react.tsx',
      errors: [sized('width'), sized('height')],
    },
  ],
})
