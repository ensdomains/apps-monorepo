import type { MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import { match, P } from 'ts-pattern'
import type { RegistrationStage } from '../../../state/registration.stages'

export type RegisteringTxSnapshot = {
  value: RegistrationStage
  resolverTxId?: string
  commitmentTxId?: string
  approvalTxId?: string
  registrationTxId?: string
  ethRecordSyncTxId?: string
  primaryNameTxId?: string
  /** The L2 a run pays from, whose commit leg the wallet signs there. */
  l2FundingChainName?: string
}

export type TransactionState = string | undefined

export type StageMessages = {
  stageLabel: MessageDescriptor
  stageDescription?: MessageDescriptor
}

const WALLET_PROMPT_MESSAGES: StageMessages = {
  stageLabel: msg`Switch over to your wallet to confirm`,
  stageDescription: msg`Switch over to your wallet to confirm`,
}

export const getRegistrationStageMessages = (
  tx: RegisteringTxSnapshot,
  txState: TransactionState,
  highestProgressStage?: RegistrationStage,
  isAwaitingWallet = false,
): StageMessages =>
  // Only while the wallet holds the step's transaction; preparing and the receipt keep their copy.
  isAwaitingWallet && txState === 'submitting'
    ? WALLET_PROMPT_MESSAGES
    : getStageMessages(tx, txState, highestProgressStage)

const getStageMessages = (
  tx: RegisteringTxSnapshot,
  txState: TransactionState,
  highestProgressStage?: RegistrationStage,
): StageMessages =>
  match({
    stage:
      tx.value === 'reauthorizingSession'
        ? tx.value
        : (highestProgressStage ?? tx.value),
    txState,
    l2ChainName: tx.l2FundingChainName,
  })
    .returnType<StageMessages>()
    .with(
      {
        stage: P.union('bridgingFromL2', 'waitingForL2Bridge'),
        l2ChainName: P.string,
      },
      ({ l2ChainName }) => ({
        stageLabel: msg`Paying from ${l2ChainName}`,
        stageDescription: msg`Approve USDC on ${l2ChainName} if your wallet asks, then sign the payment`,
      }),
    )
    // An earlier payment may still arrive, so nothing is signed until it does.
    .with(
      { stage: P.union('awaitingL2Bridge', 'awaitingPriorL2BridgeTx') },
      () => ({
        stageLabel: msg`Checking your earlier payment`,
        stageDescription: msg`Waiting for the payment you already signed to arrive`,
      }),
    )
    .with({ stage: 'swappingEth' }, () => ({
      stageLabel: msg`Swapping ETH for USDC`,
      stageDescription: msg`Confirm the swap in your wallet, then wait for it to complete`,
    }))
    .with({ stage: 'idle' }, () => ({
      stageLabel: msg`Idle`,
      stageDescription: msg`The registration flow is idle`,
    }))
    .with({ stage: 'settingUpRegistration' }, () => ({
      stageLabel: msg`Setting up registration`,
      stageDescription: msg`Preparing your registration`,
    }))
    .with({ stage: 'checkingResolver' }, () => ({
      stageLabel: msg`Checking resolver`,
      stageDescription: msg`Checking whether your resolver is already deployed`,
    }))
    .with({ stage: 'deployingResolver' }, () => ({
      stageLabel: msg`Deploying resolver`,
      stageDescription: msg`Deploying the resolver`,
    }))
    .with(
      { stage: 'waitingForResolverDeployment', txState: 'submitting' },
      () => ({
        stageLabel: msg`Waiting for resolver submission`,
      }),
    )
    .with(
      { stage: 'waitingForResolverDeployment', txState: 'pending' },
      () => ({
        stageLabel: msg`Waiting for resolver deployment`,
        stageDescription: msg`Waiting for the resolver deployment`,
      }),
    )
    .with({ stage: 'preparingCommitment' }, () => ({
      stageLabel: msg`Preparing commitment`,
      stageDescription: msg`Preparing the commitment`,
    }))
    .with({ stage: 'committingTransaction' }, () => ({
      stageLabel: msg`Submitting commitment transaction`,
      stageDescription: msg`Submitting the commitment transaction`,
    }))
    .with({ stage: 'waitingForCommitment', txState: 'submitting' }, () => ({
      stageLabel: msg`Waiting for commitment submission`,
    }))
    .with({ stage: 'waitingForCommitment', txState: 'pending' }, () => ({
      stageLabel: msg`Waiting for commitment receipt`,
    }))
    .with({ stage: 'waitingForCommitment' }, () => ({
      stageLabel: msg`Waiting for commitment confirmation`,
      stageDescription: msg`Waiting for the commitment confirmation`,
    }))
    .with({ stage: 'fetchingCommitmentAge' }, () => ({
      stageLabel: msg`Reading commitment window`,
      stageDescription: msg`Reading the commit-reveal window from the registrar`,
    }))
    .with({ stage: 'commitmentCooldown' }, () => ({
      stageLabel: msg`Waiting for commitment cooldown`,
      stageDescription: msg`The registrar requires a short wait between commit and register`,
    }))
    .with({ stage: 'validatingCommitment' }, () => ({
      stageLabel: msg`Validating commitment`,
      stageDescription: msg`Validating the commitment`,
    }))
    .with({ stage: 'checkingAllowance' }, () => ({
      stageLabel: msg`Checking token allowance`,
      stageDescription: msg`Checking whether a payment approval is needed`,
    }))
    .with({ stage: 'signingFundingPermit' }, () => ({
      stageLabel: msg`Approve payment`,
      stageDescription: msg`Switch over to your wallet to confirm`,
    }))
    .with({ stage: 'reauthorizingSession' }, () => ({
      stageLabel: msg`Confirm updated network fees`,
      stageDescription: msg`Network fees changed since you authorized this registration. Switch over to your wallet to confirm.`,
    }))
    .with({ stage: 'submittingRhinestoneBundle' }, () => ({
      stageLabel: msg`Submitting approval and registration`,
      stageDescription: msg`Authorizing payment and registering your name`,
    }))
    .with(
      { stage: 'waitingForRhinestoneBundle', txState: 'submitting' },
      () => ({
        stageLabel: msg`Submitting registration bundle`,
      }),
    )
    .with({ stage: 'waitingForRhinestoneBundle' }, () => ({
      stageLabel: msg`Waiting for registration confirmation`,
      stageDescription: msg`Waiting for the registration transaction`,
    }))
    .with({ stage: 'approvingToken' }, () => ({
      stageLabel: msg`Approving payment token`,
      stageDescription: msg`Approving the payment token`,
    }))
    .with({ stage: 'waitingForApproval' }, () => ({
      stageLabel: msg`Waiting for approval confirmation`,
      stageDescription: msg`Waiting for the approval confirmation`,
    }))
    .with({ stage: 'registeringDomain' }, () => ({
      stageLabel: msg`Submitting registration transaction`,
      stageDescription: msg`Submitting the registration transaction`,
    }))
    .with({ stage: 'waitingForRegistration' }, () => ({
      stageLabel: msg`Waiting for registration confirmation`,
      stageDescription: msg`Waiting for the registration confirmation`,
    }))
    .with({ stage: 'verifyingRegistration' }, () => ({
      stageLabel: msg`Verifying registration on-chain`,
      stageDescription: msg`Confirming the name is now owned by your account`,
    }))
    .with({ stage: 'postRegistrationSetup' }, () => ({
      stageLabel: msg`Finishing setup`,
      stageDescription: msg`Preparing your newly registered name`,
    }))
    .with({ stage: 'syncingEthRecord' }, () => ({
      stageLabel: msg`Setting ETH address record`,
      stageDescription: msg`Setting the default wallet address on your name`,
    }))
    .with({ stage: 'waitingForEthRecordSync', txState: 'submitting' }, () => ({
      stageLabel: msg`Setting ETH address record`,
      stageDescription: msg`Setting the default wallet address on your name`,
    }))
    .with({ stage: 'waitingForEthRecordSync' }, () => ({
      stageLabel: msg`Waiting for ETH address record confirmation`,
      stageDescription: msg`Waiting for ETH address record confirmation`,
    }))
    .with({ stage: 'settingPrimaryName', txState: 'submitting' }, () => ({
      stageLabel: msg`Setting primary name`,
      stageDescription: msg`Submitting primary name update`,
    }))
    .with({ stage: 'settingPrimaryName', txState: 'pending' }, () => ({
      stageLabel: msg`Setting primary name`,
      stageDescription: msg`Waiting for primary name confirmation`,
    }))
    .with({ stage: 'settingPrimaryName' }, () => ({
      stageLabel: msg`Setting primary name`,
      stageDescription: msg`Submitting primary name update`,
    }))
    .with({ stage: 'success' }, () => ({
      stageLabel: msg`Registration complete`,
      stageDescription: msg`Registration complete`,
    }))
    .with({ stage: 'error' }, () => ({
      stageLabel: msg`Registration failed`,
      stageDescription: msg`Registration failed`,
    }))
    .otherwise(() => ({
      stageLabel: msg`Registration in progress`,
      stageDescription: msg`Registration in progress`,
    }))
