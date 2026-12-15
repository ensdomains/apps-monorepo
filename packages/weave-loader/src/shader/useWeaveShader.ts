import { useCallback, useEffect, useRef, useState } from 'react'
import {
  COLORWAY_BIAS_ANIM,
  type ColorwayAnimSlot,
  randomColorwayLoopValues,
  resolveAnimatedColorwayBias,
  resolveAnimatedColorwayNoiseX,
  tickColorwayLoopCycle,
} from '../colorwayAnim'
import { buildPatternTexture, PATTERNS, type WeavePattern } from './patterns'
import {
  getPaletteColor,
  type Rgba,
  WEAVE_DEFAULTS,
  type WeaveGradient,
} from './weaveConfig'

const DPR = 2

export interface WeaveShaderOptions {
  pattern?: number
  palette?: number
  bgShade?: number
  warpShade?: number
  weftShade?: number
  gridSize?: number
  warpGradient?: WeaveGradient
  weftGradient?: WeaveGradient
  warpGradientEnabled?: boolean
  weftGradientEnabled?: boolean
  gradSteps?: number
  rectAspect?: number
  cornerRadius?: number
  shimmer?: boolean
  shimmerSpeed?: number
  shimmerWidth?: number
  shimmerIntensity?: number
  shimmerPosition?: number
  shimmerRotation?: number
  shimmerNoise?: number
  shimmerNoiseSeed?: number
  shimmerNoiseMin?: number
  shimmerNoiseMax?: number
  shimmerBlendMode?: number
  useAllColorways?: boolean
  colorwaySeed?: number
  colorwayNoiseScale?: number
  colorwayNoiseMode?: number
  colorwayNoiseOctaves?: number
  colorwayNoisePersistence?: number
  colorwayNoiseLacunarity?: number
  colorwayNoiseBias?: number
  colorwayNoiseX?: number
  colorwayBleedAnisotropy?: number
  colorwayBleedRotation?: number
  colorwayBleedCrossFiber?: number
  colorwayBleedDraftCoupled?: boolean
  colorwayIncludeMask?: number
  /** Jacquard-style bias play loop (44s, 0.25–4 around colorwayNoiseBias). */
  animateColorwayBias?: boolean
  /** Jacquard-style noise X play loop (~50min, -500–500 around colorwayNoiseX). */
  animateColorwayNoiseX?: boolean
  /** Skip the diagonal weave-in on mount; fabric starts fully revealed. */
  skipWeaveInReveal?: boolean
  /** Restart colorway play loops each cycle (bias period = 44s). */
  colorwayAnimLoop?: boolean
  /** Pick new seed / scale / bleed / anim origins when a loop cycle wraps. */
  colorwayAnimRandomizeOnLoop?: boolean
  patterns?: WeavePattern[]
  onFpsChange?: (fps: number) => void
  /**
   * Drive a continuous requestAnimationFrame loop. Default `true`.
   * When `false`, the canvas renders a single frame on mount and again only
   * after a resize or option change — no per-frame rAF. Use for static weaves
   * (no shimmer / colorway animation) and for reduced-motion.
   */
  animated?: boolean
}

type UniformLocs = ReturnType<typeof getUniformLocs>

