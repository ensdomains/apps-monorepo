// Context-based smart account (shared state across components)
export {
  SmartAccountContextProvider,
  type SmartAccountContextValue,
  useSmartAccountContext,
} from './SmartAccountContext'
export type { StablecoinBalance } from './types'
export { useHcaFundingPrompt } from './useHcaFundingPrompt'
