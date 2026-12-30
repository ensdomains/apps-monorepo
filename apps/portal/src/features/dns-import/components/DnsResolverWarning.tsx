import { TriangleAlert } from 'lucide-react'

/**
 * The default resolver answers for the domain's subdomains from DNS. A
 * different resolver replaces it, and it does not read DNS.
 */
export const DnsResolverWarning = () => (
  <div
    role="note"
    className="flex items-start gap-2 rounded-sm bg-message-warning-fill p-3 text-p text-message-warning-text"
  >
    <TriangleAlert className="size-4 shrink-0 mt-0.5" strokeWidth={1.5} />
    <span>
      Changing the resolver breaks any subdomains you set up only in DNS.
    </span>
  </div>
)
