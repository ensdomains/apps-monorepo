export { getAtomicBatchSupport } from './actors/eoa-batch-transport.actor'
// Contracts
// Errors
export {
  ChainIdMismatchError,
  L2PaymentNotSentError,
  SessionRefundCapExceededError,
  SignerAddressMismatchError,
  TransactionStoppedError,
  TransactionSubmissionError,
} from './errors/transaction.errors'
export {
  type EthSwapQuote,
  EthSwapUnavailableError,
  ethToUsdcRaw,
  readEthUsdPrice,
} from './helpers/eth-usdc-swap'
// Helpers
export {
  createFlowScope,
  type FlowScope,
  scopeTransactionId,
} from './helpers/flow-identity'
export { getSmartAccountAddress } from './helpers/getSmartAccountAddress'
export type {
  HcaFundingApprovalCapability,
  HcaFundingApprovalPrompt,
  HcaFundingApprovalRecoveryPrompt,
  HcaFundingApprovalState,
} from './helpers/hca-funding-approval'
export {
  HCA_INTENT_FEE_MARGIN_BPS,
  HCA_MAX_STANDALONE_INTENT_FEE_USDC,
  HCA_STANDALONE_INTENT_GAS_LIMIT,
  type HcaDisplayedDebit,
  HcaFundingDeclinedError,
  type HcaFundingPrompt,
  type HcaFundingTokenLeg,
  HcaIntentFeeExceedsMaximumError,
  type HcaIntentFunding,
  type HcaTokenSpend,
  hcaMaxIntentFeeUsdcFor,
  type PermitKind,
  type PermitPurpose,
  type PlanHcaIntentFundingParams,
  planHcaIntentFunding,
  type QuoteHcaIntentParams,
  quoteHcaIntentFeeUsdc,
} from './helpers/hca-intent-funding'
export { pollTransactionStatus } from './helpers/pollTransactionStatus.actor'
export {
  checkIsSafeWallet,
  orSafeExecution,
} from './helpers/safe-execution.helpers'
// Persistence
export {
  archiveTransaction,
  clearAllTransactions,
  clearTransactionHistory,
  getAllTransactions,
  getArchivedTransactions,
  getHistoryCount,
  getPendingTransactions,
  getStorageType,
  getTransaction,
  getTransactionHistory,
  type PersistedTransaction,
  removeTransaction,
  saveTransaction,
} from './helpers/transaction-persistence'
export {
  type WaitForTransactionResult,
  waitForTransaction,
  waitForTransactionHash,
} from './helpers/waitForTransaction'
export {
  useAtomicBatchSupport,
  useHasDeclinedAtomicUpgrade,
} from './hooks/useAtomicBatchSupport'
export {
  computeDedicatedResolverAddress,
  encodeCommitCall,
  encodeDeployDedicatedResolverCall,
  encodeRegisterCall,
  encodeSetEthAddressCall,
  hasDeployedCode,
  type TOKEN_SYMBOL,
  VERIFY_GRACE_WINDOW_MS,
  VERIFY_POLL_INTERVAL_MS,
} from './machines/registration/registration.actors'
export {
  ETH_SWAP_GAS_RESERVE_MULTIPLIER,
  type EthFunding,
  type EthPaymentQuote,
  EthSwapPaymentError,
  type PendingEthSwap,
  quoteEthPaymentActor,
  quoteEthSwapGasReserve,
  swapEthForUsdcActor,
} from './machines/registration/registration.eth.actors'
export type {
  ReauthorizeSession,
  RegistrationContext,
  RegistrationEvent,
  RegistrationInput,
  SessionReauthorization,
  UnsettledL2Bridge,
} from './machines/registration/registration.machine'
export {
  REGISTRATION_TX_IDS,
  registrationMachine,
} from './machines/registration/registration.machine'
// Registration persistence & resume
export type {
  PersistedRegistrationContext,
  PersistedRegistrationRecord,
  RegistrationPersistenceAdapter,
  ResumeTarget,
} from './machines/registration/registration.persistence'
export {
  buildRegistrationRecord,
  getResumeTarget,
  parseRegistrationRecord,
  REGISTRATION_PERSISTENCE_VERSION,
  serializeRegistrationContext,
  serializeRegistrationRecord,
  subscribeRegistrationPersistence,
} from './machines/registration/registration.persistence'
export type { ResolverChoice } from './machines/registration/registration.resolverChoice'
export type {
  RegistrationMachineActor,
  RegistrationMachineEvent,
  RegistrationMachineState,
} from './machines/registration/registration.types'
// Machines
export { transactionMachine } from './machines/transaction.machine'
export type {
  TransactionMachineActor,
  TransactionMachineEvent,
  TransactionMachineState,
} from './machines/transaction.types'
// Providers
export {
  TransactionManagerProvider,
  useActiveTransactions,
  useRecoveredTransactions,
  useTransaction,
  useTransactionManager,
} from './providers/TransactionManagerProvider'
// Services
export {
  type ArchivedTransaction,
  buildArchivedTransaction,
  transactionManager,
} from './providers/transactionManager'
export type {
  FailedRunPayloadV2,
  RunTelemetryEventSubscriber,
  RunTelemetrySubscriber,
  SerializedRunError,
  TransactionPhase,
  TransactionRunEventV2,
  TransactionRunInitialSnapshot,
  TransactionRunStatus,
} from './types/audit.types'
export type {
  EOASigner,
  L2FundingSource,
  RhinestoneSessionContext,
  RhinestoneSigner,
  Signer,
  TransactionInfra,
} from './types/signer.types'
export type {
  Call,
  CustomTransactionIntent,
  ENSRenewalTransactionIntent,
  EOABatchTransactionRequest,
  EOATransactionRequest,
  ETHTransferTransactionIntent,
  PaymentMethod,
  PaymentOption,
  RhinestoneTransactionRequest,
  SmartAccountConfig,
  TransactionFlowType,
  TransactionIntent,
  TransactionModalState,
  TransactionOptions,
  TransactionRequest,
  TransactionResult,
  TransactionStep,
  TransactionType,
} from './types/transaction.types'
export { getPrimaryCall } from './types/transaction.types'
