import { buttonType } from './buttonType.ts'
import { clientQueryOptions } from './clientQueryOptions.ts'
import { ensjsErrorCause } from './ensjsErrorCause.ts'
import { exportedPlainReturnType } from './exportedPlainReturnType.ts'
import { findByInWaitFor } from './findByInWaitFor.ts'
import { hoistPureHelpers } from './hoistPureHelpers.ts'
import { iconSizeClasses } from './iconSizeClasses.ts'
import { independentQueryErrors } from './independentQueryErrors.ts'
import { matchStateVariants } from './matchStateVariants.ts'
import { maxComponentProps } from './maxComponentProps.ts'
import { mustUseResult } from './mustUseResult.ts'
import { noArbitraryTailwind } from './noArbitraryTailwind.ts'
import { noCallbackForHtml } from './noCallbackForHtml.ts'
import { noChainedMutationWrites } from './noChainedMutationWrites.ts'
import { noEffectHelperIo } from './noEffectHelperIo.ts'
import { noEffectOnMutationResult } from './noEffectOnMutationResult.ts'
import { noEscapingRejection } from './noEscapingRejection.ts'
import { noForeignTestid } from './noForeignTestid.ts'
import { noLeakedBrandedNumber } from './noLeakedBrandedNumber.ts'
import { noNumberOnBigint } from './noNumberOnBigint.ts'
import { noReadInRender } from './noReadInRender.ts'
import { noReassignedLet } from './noReassignedLet.ts'
import { noSharedMutation } from './noSharedMutation.ts'
import { noSilentFallback } from './noSilentFallback.ts'
import { noThrow } from './noThrow.ts'
import { noUncheckedCast } from './noUncheckedCast.ts'
import { noVagueNames } from './noVagueNames.ts'
import { noWrapperQueryHook } from './noWrapperQueryHook.ts'
import { oneExportedComponent } from './oneExportedComponent.ts'
import { queryKeyParamsObject } from './queryKeyParamsObject.ts'
import { resultQueryFnWrapper } from './resultQueryFnWrapper.ts'
import { routeErrorRecovery } from './routeErrorRecovery.ts'
import { safeClientAccessorInferred } from './safeClientAccessorInferred.ts'
import { sharedSchemaTypes } from './sharedSchemaTypes.ts'
import { tablesThroughRegistry } from './tablesThroughRegistry.ts'
import { taggedErrorChannel } from './taggedErrorChannel.ts'
import { testFileName } from './testFileName.ts'

/** agent-lint's own ESLint rules, registered under the `agent` prefix. */
export const agentPlugin = {
  meta: { name: 'agent-lint' },
  rules: {
    'button-type': buttonType,
    'client-query-options': clientQueryOptions,
    'ensjs-error-cause': ensjsErrorCause,
    'exported-plain-return-type': exportedPlainReturnType,
    'find-by-in-wait-for': findByInWaitFor,
    'hoist-pure-helpers': hoistPureHelpers,
    'icon-size-classes': iconSizeClasses,
    'independent-query-errors': independentQueryErrors,
    'match-state-variants': matchStateVariants,
    'max-component-props': maxComponentProps,
    'must-use-result': mustUseResult,
    'no-arbitrary-tailwind': noArbitraryTailwind,
    'no-callback-for-html': noCallbackForHtml,
    'no-chained-mutation-writes': noChainedMutationWrites,
    'no-effect-helper-io': noEffectHelperIo,
    'no-effect-on-mutation-result': noEffectOnMutationResult,
    'no-escaping-rejection': noEscapingRejection,
    'no-foreign-testid': noForeignTestid,
    'no-leaked-branded-number': noLeakedBrandedNumber,
    'no-number-on-bigint': noNumberOnBigint,
    'no-read-in-render': noReadInRender,
    'no-reassigned-let': noReassignedLet,
    'no-shared-mutation': noSharedMutation,
    'no-silent-fallback': noSilentFallback,
    'no-throw': noThrow,
    'no-unchecked-cast': noUncheckedCast,
    'no-vague-names': noVagueNames,
    'no-wrapper-query-hook': noWrapperQueryHook,
    'one-exported-component': oneExportedComponent,
    'query-key-params-object': queryKeyParamsObject,
    'result-query-fn-wrapper': resultQueryFnWrapper,
    'route-error-recovery': routeErrorRecovery,
    'safe-client-accessor-inferred': safeClientAccessorInferred,
    'shared-schema-types': sharedSchemaTypes,
    'tables-through-registry': tablesThroughRegistry,
    'tagged-error-channel': taggedErrorChannel,
    'test-file-name': testFileName,
  },
}
