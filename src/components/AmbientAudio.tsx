import { useFrame } from '@react-three/fiber'
import { useWorldAudio } from '@xrift/world-components'
import { useEffect, useRef } from 'react'
import { clamp, createRng } from '../world/noise.ts'
import { SWASH_PERIOD, swashPulse, swashSets } from '../world/swash.ts'

/**
 * Procedural ambient soundscape for the island.
 *
 * Everything is synthesized from seeded noise buffers inside the shared world
 * AudioContext obtained from useWorldAudio() (no separate context, no fetched
 * media). The surf and foam envelopes follow the same swash timing as the
 * ocean and sand shaders, so the audible wash stays in step with the visual
 * waves.
 */

type NoiseKind = 'white' | 'pink' | 'brown'

interface AmbientGraph {
  ctx: AudioContext
  master: GainNode
  surfBus: GainNode
  windBus: GainNode
  gullBus: GainNode
  rumbleFilter: BiquadFilterNode
  rumbleGain: GainNode
  surfGain: GainNode
  foamGain: GainNode
  windFilter: BiquadFilterNode
  windGain: GainNode
  leafGain: GainNode
  sources: AudioBufferSourceNode[]
  nodes: AudioNode[]
  oscillators: Set<OscillatorNode>
  voiceNodes: Set<AudioNode>
  gullTimer: number
}

const MASTER_LEVEL = 0.68

// World-space anchors used for distance attenuation: the open surf in front of
// the spawn point and the palm grove on the dunes.
const SURF_CENTER_Z = 20
const GROVE_CENTER_Z = 10

function fillNoiseChannel(
  data: Float32Array,
  length: number,
  fade: number,
  seed: number,
  kind: NoiseKind,
): void {
  const rawLength = length + fade
  const raw = new Float32Array(rawLength)
  const rng = createRng(seed)
  let brown = 0
  let b0 = 0
  let b1 = 0
  let b2 = 0
  let peak = 1e-6

  for (let i = 0; i < rawLength; i++) {
    const white = rng() * 2 - 1
    let v = white
    if (kind === 'pink') {
      b0 = 0.99765 * b0 + white * 0.099046
      b1 = 0.963 * b1 + white * 0.2965164
      b2 = 0.57 * b2 + white * 1.0526913
      v = (b0 + b1 + b2 + white * 0.1848) * 0.25
    } else if (kind === 'brown') {
      brown = (brown + 0.02 * white) / 1.02
      v = brown * 4.2
    }
    raw[i] = v
    const av = v < 0 ? -v : v
    if (av > peak) peak = av
  }

  // Crossfade the extra tail into the head so the loop point is seamless even
  // for the low rumble, where a raw jump would click once per cycle.
  const norm = 0.82 / peak
  for (let i = 0; i < fade; i++) {
    const a = i / fade
    data[i] = (raw[i] * a + raw[length + i] * (1 - a)) * norm
  }
  for (let i = fade; i < length; i++) {
    data[i] = raw[i] * norm
  }
}

function createLoopBuffer(
  ctx: AudioContext,
  duration: number,
  channels: number,
  seed: number,
  kind: NoiseKind,
): AudioBuffer {
  const sr = ctx.sampleRate
  const length = Math.floor(duration * sr)
  const fade = Math.min(Math.floor(sr * 0.35), Math.floor(length / 4))
  const buffer = ctx.createBuffer(channels, length, sr)
  for (let channel = 0; channel < channels; channel++) {
    fillNoiseChannel(buffer.getChannelData(channel), length, fade, seed + channel * 7919, kind)
  }
  return buffer
}

function startLoop(
  ctx: AudioContext,
  graph: AmbientGraph,
  buffer: AudioBuffer,
  offset: number,
  filters: BiquadFilterNode[],
  layerGain: GainNode,
  bus: AudioNode,
): void {
  const source = ctx.createBufferSource()
  source.buffer = buffer
  source.loop = true
  let previous: AudioNode = source
  for (const filter of filters) {
    previous.connect(filter)
    previous = filter
  }
  previous.connect(layerGain)
  layerGain.connect(bus)
  source.start(ctx.currentTime + 0.04, offset)
  graph.sources.push(source)
  graph.nodes.push(source)
}

function makeFilter(ctx: AudioContext, type: BiquadFilterType, frequency: number, q: number): BiquadFilterNode {
  const filter = ctx.createBiquadFilter()
  filter.type = type
  filter.frequency.value = frequency
  filter.Q.value = q
  return filter
}

