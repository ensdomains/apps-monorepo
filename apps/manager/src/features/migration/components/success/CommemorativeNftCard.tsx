import SiOpensea from '@icons-pack/react-simple-icons/icons/SiOpensea'
import SiTelegram from '@icons-pack/react-simple-icons/icons/SiTelegram'
import SiX from '@icons-pack/react-simple-icons/icons/SiX'
import { Trans } from '@lingui/react/macro'
import { useReducedMotion } from 'motion/react'
import { type ReactNode, type Ref, useEffect, useState } from 'react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { MSymbol } from '@/components/ui/material-symbol'
import { useCopyFeedback } from '@/hooks/useCopyFeedback'
import { track } from '@/lib/posthog/events'
import { cn } from '@/lib/utils'
import {
  buildCommemorativeNftRendererUrl,
  getCommemorativeNftConfig,
} from '../../commemorative-nft/config'
import {
  CommemorativeNftRendererSurface,
  nftRendererFrameClassName,
} from './CommemorativeNftRendererSurface'
import { CommemorativeNftSurpriseCard } from './CommemorativeNftSurpriseCard'
import { CommemorativeNftTraitsTooltip } from './CommemorativeNftTraitsTooltip'
import type {
  CommemorativeNftCardData,
  MigrationSuccessDialogState,
} from './MigrationSuccessDialog.types'
import { NftVideoDownloadAction } from './NftVideoDownloadAction'
import type { NftRevealFrame } from './useCommemorativeNftRenderer'
import { useNftArtworkLoading } from './useNftArtworkLoading'
import { useNftArtworkVisibility } from './useNftArtworkVisibility'
import { useNftAssetDownload } from './useNftAssetDownload'
import { useNftReveal } from './useNftReveal'
import { useNftShareEntrance } from './useNftShareEntrance'
import { useNftVideoDownload } from './useNftVideoDownload'

type SocialControlProps = {
  readonly isDisabled: boolean
  readonly href?: string
  readonly icon: ReactNode
  readonly children: ReactNode
}

const socialControlClassName =
  'flex size-11 items-center justify-center rounded-full border-4 border-transparent bg-white bg-clip-padding text-ens-garnet-500 transition-colors hover:bg-ens-garnet-50 focus-visible:outline-2 focus-visible:outline-ens-garnet-900 focus-visible:outline-offset-1 disabled:cursor-not-allowed disabled:opacity-40 motion-reduce:transition-none'

type CardDialogState = MigrationSuccessDialogState & {
  readonly card: CommemorativeNftCardData
}

const hasCardData = (
  state: MigrationSuccessDialogState,
): state is CardDialogState => 'card' in state && !!state.card

const SocialControl = ({
  isDisabled,
  href,
  icon,
  children,
}: SocialControlProps) => {
  if (href && !isDisabled) {
    return (
      <a
        className={socialControlClassName}
        data-nft-share-action
        href={href}
        rel="noreferrer"
        target="_blank"
      >
        {icon}
        <span className="sr-only">{children}</span>
      </a>
    )
  }

  return (
    <button
      className={socialControlClassName}
      data-nft-share-action
      disabled
      type="button"
    >
      {icon}
      <span className="sr-only">{children}</span>
    </button>
  )
}

