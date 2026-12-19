declare const work: () => void
declare const p: Promise<number>
declare const isNumber: (v: unknown) => v is number

export const swallowBare = () => {
  try {
    work()
  } catch {} // expect: no-empty-catch
}

export const swallowNamed = () => {
  try {
    work()
  } catch (error) {} // expect: no-empty-catch
}

export const swallowShortNote = () => {
  try {
    work()
  } catch { // expect: no-empty-catch
    // noop
  }
}

export const explained = () => {
  try {
    work()
  } catch {
    // Storage the browser refuses to open holds nothing to forget.
  }
}

export const swallowStatement = () => {
  p.catch(() => {}) // expect: no-empty-catch
}
export const swallowAwaited = async () => {
  await p.catch(() => undefined) // expect: no-empty-catch
}
export const swallowVoided = () => {
  void p.catch((_error) => null) // expect: no-empty-catch
}
export const explainedPromise = () => {
  p.catch(() => {
    /* the beacon is best-effort; a lost ping changes nothing */
  })
}

export const handled = () => {
  try {
    work()
  } catch (error) {
    console.error(error)
  }
}
export const sentinelChecked = async () => {
  const value = await p.catch(() => undefined)
  return isNumber(value) ? value : 0
}
export const defaults = { accept: () => {}, decline: () => {} }

export const swallowFunction = () => {
  p.catch(function () {}) // expect: no-empty-catch
}
export const swallowNamedFunction = () => {
  void p.catch(function (_error) {}) // expect: no-empty-catch
}
export const swallowWithName = () => {
  void p.catch(function skip() {}) // expect: no-empty-catch
}
export const swallowWithNameAndError = () => {
  p.catch(function ignore(_error) {}) // expect: no-empty-catch
}
export const explainedWithName = () => {
  p.catch(function skip() {
    // the prefetch only warms a cache; a miss is harmless
  })
}
export const handledWithName = () => {
  p.catch(function report(error) {
    console.error(error)
  })
}
export const swallowFalse = () => {
  p.catch(() => false) // expect: no-empty-catch
}
export const swallowNumber = async () => {
  await p.catch((_error) => 0) // expect: no-empty-catch
}
export const swallowNegative = () => {
  void p.catch(() => -1) // expect: no-empty-catch
}
export const swallowBigint = () => {
  p.catch(() => 0n) // expect: no-empty-catch
}
export const swallowEmptyString = () => {
  p.catch(() => '') // expect: no-empty-catch
}
export const swallowEmptyArray = () => {
  p.catch(() => []) // expect: no-empty-catch
}
export const swallowEmptyObject = () => {
  p.catch(() => ({})) // expect: no-empty-catch
}
export const explainedFunction = () => {
  p.catch(function () {
    // the prefetch only warms a cache; a miss is harmless
  })
}
export const explainedLiteral = () => {
  p.catch(() => /* a failed warm-up leaves the cache cold */ false)
}
export const functionHandled = () => {
  p.catch(function (error) {
    console.error(error)
  })
}
export const literalUsed = async () => {
  const value = await p.catch(() => false)
  return value
}
export const fullArray = () => {
  p.catch(() => [0])
}
export const negated = () => {
  p.catch(() => !p)
}
