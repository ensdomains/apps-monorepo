import { createFileRoute } from '@tanstack/react-router'
import { useConnection } from 'wagmi'
import { NotFoundMessage } from '@/components/NotFoundMessage'
import {
  ConnectWalletMessage,
  EnsV2InfoMessage,
  HomeHeader,
  HomeSearchInput,
  RecentActivityTable,
  YourNames,
} from '@/features/dashboard/components'

export const Route = createFileRoute('/')({
  component: RouteComponent,
  notFoundComponent: () => <NotFoundMessage />,
  staticData: { hideSidebar: true },
})

function RouteComponent() {
  const { address } = useConnection()

  return (
    <main className="flex min-h-screen flex-col items-center gap-18 px-6 pt-6 pb-18">
      {/* `sm:items-start` pins the logo at the sidebar's y; below `sm` it centres. */}
      <div className="flex w-full flex-col items-center sm:flex-row sm:items-start">
        <HomeHeader />
      </div>

      {/* -mt-6 trims this one gap from the grid's 72px to 48px; the page's
          other gaps keep the 72px rhythm. */}
      <section className="-mt-6 flex w-full max-w-140 flex-col items-center gap-10">
        {/* Figma hero type (ABC Marist 36px / 350 / 1.35) has no matching text token. */}
        <h1 className="text-center font-[350] font-serif text-foreground text-h1 leading-[1.35]">
          Explore the source of truth <br className="hidden sm:inline" />
          for Ethereum Name Service
        </h1>
        <HomeSearchInput
          isHero
          ariaLabel="Search for a name, wallet, or contract"
        />
      </section>

      <section className="flex w-full max-w-175 flex-col gap-6">
        {address ? <YourNames address={address} /> : <ConnectWalletMessage />}
        <EnsV2InfoMessage />
        <RecentActivityTable />
      </section>
    </main>
  )
}