const SharingRail = ({
  isDisabled,
  state,
  variant,
}: {
  readonly isDisabled: boolean
  readonly state: CardDialogState
  readonly variant: CardVariant
}) => {
  const { copy } = useCopyFeedback()
  const externalUrl = state.card.shareUrls.external
  const hasDownload = !!state.card.assets.imageUrl
  const { download, pending } = useNftAssetDownload(state.card.assets.imageUrl)
  const video = useNftVideoDownload(state.card.eligibility)
  const stackedActionClassName =
    variant === 'dialog'
      ? 'relative z-10 flex basis-full justify-center md:basis-auto md:justify-start'
      : 'relative z-10'

  return (
    <div
      className={
        variant === 'dialog'
          ? 'contents md:flex md:flex-col md:gap-2'
          : 'flex flex-col'
      }
    >
      <fieldset
        className={cn(
          'relative z-10 flex shrink-0 border-0 p-0',
          variant === 'dialog'
            ? 'flex-row items-center gap-2 md:flex-col'
            : 'flex-col',
        )}
      >
        <legend className="sr-only">
          <Trans>NFT actions</Trans>
        </legend>
        {state.status === 'minted' ? (
          <>
            <SocialControl
              href={state.card.shareUrls.x}
              icon={<SiX aria-hidden className="size-4.5" />}
              isDisabled={isDisabled}
            >
              <Trans>Share on X</Trans>
            </SocialControl>
            <SocialControl
              href={state.card.shareUrls.telegram}
              icon={<SiTelegram aria-hidden className="size-4.5" />}
              isDisabled={isDisabled}
            >
              <Trans>Share on Telegram</Trans>
            </SocialControl>
          </>
        ) : null}
      </fieldset>
      {state.status === 'minted' && state.card.marketplaceUrl ? (
        <div className={stackedActionClassName}>
          <SocialControl
            href={state.card.marketplaceUrl}
            icon={<SiOpensea aria-hidden className="size-4.5" />}
            isDisabled={isDisabled}
          >
            <Trans>View on OpenSea</Trans>
          </SocialControl>
        </div>
      ) : null}
      {state.status === 'minted' ? (
        <div className={stackedActionClassName}>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                className={socialControlClassName}
                data-nft-share-action
                disabled={isDisabled || (!externalUrl && !hasDownload)}
                type="button"
              >
                <MSymbol
                  aria-hidden
                  className="ms-wght-500 text-xl/none"
                  symbol="more_horiz"
                />
                <span className="sr-only">
                  <Trans>More NFT actions</Trans>
                </span>
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-44" side="left">
              <DropdownMenuItem
                aria-busy={pending}
                disabled={!hasDownload || pending}
                onSelect={() => void download()}
              >
                <MSymbol aria-hidden className="text-lg" symbol="download" />
                {pending ? (
                  <Trans>Downloading artwork…</Trans>
                ) : (
                  <Trans>Download WebP</Trans>
                )}
              </DropdownMenuItem>
              <NftVideoDownloadAction video={video} />
              {externalUrl ? (
                <>
                  <DropdownMenuItem asChild>
                    <a href={externalUrl} rel="noreferrer" target="_blank">
                      <MSymbol
                        aria-hidden
                        className="text-lg"
                        symbol="arrow_outward"
                      />
                      <Trans>Open NFT in a new tab</Trans>
                    </a>
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => void copy(externalUrl)}>
                    <MSymbol
                      aria-hidden
                      className="text-lg"
                      symbol="content_copy"
                    />
                    <Trans>Copy link</Trans>
                  </DropdownMenuItem>
                </>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      ) : null}
    </div>
  )
}

type CardVariant = 'dialog' | 'profile' | 'dashboard'
export type CommemorativeNftArtworkStatus = 'loading' | 'ready' | 'error'

type ArtworkStatusCallback = (status: CommemorativeNftArtworkStatus) => void

const ArtworkActions = ({
  isDisabled,
  state,
  variant,
}: {
  readonly isDisabled: boolean
  readonly state: CardDialogState
  readonly variant: CardVariant
}) => {
  const actionsRef = useNftShareEntrance(state.status)

  return (
    <div
      className={cn(
        variant === 'dialog'
          ? 'flex w-full flex-wrap items-center justify-center gap-2 md:col-start-3 md:ml-3 md:w-auto md:flex-col md:flex-nowrap md:self-stretch md:justify-self-start'
          : 'absolute left-full ml-3 flex flex-col',
        variant === 'dialog' &&
          (state.status === 'minted' ? 'md:justify-between' : 'md:justify-end'),
        variant === 'profile'
          ? 'top-1/2 -translate-y-1/2'
          : variant === 'dashboard'
            ? 'bottom-0 min-h-full justify-between gap-3'
            : undefined,
      )}
      ref={actionsRef}
    >
      {state.status === 'minted' ? (
        <SharingRail isDisabled={isDisabled} state={state} variant={variant} />
      ) : null}
      {variant === 'profile' ? null : (
        <CommemorativeNftTraitsTooltip
          learnMoreUrl={state.card.learnMoreUrl}
          marketplaceUrl={
            state.status === 'minted' ? state.card.marketplaceUrl : undefined
          }
          traits={state.card.eligibility.traits}
        />
      )}
    </div>
  )
}

const cardFrameStyles = {
  dialog: {
    frame: 'flex-col gap-3 md:grid md:grid-cols-[1fr_240px_1fr] md:gap-0',
    artwork: 'aspect-nft-card max-w-[240px]',
  },
  profile: {
    frame: 'h-77',
    artwork: 'aspect-nft-card-profile max-w-50',
  },
  dashboard: {
    frame: 'h-92',
    artwork: 'aspect-nft-card max-w-56',
  },
} as const

const CardFrame = ({
  children,
  frameRef,
  variant,
  actions,
}: {
  readonly children: ReactNode
  readonly frameRef?: Ref<HTMLDivElement>
  readonly variant: CardVariant
  readonly actions?: ReactNode
}) => (
  <div
    className={cn(
      'flex w-full items-center justify-center',
      cardFrameStyles[variant].frame,
    )}
    ref={frameRef}
  >
    <div
      className={cn(
        'group/nft-card relative',
        variant === 'dialog' ? 'w-full md:col-start-2' : 'w-[calc(100%-7rem)]',
        cardFrameStyles[variant].artwork,
      )}
    >
      {children}
      {variant === 'dialog' ? null : actions}
    </div>
    {variant === 'dialog' ? actions : null}
  </div>
)

const ArtworkLoading = () => (
  <div className="absolute inset-0" role="status">
    <CommemorativeNftSurpriseCard className="w-full" />
    <span className="sr-only">
      <Trans>Loading NFT artwork…</Trans>
    </span>
  </div>
)

const RevealCover = ({
  frame,
  host,
  showArtwork,
  failed,
}: {
  readonly frame: NftRevealFrame | undefined
  readonly host: Ref<HTMLDivElement>
  readonly showArtwork: boolean
  readonly failed: boolean
}) => (
  <div
    className={cn(
      'pointer-events-none z-10',
      frame ? nftRendererFrameClassName : 'absolute inset-0',
    )}
  >
    <div
      className="absolute"
      style={
        frame
          ? {
              left: `${frame.x * 100}%`,
              top: `${frame.y * 100}%`,
              width: `${frame.width * 100}%`,
              height: `${frame.height * 100}%`,
            }
          : { inset: 0 }
      }
    >
      <div
        aria-hidden={showArtwork || failed}
        className={cn(
          'absolute inset-0',
          showArtwork ? 'opacity-0' : 'opacity-100',
        )}
      >
        <ArtworkLoading />
      </div>
      <div
        aria-hidden
        className="absolute inset-0 overflow-hidden rounded-lg"
        ref={host}
      />
    </div>
  </div>
)

// Older renderers lack a held pose, so expose their live card after the reveal.
const canShowLiveArtwork = (
  showArtwork: boolean,
  frame: NftRevealFrame | undefined,
  ready: boolean,
) => showArtwork && (!!frame || ready)

const shouldAnimateReveal = (
  variant: CardVariant,
  status: MigrationSuccessDialogState['status'],
  reducedMotion: boolean | null,
) => variant === 'dialog' && status !== 'minted' && !reducedMotion

const useRevealedArtwork = (
  params: Parameters<typeof useNftArtworkLoading>[0] & {
    readonly revealEnabled: boolean
    readonly visible: boolean
  },
) => {
  const artwork = useNftArtworkLoading(params)
  const reveal = useNftReveal({
    enabled: params.revealEnabled && !artwork.imageFailed,
    status: artwork.status,
    visible: params.visible,
  })
  return { artwork, reveal }
}

const ArtworkCard = ({
  active,
  interactive,
  onStatusChange,
  onRetry,
  rendererUrl,
  state,
  variant,
}: {
  readonly active: boolean
  readonly interactive: boolean
  readonly onStatusChange?: ArtworkStatusCallback
  readonly onRetry: () => void
  readonly rendererUrl: string | undefined
  readonly state: CardDialogState
  readonly variant: CardVariant
}) => {
  const visibility = useNftArtworkVisibility(active)
  const shouldReduceMotion = useReducedMotion()
  const [playArtwork, setPlayArtwork] = useState(false)
  const [revealFrame, setRevealFrame] = useState<NftRevealFrame>()
  const reducedMotionStill = !!shouldReduceMotion && !playArtwork
  const imageUrl = state.card.assets.imageUrl
  const revealEnabled = shouldAnimateReveal(
    variant,
    state.status,
    shouldReduceMotion,
  )
  const { artwork, reveal } = useRevealedArtwork({
    imageUrl,
    revealEnabled,
    visible: visibility.visible,
    animate: visibility.visible && !reducedMotionStill,
    waitingForVisibility: active && !reducedMotionStill && !visibility.resolved,
  })
  const { status } = artwork
  const artworkReady = status === 'ready'
  const artworkFailed = status === 'error'
  const {
    ready: presentationReady,
    showArtwork,
    status: presentationStatus,
  } = reveal
  const showLiveArtwork = canShowLiveArtwork(
    showArtwork,
    revealFrame,
    presentationReady,
  )

  useEffect(() => {
    onStatusChange?.(presentationStatus)
  }, [onStatusChange, presentationStatus])

  useEffect(() => {
    if (shouldReduceMotion)
      track('nft:renderer_fallback', { reason: 'reduced_motion' })
  }, [shouldReduceMotion])

  return (
    <CardFrame
      actions={
        presentationReady ? (
          <ArtworkActions
            isDisabled={!artworkReady}
            state={state}
            variant={variant}
          />
        ) : null
      }
      frameRef={visibility.ref}
      variant={variant}
    >
      <RevealCover
        failed={artworkFailed}
        frame={revealFrame}
        host={reveal.host}
        showArtwork={showArtwork}
      />
      {/* Let outside taps dismiss traits before interacting with the iframe. */}
      <div
        className={cn(
          'absolute inset-0 group-has-[[data-nft-traits-trigger][data-state=open]]/nft-card:pointer-events-none',
          showLiveArtwork ? 'opacity-100' : 'opacity-0',
        )}
      >
        {artwork.imageReady ? (
          <img
            alt={`Commemorative ENS NFT for ${state.card.eligibility.rendererName}`}
            aria-hidden={!artworkReady}
            className={cn(
              'pointer-events-none absolute inset-0 h-full w-full select-none rounded-lg object-contain drop-shadow-[0_7px_7px_rgba(90,0,36,0.2)] transition-opacity duration-300 ease-out motion-reduce:transition-none',
              artworkReady && !artwork.animationReady
                ? 'opacity-100'
                : 'opacity-0',
            )}
            decoding="async"
            draggable={false}
            src={imageUrl}
          />
        ) : null}
        {artwork.renderAnimation ? (
          <CommemorativeNftRendererSurface
            eligibility={state.card.eligibility}
            holdForReveal={revealEnabled && !presentationReady}
            interactive={interactive && presentationReady}
            onError={artwork.onRendererError}
            onReady={artwork.onRendererReady}
            onRevealFrame={setRevealFrame}
            placeholder={false}
            rendererUrl={rendererUrl}
          />
        ) : null}
      </div>
      {reducedMotionStill && artworkReady ? (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center">
          <button
            className="pointer-events-auto min-h-11 rounded-lg border border-ens-garnet-900 bg-ens-garnet-100 px-4 py-2 text-ens-garnet-900 text-sm focus-visible:outline-2 focus-visible:outline-ens-garnet-900 focus-visible:outline-offset-2"
            onClick={() => setPlayArtwork(true)}
            type="button"
          >
            <Trans>Play artwork</Trans>
          </button>
        </div>
      ) : null}
      {artworkFailed ? (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 rounded-lg bg-ens-garnet-100/95 p-4 text-center text-ens-garnet-900 text-sm">
          <p role="status">
            <Trans>Artwork could not be loaded.</Trans>
          </p>
          <button
            className="min-h-11 rounded-lg border border-ens-garnet-900 px-4 py-2 font-medium focus-visible:outline-2 focus-visible:outline-ens-garnet-900 focus-visible:outline-offset-2"
            onClick={onRetry}
            type="button"
          >
            <Trans>Retry artwork</Trans>
          </button>
        </div>
      ) : null}
    </CardFrame>
  )
}

const RetryableArtworkCard = (
  props: Omit<Parameters<typeof ArtworkCard>[0], 'onRetry'>,
) => {
  const [attempt, setAttempt] = useState(0)
  return (
    <ArtworkCard
      {...props}
      key={attempt}
      onRetry={() => setAttempt((current) => current + 1)}
    />
  )
}

export const CommemorativeNftCard = ({
  active = true,
  interactive = true,
  onStatusChange,
  state,
  variant = 'profile',
}: {
  readonly active?: boolean
  readonly interactive?: boolean
  readonly onStatusChange?: ArtworkStatusCallback
  readonly state: MigrationSuccessDialogState
  readonly variant?: CardVariant
}) => {
  const cardState = hasCardData(state) ? state : undefined
  const rendererOrigin = getCommemorativeNftConfig().rendererOrigin
  const rendererUrl = cardState
    ? buildCommemorativeNftRendererUrl({
        eligibility: cardState.card.eligibility,
        rendererOrigin,
      })
    : undefined

  if (!cardState)
    return (
      <CardFrame variant={variant}>
        <ArtworkLoading />
      </CardFrame>
    )

  return (
    <RetryableArtworkCard
      active={active}
      interactive={interactive}
      key={`${rendererUrl}:${cardState.card.eligibility.rendererName}:${cardState.card.assets.imageUrl}`}
      onStatusChange={onStatusChange}
      rendererUrl={rendererUrl}
      state={cardState}
      variant={variant}
    />
  )
}
