import { vi } from 'vitest'

/** Makes the local calendar day, from `Date`'s getters or `Temporal.Now.plainDateISO()`, read as a viewer in `timeZone` sees it. */
export const mockTimeZone = (timeZone: string): void => {
  const local = (date: Date) =>
    Temporal.Instant.fromEpochMilliseconds(date.getTime()).toZonedDateTimeISO(
      timeZone,
    )
  vi.spyOn(Date.prototype, 'getFullYear').mockImplementation(function (
    this: Date,
  ) {
    return local(this).year
  })
  vi.spyOn(Date.prototype, 'getMonth').mockImplementation(function (
    this: Date,
  ) {
    return local(this).month - 1
  })
  vi.spyOn(Date.prototype, 'getDate').mockImplementation(function (this: Date) {
    return local(this).day
  })
  vi.spyOn(Temporal.Now, 'plainDateISO').mockImplementation((zone = timeZone) =>
    Temporal.Now.zonedDateTimeISO(zone).toPlainDate(),
  )
}
