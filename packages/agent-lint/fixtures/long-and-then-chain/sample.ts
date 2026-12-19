import { ok, okAsync, Result, type ResultAsync } from 'neverthrow'

declare const step: (value: number) => Result<number, Error>
declare const later: (value: number) => ResultAsync<number, Error>
declare const start: Result<number, Error>

export const three = start.andThen(step).andThen(step).andThen(step) // expect: long-and-then-chain
export const mixed = start // expect: long-and-then-chain
  .andThen(step)
  .map((value) => value + 1)
  .andThen(step)
  .mapErr((error) => error)
  .andThen(step)
  .match(
    (value) => value,
    () => 0,
  )
export const passed = [start.andThen(step).andThen(step).andThen(step).andThen(step)] // expect: long-and-then-chain
export const nested = start // expect: long-and-then-chain
  .andThen((value) => ok(value).andThen(step).andThen(step))
  .map((value) => value)
export const nestedOnce = start.andThen((value) => step(value).andThen((next) => step(next).andThen(step))) // expect: long-and-then-chain
export const returnedInBlock = start.andThen((value) => { // expect: long-and-then-chain
  const doubled = value * 2
  return step(doubled).andThen(step).andThen(step)
})
export const inParentheses = start.andThen((value) => (step(value).andThen(step))).andThen(step) // expect: long-and-then-chain
export const asynchronous = start.andThen(step).asyncAndThen(later).andThen(later) // expect: long-and-then-chain
export const withFunction = start.andThen(function (value) { // expect: long-and-then-chain
  return step(value).andThen(step).andThen(step)
})

export const two = start.andThen(step).andThen(step).map((value) => value * 2)
export const twoNested = start.andThen((value) => step(value).andThen(step))
export const withThrough = start.andThen(step).andThrough(step).andThen(step)
export const asyncThrough = start.asyncAndThen(later).asyncAndThrough(later).andThen(later)
export const inMap = start.andThen((value) => ok(value).map((inner) => step(inner).andThen(step))).andThen(step)
export const inCombine = start.andThen((value) => Result.combine([step(value).andThen(step), step(value)])).andThen(step)
export const inOrElse = start.andThen((value) => step(value).orElse(() => ok(0).andThen(step))).andThen(step)
export const notReturned = start.andThen((value) => {
  const kept = step(value).andThen(step)
  return kept
}).andThen(step)
export const inBranch = start.andThen((value) => {
  if (value > 0) return step(value).andThen(step)
  return okAsync(value)
})
export const other = start.map(step).orElse(() => ok(0)).map(step)
