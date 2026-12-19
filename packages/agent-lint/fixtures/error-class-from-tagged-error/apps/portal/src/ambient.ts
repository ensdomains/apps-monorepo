declare module 'some-library' {
  export class LibraryError extends Error {}
}
declare global {
  class GlobalLibraryError extends Error {}
}
export {}