function getUniformLocs(gl: WebGLRenderingContext, program: WebGLProgram) {
  const u = (name: string) => gl.getUniformLocation(program, name)
  return {
    time: u('u_time'),
    resolution: u('u_resolution'),
    patternSampler: u('u_patternSampler'),
    ensMarkVisible: u('u_ensMarkVisible'),
    patternIndex: u('u_patternIndex'),
    tileW: u('u_tileW'),
    tileH: u('u_tileH'),
    patternTexHeight: u('u_patternTexHeight'),
    palette: u('u_palette'),
    bgShade: u('u_bgShade'),
    warpShade: u('u_warpShade'),
    weftShade: u('u_weftShade'),
    gridSize: u('u_gridSize'),
    warpStart: u('u_warpStart'),
    warpEnd: u('u_warpEnd'),
    weftStart: u('u_weftStart'),
    weftEnd: u('u_weftEnd'),
    warpDir: u('u_warpDir'),
    weftDir: u('u_weftDir'),
    warpStartPos: u('u_warpStartPos'),
    warpEndPos: u('u_warpEndPos'),
    weftStartPos: u('u_weftStartPos'),
    weftEndPos: u('u_weftEndPos'),
    gradSteps: u('u_gradSteps'),
    revealStartTime: u('u_revealStartTime'),
    rectAspect: u('u_rectAspect'),
    cornerRadius: u('u_cornerRadius'),
    shimmer: u('u_shimmer'),
    shimmerSpeed: u('u_shimmerSpeed'),
    shimmerTime: u('u_shimmerTime'),
    shimmerWidth: u('u_shimmerWidth'),
    shimmerIntensity: u('u_shimmerIntensity'),
    shimmerPosition: u('u_shimmerPosition'),
    shimmerRotation: u('u_shimmerRotation'),
    shimmerNoise: u('u_shimmerNoise'),
    shimmerNoiseSeed: u('u_shimmerNoiseSeed'),
    shimmerNoiseMin: u('u_shimmerNoiseMin'),
    shimmerNoiseMax: u('u_shimmerNoiseMax'),
    shimmerBlendMode: u('u_shimmerBlendMode'),
    useAllColorways: u('u_useAllColorways'),
    colorwaySeed: u('u_colorwaySeed'),
    colorwayNoiseScale: u('u_colorwayNoiseScale'),
    colorwayNoiseMode: u('u_colorwayNoiseMode'),
    colorwayNoiseOctaves: u('u_colorwayNoiseOctaves'),
    colorwayNoisePersistence: u('u_colorwayNoisePersistence'),
    colorwayNoiseLacunarity: u('u_colorwayNoiseLacunarity'),
    colorwayNoiseBias: u('u_colorwayNoiseBias'),
    colorwayNoiseX: u('u_colorwayNoiseX'),
    colorwayBleedAnisotropy: u('u_colorwayBleedAnisotropy'),
    colorwayBleedRotation: u('u_colorwayBleedRotation'),
    colorwayBleedCrossFiber: u('u_colorwayBleedCrossFiber'),
    colorwayBleedDraftCoupled: u('u_colorwayBleedDraftCoupled'),
    colorwayInclude0123: u('u_colorwayInclude0123'),
    colorwayInclude4: u('u_colorwayInclude4'),
    stitchRevealMode: u('u_stitchRevealMode'),
    stitchRevealProgress: u('u_stitchRevealProgress'),
    stitchRevealSeed: u('u_stitchRevealSeed'),
    stitchRevealScale: u('u_stitchRevealScale'),
    stitchRevealNoiseScale: u('u_stitchRevealNoiseScale'),
    stitchRevealSoftness: u('u_stitchRevealSoftness'),
    stitchRevealBleedAnisotropy: u('u_stitchRevealBleedAnisotropy'),
    stitchRevealBleedRotation: u('u_stitchRevealBleedRotation'),
    stitchRevealBleedCrossFiber: u('u_stitchRevealBleedCrossFiber'),
    stitchRevealBleedDraftCoupled: u('u_stitchRevealBleedDraftCoupled'),
    stageTranslateX: u('u_stageTranslateX'),
    hoverReactive: u('u_hoverReactive'),
    hoverRevealOnly: u('u_hoverRevealOnly'),
    hoverMovementBoost: u('u_hoverMovementBoost'),
    pointerUv: u('u_pointerUv'),
    hoverStrength: u('u_hoverStrength'),
    hoverVelocity: u('u_hoverVelocity'),
    ripplePhase: u('u_ripplePhase'),
    rippleWidth: u('u_rippleWidth'),
  }
}

const QUAD_POSITIONS = new Float32Array([
  -1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1,
])

