declare const TaggedError: <Tag extends string>(
  tag: Tag,
) => new <Args>(args: Args) => Error & Args
declare class HTTPException extends Error {}
export class FooError extends Error {} // expect: error-class-from-tagged-error
export class ExportedTypeError extends TypeError {} // expect: error-class-from-tagged-error
export class OutOfRangeError extends RangeError {} // expect: error-class-from-tagged-error
export class GlobalError extends globalThis.Error {} // expect: error-class-from-tagged-error
export const Inline = class extends Error {} // expect: error-class-from-tagged-error
export default class extends Error {} // expect: error-class-from-tagged-error
export class Tagged extends TaggedError('Tagged')<{ cause: unknown }> {}
export class Http extends HTTPException {}
export class Ours extends FooError {}
export interface ErrorShape extends Error {
  readonly code: number
}
