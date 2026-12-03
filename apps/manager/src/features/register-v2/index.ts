export { getRegistrationV2AvailabilityQueryOptions } from './data/queries/availability.query'
export {
  RegistrationV2UiProvider,
  useRegistrationV2Context,
} from './state/registrationUi.context'
// `useOrphanRegistrationCleanup` is deliberately NOT re-exported: its only
// consumer is the root route, which must deep-import it to keep this barrel —
// and the whole register workflow behind it — out of the every-page chunk.
export { parseCanonicalName } from './utils/name-parser'

export { ResumeCheckPlaceholder } from './workflow/pricing/components/ResumeCheckPlaceholder'
export { PricingStep } from './workflow/pricing/PricingStep'
export { RegisteringStep } from './workflow/registering/RegisteringStep'
export { FailureStep } from './workflow/result/FailureStep'
export { SuccessStep } from './workflow/result/SuccessStep'