function compileShader(
  gl: WebGLRenderingContext,
  source: string,
  type: number,
): WebGLShader {
  const shader = gl.createShader(type)
  if (!shader) throw new Error('Failed to create shader')
  gl.shaderSource(shader, source)
  gl.compileShader(shader)
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader)
    gl.deleteShader(shader)
    throw new Error(`Shader compile error:\n${log}`)
  }
  return shader
}

function createProgram(
  gl: WebGLRenderingContext,
  vertexSource: string,
  fragmentSource: string,
): WebGLProgram {
  const vs = compileShader(gl, vertexSource, gl.VERTEX_SHADER)
  const fs = compileShader(gl, fragmentSource, gl.FRAGMENT_SHADER)
  const program = gl.createProgram()
  if (!program) throw new Error('Failed to create program')
  gl.attachShader(program, vs)
  gl.attachShader(program, fs)
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program)
    gl.deleteProgram(program)
    throw new Error(`Program link error:\n${log}`)
  }
  return program
}

type WeaveSettings = typeof WEAVE_DEFAULTS & WeaveShaderOptions

interface ColorwayRuntime {
  seed: number
  noiseScale: number
  bleedAnisotropy: number
}

const toUniformFlag = (value: boolean | undefined) => (value ? 1 : 0)

const maskBit = (mask: number, bit: number) => (mask & bit ? 1 : 0)

const rangeStart = (range: WeaveGradient['range']) =>
  Math.min(range[0], range[1]) / 100

const rangeEnd = (range: WeaveGradient['range']) =>
  Math.max(range[0], range[1]) / 100

/** The shaders leave some uniforms out; a missing one is skipped. */
function setOptionalFloat(
  gl: WebGLRenderingContext,
  location: WebGLUniformLocation | null,
  value: number,
) {
  if (location) gl.uniform1f(location, value)
}

function setColor(
  gl: WebGLRenderingContext,
  location: WebGLUniformLocation | null,
  color: Rgba,
) {
  gl.uniform4f(location, color[0], color[1], color[2], color[3])
}

/** The weave-in restarts when the pattern changes after the first frame. */
function nextRevealStartTime(
  previousPatternIndex: number,
  patternIndex: number,
  settings: WeaveSettings,
  time: number,
  revealStartTime: number,
): number {
  const patternChanged =
    previousPatternIndex !== -1 && patternIndex !== previousPatternIndex
  return patternChanged && !settings.skipWeaveInReveal ? time : revealStartTime
}

/** A skipped or static weave-in reads as finished long ago. */
function revealStartUniform(
  settings: WeaveSettings,
  time: number,
  revealStartTime: number,
): number {
  const revealed = settings.skipWeaveInReveal || settings.animated === false
  return revealed ? time - 10_000 : revealStartTime
}

/** A thread whose gradient is not enabled is one flat shade. */
function resolveThreadGradient(
  gradient: WeaveGradient | undefined,
  shade: number,
  enabled: boolean | undefined,
): WeaveGradient {
  const base: WeaveGradient = gradient || {
    startShade: shade,
    endShade: shade,
    direction: 0,
    range: [0, 100],
  }
  return enabled ? base : { ...base, startShade: shade, endShade: shade }
}

function applyPatternUniforms(
  gl: WebGLRenderingContext,
  uniforms: UniformLocs,
  patterns: readonly WeavePattern[],
  patternIndex: number,
  patternTexHeight: number,
) {
  const clampedIndex = Math.min(Math.max(0, patternIndex), patterns.length - 1)
  const pattern = patterns[clampedIndex] ?? patterns[0]
  gl.uniform1f(uniforms.patternIndex, patternIndex)
  gl.uniform1f(uniforms.tileW, pattern?.tileW ?? 8)
  gl.uniform1f(uniforms.tileH, pattern?.tileH ?? 8)
  gl.uniform1f(uniforms.patternTexHeight, patternTexHeight)
}