function createAmbientGraph(ctx: AudioContext, destination: AudioNode): AmbientGraph {
  const now = ctx.currentTime

  const master = ctx.createGain()
  master.gain.setValueAtTime(0.0001, now)
  master.gain.linearRampToValueAtTime(MASTER_LEVEL, now + 2.2)
  master.connect(destination)

  const surfBus = ctx.createGain()
  surfBus.gain.value = 0.9
  surfBus.connect(master)
  const windBus = ctx.createGain()
  windBus.gain.value = 0.85
  windBus.connect(master)
  const gullBus = ctx.createGain()
  gullBus.gain.value = 0.8
  gullBus.connect(master)

  // Distant swell: brown noise through a slowly moving low-pass.
  const rumbleFilter = makeFilter(ctx, 'lowpass', 260, 0.8)
  const rumbleGain = ctx.createGain()
  rumbleGain.gain.value = 0.46

  // Surf wash: pink noise band-limited to roughly 0.6–2.2 kHz.
  const surfBand = makeFilter(ctx, 'bandpass', 1300, 0.85)
  const surfLow = makeFilter(ctx, 'lowpass', 2500, 0.5)
  const surfGain = ctx.createGain()
  surfGain.gain.value = 0.12

  // Foam hiss: white noise above ~4 kHz, peaking just after the swash crest.
  const foamHigh = makeFilter(ctx, 'highpass', 4400, 0.6)
  const foamLow = makeFilter(ctx, 'lowpass', 9800, 0.5)
  const foamGain = ctx.createGain()
  foamGain.gain.value = 0.02

  // Wind: pink noise through a drifting band-pass (500–1500 Hz).
  const windFilter = makeFilter(ctx, 'bandpass', 900, 0.7)
  const windGain = ctx.createGain()
  windGain.gain.value = 0.2

  // Leaf rustle: narrow 3–6 kHz noise riding on the gust envelope.
  const leafHigh = makeFilter(ctx, 'highpass', 3200, 0.55)
  const leafLow = makeFilter(ctx, 'lowpass', 6400, 0.55)
  const leafGain = ctx.createGain()
  leafGain.gain.value = 0.025

  const nodes: AudioNode[] = [
    master,
    surfBus,
    windBus,
    gullBus,
    rumbleFilter,
    rumbleGain,
    surfBand,
    surfLow,
    surfGain,
    foamHigh,
    foamLow,
    foamGain,
    windFilter,
    windGain,
    leafHigh,
    leafLow,
    leafGain,
  ]

  const graph: AmbientGraph = {
    ctx,
    master,
    surfBus,
    windBus,
    gullBus,
    rumbleFilter,
    rumbleGain,
    surfGain,
    foamGain,
    windFilter,
    windGain,
    leafGain,
    sources: [],
    nodes,
    oscillators: new Set(),
    voiceNodes: new Set(),
    gullTimer: 0,
  }

  const rumbleBuffer = createLoopBuffer(ctx, 4.0, 1, 0x1001, 'brown')
  const surfBuffer = createLoopBuffer(ctx, 3.6, 2, 0x1002, 'pink')
  const foamBuffer = createLoopBuffer(ctx, 3.0, 2, 0x1003, 'white')
  const windBuffer = createLoopBuffer(ctx, 3.8, 2, 0x1004, 'pink')
  const leafBuffer = createLoopBuffer(ctx, 2.6, 1, 0x1005, 'white')

  startLoop(ctx, graph, rumbleBuffer, 0.0, [rumbleFilter], rumbleGain, surfBus)
  startLoop(ctx, graph, surfBuffer, 1.2, [surfBand, surfLow], surfGain, surfBus)
  startLoop(ctx, graph, foamBuffer, 0.45, [foamHigh, foamLow], foamGain, surfBus)
  startLoop(ctx, graph, windBuffer, 2.3, [windFilter], windGain, windBus)
  startLoop(ctx, graph, leafBuffer, 0.6, [leafHigh, leafLow], leafGain, windBus)

  // Sparse, quiet gull calls. They are only scheduled while the shared context
  // is actually running, so a context waiting for a user gesture does not queue
  // up a flock of voices.
  const gullRng = createRng(0x51a7)
  let nextCall = ctx.currentTime + 14 + gullRng() * 16
  graph.gullTimer = setInterval(() => {
    if (ctx.state !== 'running') return
    const now = ctx.currentTime
    if (now < nextCall) return
    scheduleGullCall(graph, gullRng, now + 0.06)
    nextCall = now + 20 + gullRng() * 25
  }, 1000)

  return graph
}

