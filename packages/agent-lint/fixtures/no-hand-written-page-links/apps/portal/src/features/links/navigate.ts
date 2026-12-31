declare const url: string
declare const name: string

export const openWallet = (): void => window.location.assign(url)
export const leaveForPlans = (): void => {
  window.location.href = '/garden-plans' // expect: no-hand-written-page-links
}
export const goToRegistry = (): void => window.location.assign('/registry') // expect: no-hand-written-page-links
export const replaceWithSearch = (): void => window.location.replace(`/search?q=${name}`) // expect: no-hand-written-page-links
export const goHome = (): void => window.location.assign('/')
export const goToSite = (): void => window.location.assign('https://ens.domains')
export const goToFile = (): void => window.location.assign('/report.csv')
export const goToName = (): void => window.location.assign(`/${name}`)
export const reload = (): void => {
  window.location.href = url
}
export const readHref = (): string => window.location.href
export const sectionOnly = (): void => {
  window.location.hash = '#names'
}