function applyThreadGradientUniforms(
  gl: WebGLRenderingContext,
  uniforms: UniformLocs,
  settings: WeaveSettings,
) {
  const { palette } = settings
  const warp = resolveThreadGradient(
    settings.warpGradient,
    settings.warpShade,
    settings.warpGradientEnabled,
  )
  const weft = resolveThreadGradient(
    settings.weftGradient,
    settings.weftShade,
    settings.weftGradientEnabled,
  )
  setColor(gl, uniforms.warpStart, getPaletteColor(palette, warp.startShade))
  setColor(gl, uniforms.warpEnd, getPaletteColor(palette, warp.endShade))
  setColor(gl, uniforms.weftStart, getPaletteColor(palette, weft.startShade))
  setColor(gl, uniforms.weftEnd, getPaletteColor(palette, weft.endShade))
  gl.uniform1f(uniforms.warpDir, warp.direction || 0)
  gl.uniform1f(uniforms.weftDir, weft.direction || 0)
  gl.uniform1f(uniforms.warpStartPos, rangeStart(warp.range))
  gl.uniform1f(uniforms.warpEndPos, rangeEnd(warp.range))
  gl.uniform1f(uniforms.weftStartPos, rangeStart(weft.range))
  gl.uniform1f(uniforms.weftEndPos, rangeEnd(weft.range))
}

function applyShimmerUniforms(
  gl: WebGLRenderingContext,
  uniforms: UniformLocs,
  settings: WeaveSettings,
) {
  setOptionalFloat(gl, uniforms.shimmer, toUniformFlag(settings.shimmer))
  setOptionalFloat(gl, uniforms.shimmerSpeed, settings.shimmerSpeed)
  setOptionalFloat(gl, uniforms.shimmerWidth, settings.shimmerWidth)
  setOptionalFloat(gl, uniforms.shimmerIntensity, settings.shimmerIntensity)
  setOptionalFloat(gl, uniforms.shimmerPosition, settings.shimmerPosition)
  setOptionalFloat(gl, uniforms.shimmerRotation, settings.shimmerRotation)
  setOptionalFloat(gl, uniforms.shimmerNoise, settings.shimmerNoise)
  setOptionalFloat(gl, uniforms.shimmerNoiseSeed, settings.shimmerNoiseSeed)
  setOptionalFloat(gl, uniforms.shimmerNoiseMin, settings.shimmerNoiseMin)
  setOptionalFloat(gl, uniforms.shimmerNoiseMax, settings.shimmerNoiseMax)
  setOptionalFloat(gl, uniforms.shimmerBlendMode, settings.shimmerBlendMode)
}

/** Reads the clock for the bias and noise X play loops. */
function applyColorwayUniforms(
  gl: WebGLRenderingContext,
  uniforms: UniformLocs,
  settings: WeaveSettings,
  runtime: ColorwayRuntime,
  biasAnimation: ColorwayAnimSlot,
  noiseXAnimation: ColorwayAnimSlot,
) {
  const randomized = settings.colorwayAnimRandomizeOnLoop
  const seed = randomized ? runtime.seed : settings.colorwaySeed
  const noiseScale = randomized
    ? runtime.noiseScale
    : settings.colorwayNoiseScale
  setOptionalFloat(gl, uniforms.colorwaySeed, seed)
  setOptionalFloat(gl, uniforms.colorwayNoiseScale, noiseScale)
  setOptionalFloat(gl, uniforms.colorwayNoiseMode, settings.colorwayNoiseMode)
  setOptionalFloat(
    gl,
    uniforms.colorwayNoiseOctaves,
    settings.colorwayNoiseOctaves,
  )
  setOptionalFloat(
    gl,
    uniforms.colorwayNoisePersistence,
    settings.colorwayNoisePersistence,
  )
  setOptionalFloat(
    gl,
    uniforms.colorwayNoiseLacunarity,
    settings.colorwayNoiseLacunarity,
  )
  if (uniforms.colorwayNoiseBias) {
    const bias = resolveAnimatedColorwayBias(
      biasAnimation.enabled && settings.useAllColorways,
      Date.now() - biasAnimation.startMs,
      biasAnimation.origin,
    )
    gl.uniform1f(uniforms.colorwayNoiseBias, bias)
  }
  if (uniforms.colorwayNoiseX) {
    const noiseX = resolveAnimatedColorwayNoiseX(
      noiseXAnimation.enabled && settings.useAllColorways,
      Date.now() - noiseXAnimation.startMs,
      noiseXAnimation.origin,
    )
    gl.uniform1f(uniforms.colorwayNoiseX, noiseX)
  }
  const bleedAnisotropy = randomized
    ? runtime.bleedAnisotropy
    : settings.colorwayBleedAnisotropy
  setOptionalFloat(gl, uniforms.colorwayBleedAnisotropy, bleedAnisotropy)
  setOptionalFloat(
    gl,
    uniforms.colorwayBleedRotation,
    settings.colorwayBleedRotation,
  )
  setOptionalFloat(
    gl,
    uniforms.colorwayBleedCrossFiber,
    settings.colorwayBleedCrossFiber,
  )
  const draftCoupled = toUniformFlag(settings.colorwayBleedDraftCoupled)
  setOptionalFloat(gl, uniforms.colorwayBleedDraftCoupled, draftCoupled)
  applyColorwayIncludeMask(gl, uniforms, settings.colorwayIncludeMask)
}