function scheduleGullCall(graph: AmbientGraph, rng: () => number, start: number): void {
  const ctx = graph.ctx
  const notes = 2 + (rng() < 0.4 ? 1 : 0)
  const base = 1280 + rng() * 380
  const spacing = 0.3 + rng() * 0.12
  const spread = 0.06 + rng() * 0.08
  let t = start

  for (let i = 0; i < notes; i++) {
    const dur = 0.28 + rng() * 0.16
    const f0 = base * (1 + (rng() - 0.5) * 0.1 - i * spread * 0.25)
    const fPeak = f0 * (1.08 + rng() * 0.06)
    const fEnd = f0 * (0.74 + rng() * 0.08)
    const peakGain = 0.045 + rng() * 0.025

    const osc = ctx.createOscillator()
    osc.type = 'triangle'
    const filter = makeFilter(ctx, 'bandpass', fPeak * 0.95, 1.1)
    const gain = ctx.createGain()

    osc.frequency.setValueAtTime(f0 * 0.94, t)
    osc.frequency.linearRampToValueAtTime(fPeak, t + dur * 0.22)
    osc.frequency.exponentialRampToValueAtTime(fEnd, t + dur)

    gain.gain.setValueAtTime(0.0001, t)
    gain.gain.linearRampToValueAtTime(peakGain, t + dur * 0.16)
    gain.gain.exponentialRampToValueAtTime(0.0001, t + dur)

    osc.connect(filter)
    filter.connect(gain)
    gain.connect(graph.gullBus)
    osc.start(t)
    osc.stop(t + dur + 0.03)

    graph.oscillators.add(osc)
    graph.voiceNodes.add(osc)
    graph.voiceNodes.add(filter)
    graph.voiceNodes.add(gain)

    osc.onended = () => {
      graph.oscillators.delete(osc)
      graph.voiceNodes.delete(osc)
      graph.voiceNodes.delete(filter)
      graph.voiceNodes.delete(gain)
      try {
        osc.disconnect()
      } catch {
        // already disconnected
      }
      try {
        filter.disconnect()
      } catch {
        // already disconnected
      }
      try {
        gain.disconnect()
      } catch {
        // already disconnected
      }
    }

    t += spacing * (1 - i * 0.08)
  }
}

function disposeAmbientGraph(graph: AmbientGraph): void {
  clearInterval(graph.gullTimer)

  const now = graph.ctx.currentTime
  try {
    graph.master.gain.cancelScheduledValues(now)
    graph.master.gain.setValueAtTime(0, now)
  } catch {
    // The shared context may already be closed by the platform.
  }

  for (const osc of graph.oscillators) {
    try {
      osc.stop()
    } catch {
      // already stopped
    }
  }
  graph.oscillators.clear()

  for (const source of graph.sources) {
    try {
      source.stop()
    } catch {
      // already stopped
    }
  }
  graph.sources.length = 0

  for (const node of graph.nodes) {
    try {
      node.disconnect()
    } catch {
      // already disconnected
    }
  }
  graph.nodes.length = 0

  for (const node of graph.voiceNodes) {
    try {
      node.disconnect()
    } catch {
      // already disconnected
    }
  }
  graph.voiceNodes.clear()
}

/** Smooth falloff: 1 at the anchor, approaching `floor` far away. */
function proximity(distance: number, reference: number, floor: number): number {
  const d = distance / reference
  return floor + (1 - floor) / (1 + d * d)
}

