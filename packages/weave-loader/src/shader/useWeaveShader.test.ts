import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useWeaveShader, type WeaveShaderOptions } from './useWeaveShader'

// The hook renders once; its effects run when `mount` commits.
const effects = vi.hoisted((): (() => void)[] => [])
vi.mock('react', () => ({
  useRef: (initial: unknown) => ({ current: initial }),
  useState: (initial: unknown) => [initial, () => undefined],
  useCallback: (callback: unknown) => callback,
  useEffect: (effect: () => void) => effects.push(effect),
}))

const calls: unknown[][] = []
let now = 0
let nextFrame: FrameRequestCallback | undefined

/** A uniform's location is its name, or null when the shader leaves it out. */
const recordCall =
  (missing: ReadonlySet<string>, method: string | symbol) =>
  (...args: unknown[]) => {
    calls.push([method, ...args])
    if (method !== 'getUniformLocation') return true
    return missing.has(String(args[1])) ? null : args[1]
  }

const renderOnce = <Result>(hook: () => Result) => hook()

function mount(options: WeaveShaderOptions, missing = new Set<string>()) {
  const result = renderOnce(() => useWeaveShader('vertex', 'fragment', options))
  const gl = new Proxy({}, { get: (_, method) => recordCall(missing, method) })
  const canvas = { style: {}, width: 0, height: 0, getContext: () => gl }
  const container = { getBoundingClientRect: () => ({ width: 50, height: 50 }) }
  Reflect.set(result.canvasRef, 'current', canvas)
  Reflect.set(result.containerRef, 'current', container)
  for (const effect of effects.splice(0)) effect()
}

/** The uniforms the latest frame set, by location. */
function lastFrameUniforms() {
  const start = calls.map(([method]) => method).lastIndexOf('useProgram')
  const uniforms = calls
    .slice(start)
    .filter(([method]) => String(method).startsWith('uniform'))
  return new Map(uniforms.map(([, location, ...values]) => [location, values]))
}

describe('useWeaveShader frame uniforms', () => {
  beforeEach(() => {
    calls.length = 0
    now = 1_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    vi.spyOn(Math, 'random').mockReturnValue(0.5)
    const events = { addEventListener() {}, removeEventListener() {} }
    vi.stubGlobal('window', events)
    vi.stubGlobal('document', { visibilityState: 'visible', ...events })
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      nextFrame = callback
      return 1
    })
    const observer = class {
      observe() {}
      disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', observer)
    vi.stubGlobal('IntersectionObserver', observer)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('sets the shimmer, colorway and resting uniforms from the options', () => {
    mount({
      shimmer: true,
      shimmerSpeed: 3,
      colorwaySeed: 12,
      colorwayIncludeMask: 21,
      colorwayBleedDraftCoupled: false,
      useAllColorways: false,
    })
    const uniforms = lastFrameUniforms()
    expect(uniforms.get('u_shimmer')).toEqual([1])
    expect(uniforms.get('u_shimmerSpeed')).toEqual([3])
    expect(uniforms.get('u_useAllColorways')).toEqual([0])
    expect(uniforms.get('u_colorwaySeed')).toEqual([12])
    expect(uniforms.get('u_colorwayBleedDraftCoupled')).toEqual([0])
    expect(uniforms.get('u_colorwayInclude0123')).toEqual([1, 0, 1, 0])
    expect(uniforms.get('u_colorwayInclude4')).toEqual([1])
    expect(uniforms.get('u_pointerUv')).toEqual([0.5, 0.5])
    expect(uniforms.get('u_rippleWidth')).toEqual([0.22])
    expect(uniforms.size).toBe(65)
  })

  it('skips the optional uniforms the shader leaves out', () => {
    mount({}, new Set(['u_shimmer', 'u_colorwayNoiseBias', 'u_pointerUv']))
    expect(calls.filter(([, location]) => location === null)).toEqual([])
    expect(lastFrameUniforms().size).toBe(62)
  })

  it('draws new colorway values when the bias loop wraps', () => {
    mount({
      animateColorwayBias: true,
      colorwayAnimLoop: true,
      colorwayAnimRandomizeOnLoop: true,
    })
    now += 44_000
    nextFrame?.(now)
    const uniforms = lastFrameUniforms()
    expect(uniforms.get('u_colorwaySeed')).toEqual([50])
    expect(uniforms.get('u_colorwayNoiseScale')?.[0]).toBeCloseTo(0.038)
    expect(uniforms.get('u_colorwayBleedAnisotropy')?.[0]).toBeCloseTo(5.35)
    expect(uniforms.get('u_colorwayNoiseBias')?.[0]).toBeCloseTo(1.525)
  })
})