function applyColorwayIncludeMask(
  gl: WebGLRenderingContext,
  uniforms: UniformLocs,
  includeMask: number,
) {
  const mask = Math.max(0, Math.min(31, Math.floor(includeMask)))
  if (uniforms.colorwayInclude0123) {
    gl.uniform4f(
      uniforms.colorwayInclude0123,
      maskBit(mask, 1),
      maskBit(mask, 2),
      maskBit(mask, 4),
      maskBit(mask, 8),
    )
  }
  setOptionalFloat(gl, uniforms.colorwayInclude4, maskBit(mask, 16))
}

/** Stitch reveal and hover ripple are not driven here; they stay at rest. */
function applyRestingEffectUniforms(
  gl: WebGLRenderingContext,
  uniforms: UniformLocs,
) {
  setOptionalFloat(gl, uniforms.stitchRevealMode, 0)
  setOptionalFloat(gl, uniforms.stitchRevealProgress, 1)
  setOptionalFloat(gl, uniforms.hoverReactive, 0)
  setOptionalFloat(gl, uniforms.hoverRevealOnly, 0)
  setOptionalFloat(gl, uniforms.hoverMovementBoost, 0)
  if (uniforms.pointerUv) gl.uniform2f(uniforms.pointerUv, 0.5, 0.5)
  setOptionalFloat(gl, uniforms.hoverStrength, 0)
  setOptionalFloat(gl, uniforms.hoverVelocity, 0)
  setOptionalFloat(gl, uniforms.ripplePhase, 0)
  setOptionalFloat(gl, uniforms.rippleWidth, 0.22)
}

export interface WeaveShaderResult {
  canvasRef: React.RefObject<HTMLCanvasElement | null>
  containerRef: React.RefObject<HTMLDivElement | null>
  error: string
  fps: number
}