export const AmbientAudio: React.FC = () => {
  const { getContext, getDestination } = useWorldAudio()
  const graphRef = useRef<AmbientGraph | null>(null)
  const lastUpdateRef = useRef(-1)

  useEffect(() => {
    let graph: AmbientGraph
    try {
      graph = createAmbientGraph(getContext(), getDestination())
    } catch {
      return
    }
    graphRef.current = graph
    lastUpdateRef.current = -1

    // Browsers start the shared AudioContext suspended when it is created
    // before any user gesture (including in DevEnvironment). Resume it from
    // the first real pointer/touch gesture; the gesture event itself provides
    // the activation that resume() requires. Keeping the listeners attached
    // also recovers if the OS suspends audio later.
    const context = graph.ctx
    const resumeOnGesture = (): void => {
      if (context.state !== 'running') {
        void context.resume().catch(() => {
          // A gesture that is not accepted can retry on the next event.
        })
      }
    }
    const gestureEvents = ['pointerdown', 'mousedown', 'touchstart', 'click'] as const
    const listenerOptions: AddEventListenerOptions = { capture: true, passive: true }
    for (const type of gestureEvents) {
      document.addEventListener(type, resumeOnGesture, listenerOptions)
    }

    return () => {
      for (const type of gestureEvents) {
        document.removeEventListener(type, resumeOnGesture, { capture: true })
      }
      if (graphRef.current === graph) graphRef.current = null
      disposeAmbientGraph(graph)
    }
  }, [getContext, getDestination])

  useFrame((state) => {
    const graph = graphRef.current
    if (!graph) return
    const t = state.clock.elapsedTime
    if (t - lastUpdateRef.current < 0.05) return
    lastUpdateRef.current = t

    const now = graph.ctx.currentTime
    const camera = state.camera.position
    const angle = Math.atan2(camera.z, camera.x)

    // Surf and foam envelopes follow the visual swash cycle. The crest is
    // heard a fraction of a cycle before it reaches the sand, and the foam
    // hiss peaks just after the water's peak.
    const sets = swashSets(angle, t)
    const breaking = swashPulse(angle, t + SWASH_PERIOD * 0.045)
    const washing = swashPulse(angle, t - SWASH_PERIOD * 0.012)
    const foaming = swashPulse(angle, t - SWASH_PERIOD * 0.062)
    const surfEnv = sets * (0.62 * breaking + 0.46 * washing)
    const foamEnv = sets * Math.pow(foaming, 1.15)

    // Distant swell: slow breathing of level and low-pass cutoff (185–400 Hz).
    const swellSlow = 0.5 + 0.5 * Math.sin(t * 0.19 + 0.9)
    const swellDrift = 0.5 + 0.5 * Math.sin(t * 0.47 + 2.1)
    const rumbleFreq = 185 + 130 * swellSlow + 85 * swellDrift
    const rumbleLevel = 0.4 + 0.16 * swellSlow

    // Wind gusts: one envelope drives the airy band and the leaf rustle.
    const gust = clamp(
      0.5 + 0.27 * Math.sin(t * 0.29 + 0.8) + 0.15 * Math.sin(t * 0.73 + 2.4) + 0.08 * Math.sin(t * 1.61 + 0.3),
      0,
      1,
    )
    const gustSoft = gust * gust * (3 - 2 * gust)
    const flutter = 0.78 + 0.22 * Math.sin(t * 5.7 + 1.3) * Math.sin(t * 2.3 + 0.4)
    const windFreq = 520 + 860 * (0.55 * gustSoft + 0.45 * (0.5 + 0.5 * Math.sin(t * 0.41 + 1.7)))

    // Gentle distance attenuation from the surf and the palm grove.
    const surfDist = Math.sqrt(
      camera.x * camera.x + camera.y * camera.y + (camera.z - SURF_CENTER_Z) * (camera.z - SURF_CENTER_Z),
    )
    const groveDist = Math.sqrt(
      camera.x * camera.x + camera.y * camera.y + (camera.z - GROVE_CENTER_Z) * (camera.z - GROVE_CENTER_Z),
    )
    const surfProximity = proximity(surfDist, 24, 0.16)
    const groveProximity = proximity(groveDist, 15, 0.22)

    graph.surfBus.gain.setTargetAtTime(0.9 * surfProximity, now, 0.4)
    graph.windBus.gain.setTargetAtTime(0.85 * groveProximity, now, 0.4)

    graph.rumbleGain.gain.setTargetAtTime(rumbleLevel, now, 0.25)
    graph.rumbleFilter.frequency.setTargetAtTime(rumbleFreq, now, 0.35)
    graph.surfGain.gain.setTargetAtTime(0.12 + 1.0 * surfEnv, now, 0.09)
    graph.foamGain.gain.setTargetAtTime(0.02 + 0.42 * foamEnv, now, 0.11)

    graph.windGain.gain.setTargetAtTime(0.12 + 0.58 * gustSoft, now, 0.28)
    graph.windFilter.frequency.setTargetAtTime(windFreq, now, 0.4)
    graph.leafGain.gain.setTargetAtTime((0.01 + 0.22 * Math.pow(gustSoft, 1.6)) * flutter, now, 0.22)
  })

  return null
}
