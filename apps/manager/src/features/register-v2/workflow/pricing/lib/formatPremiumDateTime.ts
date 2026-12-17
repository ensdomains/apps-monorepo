const premiumDateTimeFormat = new Intl.DateTimeFormat('en-US', {
  month: 'long',
  day: 'numeric',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
})

/** Formats an epoch timestamp as local date + time for premium cooldown UI. */
export const formatPremiumDateTimeLocal = (epochMs: number): string => {
  const parts = premiumDateTimeFormat.formatToParts(new Date(epochMs))
  return parts
    .map((part, index) =>
      // No-break space before AM/PM so the time never wraps mid-way.
      part.type === 'literal' && parts[index + 1]?.type === 'dayPeriod'
        ? '\u00A0'
        : part.value,
    )
    .join('')
}