export function useWeaveShader(
  vertexSource: string,
  fragmentSource: string,
  options: WeaveShaderOptions = {},
): WeaveShaderResult {
  const o = { ...WEAVE_DEFAULTS, ...options } as WeaveSettings

  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const containerRef = useRef<HTMLDivElement | null>(null)
  const [error, setError] = useState('')
  const [fps, setFps] = useState(0)

  const optsRef = useRef(o)
  optsRef.current = o

  const colorwayBiasAnimRef = useRef({
    enabled: false,
    origin: WEAVE_DEFAULTS.colorwayNoiseBias,
    startMs: Date.now(),
  })
  const colorwayNoiseXAnimRef = useRef({
    enabled: false,
    origin: WEAVE_DEFAULTS.colorwayNoiseX,
    startMs: Date.now(),
  })
  const colorwayLoopStartRef = useRef(Date.now())
  const colorwayRuntimeRef = useRef({
    seed: options.colorwaySeed ?? WEAVE_DEFAULTS.colorwaySeed,
    noiseScale: options.colorwayNoiseScale ?? WEAVE_DEFAULTS.colorwayNoiseScale,
    bleedAnisotropy:
      options.colorwayBleedAnisotropy ?? WEAVE_DEFAULTS.colorwayBleedAnisotropy,
  })

  const allColorwaysEnabled = options.useAllColorways !== false
  const biasAnimEnabled =
    allColorwaysEnabled && options.animateColorwayBias === true
  if (biasAnimEnabled && !colorwayBiasAnimRef.current.enabled) {
    colorwayBiasAnimRef.current = {
      enabled: true,
      origin: options.colorwayNoiseBias ?? WEAVE_DEFAULTS.colorwayNoiseBias,
      startMs: Date.now(),
    }
  } else if (!biasAnimEnabled) {
    colorwayBiasAnimRef.current.enabled = false
  }

  const noiseXAnimEnabled =
    allColorwaysEnabled && options.animateColorwayNoiseX === true
  if (noiseXAnimEnabled && !colorwayNoiseXAnimRef.current.enabled) {
    colorwayNoiseXAnimRef.current = {
      enabled: true,
      origin: options.colorwayNoiseX ?? WEAVE_DEFAULTS.colorwayNoiseX,
      startMs: Date.now(),
    }
  } else if (!noiseXAnimEnabled) {
    colorwayNoiseXAnimRef.current.enabled = false
  }

  const onFpsChangeRef = useRef(options.onFpsChange)
  onFpsChangeRef.current = options.onFpsChange
  const patterns = options.patterns ?? PATTERNS

  // Render-loop control. `ensureLoopRef` either keeps/starts the rAF loop (when
  // animation is wanted and the canvas is visible + on-screen) or draws a single
  // frame to reflect the latest options when static.
  const ensureLoopRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    onFpsChangeRef.current?.(fps)
  }, [fps])

  const run = useCallback(() => {
    const canvas = canvasRef.current
    const container = containerRef.current
    if (!canvas || !container) return undefined

    const contextAttrs: WebGLContextAttributes = {
      alpha: true,
      antialias: false,
      powerPreference: 'low-power',
    }
    const gl =
      (canvas.getContext(
        'webgl',
        contextAttrs,
      ) as WebGLRenderingContext | null) ||
      (canvas.getContext(
        'experimental-webgl',
        contextAttrs,
      ) as WebGLRenderingContext | null)
    if (!gl) {
      setError('WebGL is not supported')
      return undefined
    }
    setError('')

    let program: WebGLProgram | null = null
    let positionBuffer: WebGLBuffer | null = null
    let patternTexture: WebGLTexture | null = null
    let animationId: number | null = null
    let resizeObserver: ResizeObserver | null = null
    let intersectionObserver: IntersectionObserver | null = null
    let pageVisible =
      typeof document === 'undefined' || document.visibilityState !== 'hidden'
    let inView = true
    const startTime = Date.now()
    let lastFrameTime = Date.now()
    let frameCount = 0
    let uniformLocs: UniformLocs | null = null
    let patternTexHeight = 0
    let lastPatternIndex = -1
    let revealStartTime = 0
    const list = Array.isArray(patterns) ? patterns : PATTERNS

    const resize = () => {
      const rect = container.getBoundingClientRect()
      const w = Math.round(rect.width * DPR)
      const h = Math.round(rect.height * DPR)
      canvas.style.width = `${rect.width}px`
      canvas.style.height = `${rect.height}px`
      if (canvas.width === w && canvas.height === h) return
      canvas.width = w
      canvas.height = h
      gl.viewport(0, 0, w, h)
      render(false)
    }

    const setupGeometry = () => {
      positionBuffer = gl.createBuffer()
      gl.bindBuffer(gl.ARRAY_BUFFER, positionBuffer)
      gl.bufferData(gl.ARRAY_BUFFER, QUAD_POSITIONS, gl.STATIC_DRAW)
    }

    const render = (countFrame = false) => {
      if (!program || !uniformLocs) return
      const s = optsRef.current
      // biome-ignore lint/correctness/useHookAtTopLevel: gl.useProgram is a WebGL API, not a React hook.
      gl.useProgram(program)
      const time = (Date.now() - startTime) / 1000

      const pi = Math.floor(s.pattern)
      revealStartTime = nextRevealStartTime(
        lastPatternIndex,
        pi,
        s,
        time,
        revealStartTime,
      )
      lastPatternIndex = pi

      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D, patternTexture)
      gl.uniform1i(uniformLocs.patternSampler, 0)
      setOptionalFloat(gl, uniformLocs.ensMarkVisible, 0)

      gl.uniform1f(uniformLocs.time, time)
      setOptionalFloat(gl, uniformLocs.shimmerTime, time)
      gl.uniform2f(uniformLocs.resolution, canvas.width, canvas.height)
      setOptionalFloat(gl, uniformLocs.stageTranslateX, 0)
      applyPatternUniforms(gl, uniformLocs, list, pi, patternTexHeight)
      gl.uniform1f(uniformLocs.palette, s.palette)
      gl.uniform1f(uniformLocs.bgShade, s.bgShade)
      gl.uniform1f(uniformLocs.warpShade, s.warpShade)
      gl.uniform1f(uniformLocs.weftShade, s.weftShade)
      gl.uniform1f(uniformLocs.gridSize, s.gridSize)
      applyThreadGradientUniforms(gl, uniformLocs, s)
      gl.uniform1f(uniformLocs.gradSteps, s.gradSteps)
      gl.uniform1f(
        uniformLocs.revealStartTime,
        revealStartUniform(s, time, revealStartTime),
      )
      gl.uniform1f(uniformLocs.rectAspect, s.rectAspect)
      gl.uniform1f(uniformLocs.cornerRadius, s.cornerRadius)

      applyShimmerUniforms(gl, uniformLocs, s)
      const allColorways = toUniformFlag(s.useAllColorways)
      setOptionalFloat(gl, uniformLocs.useAllColorways, allColorways)

      advanceColorwayLoop(s)
      applyColorwayUniforms(
        gl,
        uniformLocs,
        s,
        colorwayRuntimeRef.current,
        colorwayBiasAnimRef.current,
        colorwayNoiseXAnimRef.current,
      )

      applyRestingEffectUniforms(gl, uniformLocs)

      gl.clearColor(0, 0, 0, 0)
      gl.clear(gl.COLOR_BUFFER_BIT)
      gl.drawArrays(gl.TRIANGLES, 0, 6)

      if (!countFrame) return
      frameCount++
      const now = Date.now()
      const elapsed = now - lastFrameTime
      if (elapsed >= 1000) {
        setFps(Math.round((frameCount * 1000) / elapsed))
        frameCount = 0
        lastFrameTime = now
      }
    }

    // The shared loop clock (bias period) restarts both colorway play loops.
    const advanceColorwayLoop = (settings: WeaveSettings) => {
      const biasAnimation = colorwayBiasAnimRef.current
      const noiseXAnimation = colorwayNoiseXAnimRef.current
      const anyColorwayAnimation =
        settings.useAllColorways &&
        (biasAnimation.enabled || noiseXAnimation.enabled)
      if (!settings.colorwayAnimLoop || !anyColorwayAnimation) return
      const cycle = tickColorwayLoopCycle(
        colorwayLoopStartRef.current,
        COLORWAY_BIAS_ANIM.periodMs,
      )
      colorwayLoopStartRef.current = cycle.startMs
      if (!cycle.didWrap) return
      biasAnimation.startMs = cycle.startMs
      noiseXAnimation.startMs = cycle.startMs
      if (settings.colorwayAnimRandomizeOnLoop) randomizeColorwayLoop()
    }

    const randomizeColorwayLoop = () => {
      const next = randomColorwayLoopValues()
      const colorwayRuntime = colorwayRuntimeRef.current
      colorwayRuntime.seed = next.seed
      colorwayRuntime.noiseScale = next.noiseScale
      colorwayRuntime.bleedAnisotropy = next.bleedAnisotropy
      if (colorwayBiasAnimRef.current.enabled) {
        colorwayBiasAnimRef.current.origin = next.biasOrigin
      }
      if (colorwayNoiseXAnimRef.current.enabled) {
        colorwayNoiseXAnimRef.current.origin = next.noiseXOrigin
      }
    }

    // Animation is wanted only when the consumer opted in AND the canvas is
    // both page-visible and on-screen. Otherwise we stay static (render once).
    const wantsAnimation = () =>
      optsRef.current.animated !== false && pageVisible && inView

    const loop = () => {
      render(true)
      if (wantsAnimation()) {
        animationId = requestAnimationFrame(loop)
      } else {
        animationId = null
      }
    }

    // Keep the loop running when animation is wanted; otherwise draw a single
    // frame so the canvas reflects the latest resize / option changes.
    const ensureLoop = () => {
      if (wantsAnimation()) {
        if (animationId == null) animationId = requestAnimationFrame(loop)
      } else {
        if (animationId != null) {
          cancelAnimationFrame(animationId)
          animationId = null
        }
        render(false)
      }
    }
    ensureLoopRef.current = ensureLoop

    const onVisibilityChange = () => {
      pageVisible = document.visibilityState !== 'hidden'
      ensureLoop()
    }

    try {
      program = createProgram(gl, vertexSource, fragmentSource)
      uniformLocs = getUniformLocs(gl, program)

      const {
        data: texData,
        width: texW,
        height: texH,
      } = buildPatternTexture(list)
      patternTexHeight = texH
      patternTexture = gl.createTexture()
      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D, patternTexture)
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        texW,
        texH,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        texData,
      )
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)

      setupGeometry()
      const posLoc = gl.getAttribLocation(program, 'a_position')
      gl.enableVertexAttribArray(posLoc)
      gl.bindBuffer(gl.ARRAY_BUFFER, positionBuffer)
      gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0)

      resize()
      window.addEventListener('resize', resize)
      resizeObserver = new ResizeObserver(() => resize())
      resizeObserver.observe(container)

      // Pause the loop when the tab is hidden or the canvas scrolls off-screen.
      intersectionObserver = new IntersectionObserver(
        (entries) => {
          inView = entries.some((e) => e.isIntersecting)
          ensureLoop()
        },
        { threshold: 0 },
      )
      intersectionObserver.observe(container)
      document.addEventListener('visibilitychange', onVisibilityChange)

      ensureLoop()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }

    const safeDisconnect = (observer: { disconnect: () => void } | null) => {
      try {
        observer?.disconnect()
      } catch {
        /* noop */
      }
    }

    return () => {
      ensureLoopRef.current = null
      safeDisconnect(resizeObserver)
      safeDisconnect(intersectionObserver)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('resize', resize)
      if (animationId) cancelAnimationFrame(animationId)
      if (patternTexture) gl.deleteTexture(patternTexture)
      if (positionBuffer) gl.deleteBuffer(positionBuffer)
      if (program) gl.deleteProgram(program)
    }
  }, [vertexSource, fragmentSource, patterns])

  useEffect(() => {
    const cleanup = run()
    return () => cleanup?.()
  }, [run])

  // When the canvas is static (no rAF loop), option changes won't be picked up
  // by a running frame, so re-evaluate the loop after every render. This either
  // keeps the existing loop, (re)starts it if `animated` flipped on, or draws a
  // single fresh frame to reflect the new options.
  useEffect(() => {
    ensureLoopRef.current?.()
  })

  return { canvasRef, containerRef, error, fps }
}
