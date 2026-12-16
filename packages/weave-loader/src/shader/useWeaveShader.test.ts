import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useWeaveShader, type WeaveShaderOptions } from './useWeaveShader'

const effects = vi.hoisted((): (() => void)[] => []) // Run when `mount` commits.
vi.mock('react', () => ({
  useRef: (initial: unknown) => ({ current: initial }),
  useState: (initial: unknown) => [initial, () => undefined],
  useCallback: (callback: unknown) => callback,
  useEffect: (effect: () => void) => effects.push(effect),
}))

const calls: unknown[][] = []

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
    vi.spyOn(Date, 'now').mockReturnValue(1_000_000)
    const events = { addEventListener() {}, removeEventListener() {} }
    vi.stubGlobal('window', events)
    vi.stubGlobal('document', { visibilityState: 'visible', ...events })
    vi.stubGlobal('requestAnimationFrame', () => 1)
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

  it('sets every uniform of a frame from the options and the defaults', () => {
    mount({
      shimmer: true,
      shimmerSpeed: 3,
      colorwaySeed: 12,
      colorwayIncludeMask: 21,
      colorwayBleedDraftCoupled: false,
      useAllColorways: false,
    })
    const frame = [...lastFrameUniforms()].map(([name, values]) =>
      [String(name), ...values].join(' '),
    )
    // Every uniform the frame sets, with its values, in the order they are set.
    expect(frame).toEqual(
      `u_patternSampler 0, u_ensMarkVisible 0, u_time 0, u_shimmerTime 0,
      u_resolution 100 100, u_stageTranslateX 0, u_patternIndex 0, u_tileW 2,
      u_tileH 2, u_patternTexHeight 180, u_palette 0, u_bgShade 2,
      u_warpShade 1, u_weftShade 3, u_gridSize 32,
      u_warpStart 0.247 0.114 0.035 1, u_warpEnd 0.855 0.725 0.525 1,
      u_weftStart 0.247 0.114 0.035 1, u_weftEnd 0.855 0.725 0.525 1,
      u_warpDir 0, u_weftDir 0, u_warpStartPos 0, u_warpEndPos 1,
      u_weftStartPos 0, u_weftEndPos 1, u_gradSteps 0, u_revealStartTime 0,
      u_rectAspect 0.9, u_cornerRadius 0.18, u_shimmer 1, u_shimmerSpeed 3,
      u_shimmerWidth 2, u_shimmerIntensity 0.25, u_shimmerPosition 0,
      u_shimmerRotation 0.125, u_shimmerNoise 0.3, u_shimmerNoiseSeed 0,
      u_shimmerNoiseMin 0.5, u_shimmerNoiseMax 1.5, u_shimmerBlendMode 0,
      u_useAllColorways 0, u_colorwaySeed 12, u_colorwayNoiseScale 0.005,
      u_colorwayNoiseMode 2, u_colorwayNoiseOctaves 3,
      u_colorwayNoisePersistence 0.6, u_colorwayNoiseLacunarity 2.1,
      u_colorwayNoiseBias 0.67, u_colorwayNoiseX 0,
      u_colorwayBleedAnisotropy 0.6, u_colorwayBleedRotation 0.5,
      u_colorwayBleedCrossFiber 0, u_colorwayBleedDraftCoupled 0,
      u_colorwayInclude0123 1 0 1 0, u_colorwayInclude4 1, u_stitchRevealMode 0,
      u_stitchRevealProgress 1, u_hoverReactive 0, u_hoverRevealOnly 0,
      u_hoverMovementBoost 0, u_pointerUv 0.5 0.5, u_hoverStrength 0,
      u_hoverVelocity 0, u_ripplePhase 0, u_rippleWidth 0.22`.split(/,\s*/),
    )
  })

  it('skips the optional uniforms the shader leaves out', () => {
    mount({}, new Set(['u_shimmer', 'u_colorwayNoiseBias', 'u_pointerUv']))
    expect(calls.filter(([, location]) => location === null)).toEqual([])
    expect(lastFrameUniforms().size).toBe(62)
  })
})
