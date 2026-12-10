/* Apex GP -- original pseudo-3D road renderer and arcade race logic. */

const canvas = document.getElementById('game-canvas') as HTMLCanvasElement
const ctx = canvas.getContext('2d') as CanvasRenderingContext2D

function el<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id)
  if (!found) throw new Error(`missing element: ${id}`)
  return found as T
}

const hud = el<HTMLDivElement>('hud')
const speedo = el<HTMLDivElement>('speedo')
const speedFill = el<HTMLDivElement>('speed-fill')
const titleScreen = el<HTMLElement>('screen-title')
const howScreen = el<HTMLElement>('screen-how')
const overScreen = el<HTMLElement>('screen-over')
const pauseScreen = el<HTMLElement>('screen-pause')
const banner = el<HTMLDivElement>('banner')
const bannerTitle = el<HTMLHeadingElement>('banner-title')
const bannerSub = el<HTMLParagraphElement>('banner-sub')
const touchHint = el<HTMLDivElement>('touch-hint')
const muteButton = el<HTMLButtonElement>('btn-mute')

const textCache = new Map<string, string>()
function put(id: string, value: string): void {
  if (textCache.get(id) === value) return
  textCache.set(id, value)
  el<HTMLElement>(id).textContent = value
}

type Phase = 'title' | 'how' | 'countdown' | 'race' | 'paused' | 'finished'

type Vec = { x: number; y: number; z: number }
type Screen = { x: number; y: number; w: number; scale: number }
type Point = { world: Vec; camera: Vec; screen: Screen }
type PropKind = 'palm' | 'sign' | 'chevron' | 'cone' | 'gate'
type Prop = { kind: PropKind; offset: number; scale: number }
type Segment = {
  index: number
  p1: Point
  p2: Point
  curve: number
  band: number
  clip: number
  props: Prop[]
}
type Rival = { z: number; offset: number; speed: number; color: string; accent: string; wobble: number; art: HTMLCanvasElement }
type DrawItem = { depth: number; draw: () => void }

const SEGMENT_LENGTH = 220
const ROAD_WIDTH = 1900
const DRAW_DISTANCE = 280
const CAMERA_HEIGHT = 1050
const FIELD_OF_VIEW = 100
const CAMERA_DEPTH = 1 / Math.tan((FIELD_OF_VIEW / 2) * Math.PI / 180)
const PLAYER_Z = CAMERA_HEIGHT * CAMERA_DEPTH
const MAX_SPEED = 4500
const ACCEL = MAX_SPEED / 3.4
const BOOST = MAX_SPEED / 2.1
const BRAKE = -MAX_SPEED / 1.9
const OFFROAD = -MAX_SPEED / 2.2
const CENTRIFUGAL = 0.34
const CHECKPOINT_BONUS = 9
const START_TIME = 45
const TOTAL_LAPS = 3
const STORE_KEY = 'apexgp-best'

const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(max, value))
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t
const easeIn = (a: number, b: number, t: number): number => a + (b - a) * t * t
const easeOut = (a: number, b: number, t: number): number => a + (b - a) * (1 - (1 - t) * (1 - t))
const easeBoth = (a: number, b: number, t: number): number => a + (b - a) * (0.5 - Math.cos(t * Math.PI) / 2)
const wrap = (value: number, limit: number): number => ((value % limit) + limit) % limit
function formatTime(seconds: number): string {
  const safe = Math.max(0, seconds)
  const mins = Math.floor(safe / 60)
  const secs = Math.floor(safe % 60)
  const tenths = Math.floor((safe * 10) % 10)
  return `${mins}:${secs.toString().padStart(2, '0')}.${tenths}`
}

let seed = 90210
function random(): number {
  seed = (seed * 1664525 + 1013904223) >>> 0
  return seed / 4294967296
}

function makePoint(z: number, y: number): Point {
  const world = { x: 0, y, z }
  return { world, camera: { x: 0, y: 0, z: 0 }, screen: { x: 0, y: 0, w: 0, scale: 0 } }
}

const segments: Segment[] = []
let trackY = 0
function addSegment(curve: number, y: number): void {
  const index = segments.length
  segments.push({
    index,
    p1: makePoint(index * SEGMENT_LENGTH, trackY),
    p2: makePoint((index + 1) * SEGMENT_LENGTH, y),
    curve,
    band: Math.floor(index / 4) % 2,
    clip: 0,
    props: [],
  })
  trackY = y
}
function addRoad(enter: number, hold: number, leave: number, curve: number, hill: number): void {
  const startY = trackY
  const endY = startY + hill * SEGMENT_LENGTH
  const total = enter + hold + leave
  for (let n = 0; n < total; n++) {
    let bend: number
    if (n < enter) bend = easeIn(0, curve, n / enter)
    else if (n < enter + hold) bend = curve
    else bend = easeOut(curve, 0, (n - enter - hold) / leave)
    addSegment(bend, easeBoth(startY, endY, n / total))
  }
  addSegment(0, endY)
}

addRoad(18, 22, 18, 0, 0)
addRoad(14, 20, 14, 2.5, 0)
addRoad(12, 16, 12, 0, 14)
addRoad(12, 16, 12, 0, -14)
addRoad(16, 20, 16, -3.1, 0)
addRoad(12, 14, 12, 1.9, 10)
addRoad(12, 14, 12, -1.9, -10)
addRoad(12, 10, 12, 0, 0)
const TRACK_LENGTH = segments.length * SEGMENT_LENGTH

for (let i = 8; i < segments.length - 8; i += 7) {
  const side = random() < 0.5 ? -1 : 1
  const pick = random()
  const kind: PropKind = pick < 0.42 ? 'palm' : pick < 0.72 ? 'sign' : pick < 0.9 ? 'chevron' : 'cone'
  segments[i].props.push({ kind, offset: side * (0.92 + random() * 0.38), scale: 1.25 + random() * 0.5 })
  if (i % 2 === 0) {
    segments[i].props.push({
      kind: 'palm',
      offset: -side * (0.94 + random() * 0.36),
      scale: 1.2 + random() * 0.45,
    })
  }
}
for (let lapMark = 1; lapMark <= 4; lapMark++) {
  const index = Math.floor((TRACK_LENGTH * lapMark) / 4 / SEGMENT_LENGTH) % segments.length
  segments[index].props.push({ kind: 'gate', offset: 0, scale: 1 })
}

function spriteCanvas(width: number, height: number, paint: (c: CanvasRenderingContext2D) => void): HTMLCanvasElement {
  const surface = document.createElement('canvas')
  surface.width = width
  surface.height = height
  const c = surface.getContext('2d') as CanvasRenderingContext2D
  paint(c)
  return surface
}

const spriteArt: Record<PropKind, HTMLCanvasElement> = {
  palm: spriteCanvas(170, 300, (c) => {
    c.lineCap = 'round'
    c.strokeStyle = '#6b4a32'
    c.lineWidth = 18
    c.beginPath()
    c.moveTo(86, 296)
    c.quadraticCurveTo(66, 180, 92, 86)
    c.stroke()
    c.strokeStyle = '#a06b43'
    c.lineWidth = 7
    c.beginPath()
    c.moveTo(84, 288)
    c.quadraticCurveTo(66, 180, 90, 92)
    c.stroke()
    const fronds = [
      [-74, -28],
      [-48, -66],
      [-8, -78],
      [36, -62],
      [70, -28],
      [52, 10],
      [-52, 6],
    ]
    for (const [dx, dy] of fronds) {
      c.fillStyle = dx % 2 === 0 ? '#1f9f78' : '#2fc093'
      c.beginPath()
      c.moveTo(92, 86)
      c.quadraticCurveTo(92 + dx * 0.55, 86 + dy - 26, 92 + dx, 86 + dy)
      c.quadraticCurveTo(92 + dx * 0.4, 86 + dy + 16, 92, 86)
      c.fill()
    }
    c.fillStyle = '#e0b955'
    c.beginPath()
    c.arc(92, 89, 12, 0, Math.PI * 2)
    c.fill()
  }),
  sign: spriteCanvas(220, 260, (c) => {
    c.fillStyle = '#3e5772'
    c.fillRect(101, 84, 16, 176)
    c.fillStyle = '#152744'
    c.fillRect(18, 12, 184, 104)
    c.strokeStyle = '#ffca4a'
    c.lineWidth = 7
    c.strokeRect(22, 16, 176, 96)
    c.fillStyle = '#62f0dc'
    c.font = 'bold 48px monospace'
    c.textAlign = 'center'
    c.fillText('APEX', 110, 62)
    c.fillStyle = '#ffca4a'
    c.font = 'bold 22px monospace'
    c.fillText('GP', 110, 96)
  }),
  chevron: spriteCanvas(210, 180, (c) => {
    c.fillStyle = '#38506c'
    c.fillRect(100, 96, 12, 84)
    for (let i = 0; i < 3; i++) {
      c.fillStyle = i % 2 ? '#ffca4a' : '#f4f4de'
      c.beginPath()
      c.moveTo(18 + i * 8, 20 + i * 24)
      c.lineTo(105, 56 + i * 24)
      c.lineTo(18 + i * 8, 86 + i * 24)
      c.lineTo(44 + i * 8, 53 + i * 24)
      c.closePath()
      c.fill()
    }
  }),
  cone: spriteCanvas(120, 130, (c) => {
    c.fillStyle = '#d8dde6'
    c.fillRect(16, 114, 88, 14)
    c.fillStyle = '#ff6b3f'
    c.beginPath()
    c.moveTo(60, 8)
    c.lineTo(102, 114)
    c.lineTo(18, 114)
    c.closePath()
    c.fill()
    c.fillStyle = '#f5f0dc'
    c.fillRect(39, 76, 42, 12)
    c.fillRect(47, 48, 26, 9)
  }),
  gate: spriteCanvas(900, 300, (c) => {
    c.fillStyle = '#152a49'
    c.fillRect(40, 92, 34, 208)
    c.fillRect(826, 92, 34, 208)
    c.fillStyle = '#62f0dc'
    c.fillRect(42, 92, 8, 208)
    c.fillRect(826, 92, 8, 208)
    c.fillStyle = '#0d1b35'
    c.fillRect(26, 24, 848, 92)
    c.strokeStyle = '#ffca4a'
    c.lineWidth = 8
    c.strokeRect(30, 28, 840, 84)
    c.fillStyle = '#ffca4a'
    c.font = 'bold 62px monospace'
    c.textAlign = 'center'
    c.fillText('CHECKPOINT', 450, 86)
    for (let i = 0; i < 8; i++) {
      c.fillStyle = i % 2 ? '#e8f5ff' : '#ffca4a'
      c.fillRect(48 + i * 104, 116, 52, 16)
    }
  }),
}

const rivalColors = [
  ['#ff5f6d', '#ffd1a9'],
  ['#5c8cff', '#c4dcff'],
  ['#ffd04a', '#fff0b0'],
  ['#8d5cff', '#dcc9ff'],
  ['#39c6a0', '#c5fff0'],
]
const rivalArt = rivalColors.map(([color, accent]) =>
  spriteCanvas(260, 150, (c) => {
    c.fillStyle = '#0a1020'
    c.fillRect(28, 112, 50, 26)
    c.fillRect(182, 112, 50, 26)
    c.beginPath()
    c.moveTo(18, 108)
    c.lineTo(38, 62)
    c.lineTo(74, 34)
    c.lineTo(186, 34)
    c.lineTo(224, 64)
    c.lineTo(244, 108)
    c.closePath()
    c.fillStyle = color
    c.fill()
    c.beginPath()
    c.moveTo(66, 58)
    c.lineTo(89, 40)
    c.lineTo(171, 40)
    c.lineTo(194, 58)
    c.closePath()
    c.fillStyle = accent
    c.fill()
    c.fillStyle = 'rgba(255,255,255,.18)'
    c.fillRect(20, 100, 220, 8)
    c.fillStyle = accent
    c.fillRect(64, 84, 132, 9)
  }),
)

function paintRival(car: Rival, width: number, height: number): void {
  ctx.save()
  ctx.globalAlpha = 0.95
  ctx.drawImage(car.art, -width / 2, -height, width, height)
  ctx.restore()
}

type Projected = { x: number; y: number; w: number; scale: number }
function project(point: Point, cameraX: number, cameraY: number, cameraZ: number): Projected {
  point.camera.x = point.world.x - cameraX
  point.camera.y = point.world.y - cameraY
  point.camera.z = point.world.z - cameraZ
  const scale = CAMERA_DEPTH / Math.max(point.camera.z, 0.1)
  point.screen.scale = scale * (W / 2)
  point.screen.x = Math.round(W / 2 + point.camera.x * point.screen.scale)
  point.screen.y = Math.round(H / 2 - point.camera.y * scale * (H / 2))
  point.screen.w = Math.round(ROAD_WIDTH * point.screen.scale)
  return point.screen
}

function quad(x1: number, y1: number, x2: number, y2: number, x3: number, y3: number, x4: number, y4: number, color: string): void {
  ctx.fillStyle = color
  ctx.beginPath()
  ctx.moveTo(x1, y1)
  ctx.lineTo(x2, y2)
  ctx.lineTo(x3, y3)
  ctx.lineTo(x4, y4)
  ctx.closePath()
  ctx.fill()
}

let W = 1200
let H = 800
function resize(): void {
  const rect = canvas.getBoundingClientRect()
  W = Math.max(1, rect.width)
  H = Math.max(1, rect.height)
  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  canvas.width = Math.round(W * dpr)
  canvas.height = Math.round(H * dpr)
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
}
window.addEventListener('resize', resize)

class ArcadeSound {
  context: AudioContext | null = null
  master: GainNode | null = null
  engine: OscillatorNode | null = null
  filter: BiquadFilterNode | null = null
  engineGain: GainNode | null = null
  muted = false

  wake(): void {
    if (this.context) {
      if (this.context.state === 'suspended') void this.context.resume()
      return
    }
    const AudioCtor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!AudioCtor) return
    this.context = new AudioCtor()
    this.master = this.context.createGain()
    this.master.gain.value = this.muted ? 0 : 0.45
    this.master.connect(this.context.destination)
    this.engine = this.context.createOscillator()
    this.engine.type = 'sawtooth'
    this.engine.frequency.value = 48
    this.filter = this.context.createBiquadFilter()
    this.filter.type = 'lowpass'
    this.filter.frequency.value = 340
    this.filter.Q.value = 2.4
    this.engineGain = this.context.createGain()
    this.engineGain.gain.value = 0
    this.engine.connect(this.filter)
    this.filter.connect(this.engineGain)
    this.engineGain.connect(this.master)
    this.engine.start()
  }

  updateEngine(ratio: number, running: boolean): void {
    if (!this.context || !this.engine || !this.filter || !this.engineGain) return
    const now = this.context.currentTime
    this.engine.frequency.setTargetAtTime(46 + ratio * 128, now, 0.06)
    this.filter.frequency.setTargetAtTime(280 + ratio * 900, now, 0.08)
    this.engineGain.gain.setTargetAtTime(running ? 0.055 : 0.012, now, 0.12)
  }

  ding(): void {
    if (!this.context || !this.master) return
    const now = this.context.currentTime
    for (const [freq, delay] of [[880, 0], [1320, 0.09]]) {
      const osc = this.context.createOscillator()
      const gain = this.context.createGain()
      osc.type = 'sine'
      osc.frequency.value = freq
      gain.gain.setValueAtTime(0.0001, now + delay)
      gain.gain.exponentialRampToValueAtTime(0.12, now + delay + 0.015)
      gain.gain.exponentialRampToValueAtTime(0.0001, now + delay + 0.34)
      osc.connect(gain)
      gain.connect(this.master)
      osc.start(now + delay)
      osc.stop(now + delay + 0.36)
    }
  }

  thud(): void {
    if (!this.context || !this.master) return
    const now = this.context.currentTime
    const length = Math.floor(this.context.sampleRate * 0.24)
    const buffer = this.context.createBuffer(1, length, this.context.sampleRate)
    const data = buffer.getChannelData(0)
    for (let i = 0; i < length; i++) data[i] = (random() * 2 - 1) * (1 - i / length)
    const source = this.context.createBufferSource()
    source.buffer = buffer
    const low = this.context.createBiquadFilter()
    low.type = 'lowpass'
    low.frequency.value = 260
    const gain = this.context.createGain()
    gain.gain.setValueAtTime(0.2, now)
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.26)
    source.connect(low)
    low.connect(gain)
    gain.connect(this.master)
    source.start(now)
  }

  toggleMute(): boolean {
    this.muted = !this.muted
    if (this.master && this.context) {
      this.master.gain.setTargetAtTime(this.muted ? 0 : 0.45, this.context.currentTime, 0.03)
    }
    return this.muted
  }
}
const sound = new ArcadeSound()

let rivals: Rival[] = []
let phase: Phase = 'title'
let pausedFrom: Phase = 'race'
let distance = 0
let speed = 0
let playerX = 0
let steerInput = 0
let timeLeft = START_TIME
let raceTime = 0
let countdown = 0
let checkpointCount = 0
let lapTimes: number[] = []
let lapStart = 0
let crashes = 0
let crashCooldown = 0
let shake = 0
let flashText = ''
let flashTimer = 0
let sceneTime = 0
let finalScore = 0
const lockedKeys = new Set<string>()
const pointers = new Map<number, number>()

function bestScore(): number {
  const raw = Number(window.localStorage.getItem(STORE_KEY) || '0')
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 0
}
function showScreen(which: Phase): void {
  titleScreen.classList.toggle('hidden', which !== 'title')
  howScreen.classList.toggle('hidden', which !== 'how')
  overScreen.classList.toggle('hidden', which !== 'finished')
  pauseScreen.classList.toggle('hidden', which !== 'paused')
  hud.classList.toggle('hidden', which === 'title' || which === 'how')
  speedo.classList.toggle('hidden', which === 'title' || which === 'how')
  banner.classList.toggle('hidden', which !== 'countdown')
  touchHint.classList.toggle('hidden', which !== 'race' || !window.matchMedia('(hover: none)').matches)
}
function setBanner(title: string, sub: string): void {
  bannerTitle.textContent = title
  bannerSub.textContent = sub
}
function resetRace(): void {
  distance = 0
  speed = 0
  playerX = 0
  timeLeft = START_TIME
  raceTime = 0
  checkpointCount = 0
  lapTimes = []
  lapStart = 0
  crashes = 0
  crashCooldown = 0
  shake = 0
  flashTimer = 0
  flashText = ''
  rivals = rivalColors.map(([color, accent], i) => ({
    z: 1200 + i * 3800 + random() * 900,
    offset: [-0.62, 0.55, -0.15, 0.68, -0.48][i],
    speed: MAX_SPEED * (0.38 + i * 0.04),
    color,
    accent,
    wobble: random() * Math.PI * 2,
    art: rivalArt[i],
  }))
  textCache.clear()
  updateHud()
}
function startRace(): void {
  sound.wake()
  resetRace()
  phase = 'countdown'
  countdown = 3.4
  setBanner('3', 'GET READY')
  showScreen(phase)
}
function finishRace(success: boolean): void {
  if (phase === 'finished') return
  phase = 'finished'
  const total = raceTime
  const bestLap = lapTimes.length ? Math.min(...lapTimes) : total
  finalScore = success ? Math.max(0, Math.round(24000 - total * 180 - bestLap * 60 + (crashes === 0 ? 1800 : 0))) : 0
  if (finalScore > bestScore()) window.localStorage.setItem(STORE_KEY, String(finalScore))
  put('over-kicker', success ? 'CHEQUERED FLAG' : 'TIME EXPIRED')
  put('over-title', success ? 'RACE COMPLETE' : 'OUT OF TIME')
  put('final-total', formatTime(total))
  put('final-bestlap', lapTimes.length ? formatTime(Math.min(...lapTimes)) : '--')
  put('final-score', String(finalScore))
  put('title-best', String(bestScore()))
  sound.updateEngine(0, false)
  showScreen(phase)
}
function completeLap(): void {
  const lapTime = raceTime - lapStart
  lapTimes.push(lapTime)
  lapStart = raceTime
  if (lapTimes.length >= TOTAL_LAPS) finishRace(true)
  else flash('LAP ' + (lapTimes.length + 1), 1.2)
}
function flash(message: string, seconds: number): void {
  flashText = message
  flashTimer = seconds
}
function crash(reason: string): void {
  if (crashCooldown > 0 || speed < MAX_SPEED * 0.3) return
  speed *= 0.38
  shake = 1
  crashCooldown = 1.05
  crashes++
  sound.thud()
  flash(reason, 0.85)
}
function nextCheckpointDistance(): number {
  return ((checkpointCount + 1) * TRACK_LENGTH) / 4
}
function updateRace(dt: number): void {
  raceTime += dt
  timeLeft -= dt
  crashCooldown = Math.max(0, crashCooldown - dt)
  shake = Math.max(0, shake - dt * 2.1)
  if (timeLeft <= 0) {
    timeLeft = 0
    finishRace(false)
    return
  }

  const boost = lockedKeys.has('arrowup') || lockedKeys.has('w')
  const braking = lockedKeys.has('arrowdown') || lockedKeys.has('s')
  if (boost) speed += BOOST * dt
  else if (braking) speed += BRAKE * dt
  else speed += ACCEL * 0.42 * dt
  if (Math.abs(playerX) > 1) speed += OFFROAD * dt
  speed = clamp(speed, 0, MAX_SPEED)

  const keySteer = (lockedKeys.has('arrowleft') || lockedKeys.has('a') ? -1 : 0) + (lockedKeys.has('arrowright') || lockedKeys.has('d') ? 1 : 0)
  steerInput = clamp(keySteer + pointerSteer(), -1, 1)
  const ratio = speed / MAX_SPEED
  const here = segments[Math.floor(wrap(distance + PLAYER_Z, TRACK_LENGTH) / SEGMENT_LENGTH)]
  playerX += steerInput * dt * (0.85 + ratio * 1.55)
  playerX -= here.curve * dt * ratio * CENTRIFUGAL
  playerX = clamp(playerX, -1.45, 1.45)
  if (Math.abs(playerX) > 1.08 && ratio > 0.45) crash('EDGE!')

  distance += speed * dt
  while (distance >= nextCheckpointDistance()) {
    checkpointCount++
    if (checkpointCount % 4 === 0) completeLap()
    else {
      timeLeft += CHECKPOINT_BONUS
      sound.ding()
      flash(`CHECKPOINT +${CHECKPOINT_BONUS}s`, 1.1)
    }
    if (phase !== 'race') break
  }
  if (phase !== 'race') return

  for (const rival of rivals) {
    rival.z = wrap(rival.z + rival.speed * dt, TRACK_LENGTH)
    rival.wobble += dt * 1.4
    const gap = wrap(rival.z - (distance + PLAYER_Z), TRACK_LENGTH)
    if (gap < SEGMENT_LENGTH * 1.6 && gap > -SEGMENT_LENGTH * 0.4 && Math.abs(rival.offset - playerX) < 0.3) {
      crash('CRASH!')
      playerX = clamp(playerX + (playerX > rival.offset ? 0.16 : -0.16), -1.3, 1.3)
      rival.z = wrap(rival.z + SEGMENT_LENGTH * 2.4, TRACK_LENGTH)
    }
  }
  sound.updateEngine(ratio, true)
  updateHud()
}

function pointerSteer(): number {
  if (pointers.size === 0) return 0
  const rect = canvas.getBoundingClientRect()
  let total = 0
  for (const x of pointers.values()) total += x < rect.left + rect.width / 2 ? -1 : 1
  return clamp(total, -1, 1)
}

function rank(): number {
  let ahead = 0
  for (const rival of rivals) {
    const gap = wrap(rival.z - (distance + PLAYER_Z), TRACK_LENGTH)
    if (gap > 0 && gap < TRACK_LENGTH * 0.5) ahead++
  }
  return Math.min(rivals.length + 1, ahead + 1)
}

function updateHud(): void {
  put('hud-lap', `${Math.min(TOTAL_LAPS, lapTimes.length + 1)}/${TOTAL_LAPS}`)
  put('hud-pos', `${rank()}/${rivals.length + 1}`)
  put('hud-time', timeLeft.toFixed(1))
  put('hud-bestlap', lapTimes.length ? formatTime(Math.min(...lapTimes)) : '--')
  const speedKmh = Math.round((speed / MAX_SPEED) * 320)
  put('hud-speed', String(speedKmh))
  speedFill.style.width = `${Math.round((speed / MAX_SPEED) * 100)}%`
}

function drawSky(scroll: number, drift: number): void {
  const sky = ctx.createLinearGradient(0, 0, 0, H * 0.64)
  sky.addColorStop(0, '#080d29')
  sky.addColorStop(0.55, '#263a68')
  sky.addColorStop(1, '#b1666d')
  ctx.fillStyle = sky
  ctx.fillRect(0, 0, W, H)

  const sunX = W * 0.73 - drift * W * 0.012
  const sunY = H * 0.32
  const halo = ctx.createRadialGradient(sunX, sunY, 4, sunX, sunY, H * 0.19)
  halo.addColorStop(0, 'rgba(255,224,150,.95)')
  halo.addColorStop(0.16, 'rgba(255,190,108,.55)')
  halo.addColorStop(1, 'rgba(255,140,110,0)')
  ctx.fillStyle = halo
  ctx.fillRect(sunX - H * 0.2, sunY - H * 0.2, H * 0.4, H * 0.4)
  ctx.fillStyle = '#ffd996'
  ctx.beginPath()
  ctx.arc(sunX, sunY, H * 0.045, 0, Math.PI * 2)
  ctx.fill()

  const layers = [
    { color: '#52658f', base: 0.34, amp: 0.055, speed: 0.000009 },
    { color: '#394a75', base: 0.365, amp: 0.043, speed: 0.000018 },
    { color: '#263757', base: 0.39, amp: 0.03, speed: 0.000031 },
  ]
  for (let layer = 0; layer < layers.length; layer++) {
    const spec = layers[layer]
    const phase = scroll * spec.speed + drift * (0.08 + layer * 0.07)
    ctx.fillStyle = spec.color
    ctx.beginPath()
    ctx.moveTo(0, H)
    for (let x = 0; x <= W + 16; x += 16) {
      const wave =
        Math.sin((x / W) * (5 + layer * 2) + phase) * H * spec.amp +
        Math.sin((x / W) * (13 + layer * 3) - phase * 0.7) * H * spec.amp * 0.34
      ctx.lineTo(x, H * spec.base + wave)
    }
    ctx.lineTo(W, H)
    ctx.closePath()
    ctx.fill()
  }
}

function drawSegment(segment: Segment): void {
  const { p1, p2 } = segment
  const x1 = p1.screen.x
  const y1 = p1.screen.y
  const w1 = p1.screen.w
  const x2 = p2.screen.x
  const y2 = p2.screen.y
  const w2 = p2.screen.w
  const grass = segment.band ? '#1c6d55' : '#19614d'
  ctx.fillStyle = grass
  ctx.fillRect(0, y2, W, y1 - y2 + 1)

  const rumble1 = w1 * 0.14
  const rumble2 = w2 * 0.14
  const edge = segment.band ? '#e95059' : '#f4f1e3'
  quad(x1 - w1 - rumble1, y1, x1 - w1, y1, x2 - w2, y2, x2 - w2 - rumble2, y2, edge)
  quad(x1 + w1, y1, x1 + w1 + rumble1, y1, x2 + w2 + rumble2, y2, x2 + w2, y2, edge)
  quad(x1 - w1, y1, x1 + w1, y1, x2 + w2, y2, x2 - w2, y2, segment.band ? '#3a4250' : '#404a59')

  if (segment.band) {
    const lane1 = w1 * 0.012
    const lane2 = w2 * 0.012
    for (const side of [-0.333, 0.333]) {
      quad(x1 + w1 * side - lane1, y1, x1 + w1 * side + lane1, y1, x2 + w2 * side + lane2, y2, x2 + w2 * side - lane2, y2, '#d8e4ee')
    }
  }
}

function queueProps(segment: Segment, depth: number, list: DrawItem[]): void {
  const p1 = segment.p1.screen
  const p2 = segment.p2.screen
  const units = p1.w / ROAD_WIDTH
  for (const prop of segment.props) {
    const art = spriteArt[prop.kind]
    const artScale = prop.kind === 'gate' ? 1.15 : 1.5
    const width = art.width * units * prop.scale * artScale
    const height = art.height * units * prop.scale * artScale
    const x = p1.x + (p2.x - p1.x) * 0.5 + prop.offset * p1.w * 0.5
    const y = p1.y + (p2.y - p1.y) * 0.5
    if (width < 0.7 || y > segment.clip + 12 || y < -height) continue
    list.push({ depth, draw: () => ctx.drawImage(art, x - width / 2, y - height, width, height) })
  }
}

function queueRivals(segment: Segment, depth: number, list: DrawItem[]): void {
  const p1 = segment.p1.screen
  const p2 = segment.p2.screen
  for (const rival of rivals) {
    const z = wrap(rival.z, TRACK_LENGTH)
    if (Math.floor(z / SEGMENT_LENGTH) !== segment.index) continue
    const percent = (z % SEGMENT_LENGTH) / SEGMENT_LENGTH
    const x = lerp(p1.x, p2.x, percent) + rival.offset * lerp(p1.w, p2.w, percent) * 0.5
    const y = lerp(p1.y, p2.y, percent)
    const roadW = lerp(p1.w, p2.w, percent)
    const width = roadW * 0.33
    const height = width * 0.6
    if (width < 0.8 || y > segment.clip + 12) continue
    list.push({
      depth,
      draw: () => {
        ctx.save()
        ctx.translate(x, y + Math.sin(rival.wobble) * Math.min(3, width * 0.01))
        paintRival(rival, width, height)
        ctx.restore()
      },
    })
  }
}

function findSegment(z: number): Segment {
  return segments[Math.floor(wrap(z, TRACK_LENGTH) / SEGMENT_LENGTH)]
}

function drawRoad(): void {
  const base = findSegment(distance)
  const basePercent = (distance % SEGMENT_LENGTH) / SEGMENT_LENGTH
  const playerSegment = findSegment(distance + PLAYER_Z)
  const playerPercent = (wrap(distance + PLAYER_Z, TRACK_LENGTH) % SEGMENT_LENGTH) / SEGMENT_LENGTH
  const playerY = lerp(playerSegment.p1.world.y, playerSegment.p2.world.y, playerPercent)
  let maxY = H
  let x = 0
  let dx = -(base.curve * basePercent)
  const drawList: DrawItem[] = []
  for (let n = 0; n < DRAW_DISTANCE; n++) {
    const segment = segments[(base.index + n) % segments.length]
    const looped = segment.index < base.index
    const cameraZ = distance - (looped ? TRACK_LENGTH : 0)
    project(segment.p1, playerX * ROAD_WIDTH - x, playerY + CAMERA_HEIGHT, cameraZ)
    project(segment.p2, playerX * ROAD_WIDTH - x - dx, playerY + CAMERA_HEIGHT, cameraZ)
    x += dx
    dx += segment.curve
    segment.clip = maxY
    if (segment.p1.camera.z <= CAMERA_DEPTH || segment.p2.screen.y >= segment.p1.screen.y || segment.p2.screen.y >= maxY) continue
    drawSegment(segment)
    queueProps(segment, n, drawList)
    queueRivals(segment, n, drawList)
    maxY = segment.p2.screen.y
  }
  drawList.sort((a, b) => b.depth - a.depth)
  for (const item of drawList) item.draw()
}

function drawCar(): void {
  const width = W * 0.118
  const height = width * 0.52
  const wobble = shake > 0 ? (random() - 0.5) * shake * 16 : 0
  const baseX = W / 2 + playerX * W * 0.018 + wobble
  const baseY = H * 0.9 + Math.abs(wobble) * 0.25
  ctx.save()
  ctx.translate(baseX, baseY)
  ctx.rotate(steerInput * 0.045 + wobble * 0.002)
  ctx.fillStyle = 'rgba(0,0,0,.4)'
  ctx.beginPath()
  ctx.ellipse(0, height * 0.08, width * 0.58, height * 0.16, 0, 0, Math.PI * 2)
  ctx.fill()

  ctx.fillStyle = '#0a0d19'
  ctx.fillRect(-width * 0.47, -height * 0.02, width * 0.16, height * 0.33)
  ctx.fillRect(width * 0.31, -height * 0.02, width * 0.16, height * 0.33)
  ctx.fillStyle = '#ff5c50'
  ctx.beginPath()
  ctx.moveTo(-width * 0.5, 0)
  ctx.lineTo(-width * 0.35, -height * 0.55)
  ctx.lineTo(-width * 0.18, -height * 0.9)
  ctx.lineTo(width * 0.2, -height * 0.9)
  ctx.lineTo(width * 0.38, -height * 0.55)
  ctx.lineTo(width * 0.52, 0)
  ctx.closePath()
  ctx.fill()
  ctx.fillStyle = '#ffb24a'
  ctx.fillRect(-width * 0.42, -height * 0.06, width * 0.84, height * 0.12)
  ctx.fillStyle = '#163b59'
  ctx.beginPath()
  ctx.moveTo(-width * 0.17, -height * 0.86)
  ctx.lineTo(width * 0.19, -height * 0.86)
  ctx.lineTo(width * 0.3, -height * 0.5)
  ctx.lineTo(-width * 0.28, -height * 0.5)
  ctx.closePath()
  ctx.fill()
  ctx.fillStyle = '#71e8da'
  ctx.fillRect(-width * 0.32, -height * 0.98, width * 0.64, height * 0.1)
  ctx.fillStyle = '#fff3c4'
  ctx.fillRect(-width * 0.4, -height * 0.36, width * 0.12, height * 0.11)
  ctx.fillRect(width * 0.28, -height * 0.36, width * 0.12, height * 0.11)
  ctx.restore()
}

function drawFlash(): void {
  if (flashTimer <= 0 || !flashText) return
  const alpha = Math.min(1, flashTimer * 2)
  ctx.save()
  ctx.globalAlpha = alpha
  ctx.textAlign = 'center'
  ctx.font = `900 ${Math.round(H * 0.075)}px ui-monospace, Consolas, monospace`
  ctx.lineWidth = 8
  ctx.strokeStyle = '#0b1430'
  ctx.strokeText(flashText, W / 2, H * 0.24)
  ctx.fillStyle = flashText.startsWith('CHECKPOINT') ? '#62f0dc' : '#ffca4a'
  ctx.fillText(flashText, W / 2, H * 0.24)
  ctx.restore()
}

function render(): void {
  drawSky(distance + playerX * 1200, playerX)
  drawRoad()
  drawCar()
  drawFlash()
}

let lastTick = performance.now()
function tick(now: number): void {
  const dt = Math.min(0.05, (now - lastTick) / 1000 || 0)
  lastTick = now
  sceneTime += dt
  flashTimer = Math.max(0, flashTimer - dt)

  if (phase === 'countdown') {
    countdown -= dt
    if (countdown > 2.4) setBanner('3', 'GET READY')
    else if (countdown > 1.4) setBanner('2', 'STEADY')
    else if (countdown > 0.4) setBanner('1', 'LIGHTS OUT')
    else if (countdown > 0) setBanner('GO!', 'FULL THROTTLE')
    else {
      phase = 'race'
      showScreen(phase)
    }
    sound.updateEngine(0.15, true)
  } else if (phase === 'race') {
    updateRace(dt)
  } else if (phase === 'title' || phase === 'how') {
    distance += MAX_SPEED * 0.16 * dt
    playerX = Math.sin(sceneTime * 0.6) * 0.12
    speed = MAX_SPEED * 0.16
    sound.updateEngine(0.1, false)
  } else if (phase === 'paused' || phase === 'finished') {
    sound.updateEngine(0, false)
  }
  render()
  requestAnimationFrame(tick)
}

function togglePause(): void {
  if (phase === 'race' || phase === 'countdown') {
    pausedFrom = phase
    phase = 'paused'
    showScreen(phase)
  } else if (phase === 'paused') {
    phase = pausedFrom
    showScreen(phase)
  }
}

window.addEventListener('keydown', (event) => {
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key
  if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', ' ', 'Enter'].includes(key)) event.preventDefault()
  lockedKeys.add(key)
  if (event.repeat) return
  if (key === 'm') {
    const muted = sound.toggleMute()
    muteButton.textContent = muted ? '\u00d7' : '\u266a'
    muteButton.setAttribute('aria-label', muted ? 'Unmute sound' : 'Mute sound')
  } else if (key === 'p') {
    togglePause()
  } else if (key === 'Enter') {
    if (phase === 'title' || phase === 'finished') startRace()
    else if (phase === 'how') {
      phase = 'title'
      showScreen(phase)
    }
  } else if (key === 'Escape' && phase === 'how') {
    phase = 'title'
    showScreen(phase)
  }
})
window.addEventListener('keyup', (event) => {
  lockedKeys.delete(event.key.length === 1 ? event.key.toLowerCase() : event.key)
})
window.addEventListener('blur', () => {
  lockedKeys.clear()
  pointers.clear()
  if (phase === 'race' || phase === 'countdown') togglePause()
})

canvas.addEventListener('pointerdown', (event) => {
  if (phase !== 'race' && phase !== 'countdown') return
  canvas.setPointerCapture(event.pointerId)
  pointers.set(event.pointerId, event.clientX)
})
canvas.addEventListener('pointermove', (event) => {
  if (pointers.has(event.pointerId)) pointers.set(event.pointerId, event.clientX)
})
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
  canvas.addEventListener(type, (event) => pointers.delete((event as PointerEvent).pointerId))
}

el<HTMLButtonElement>('btn-play').addEventListener('click', startRace)
el<HTMLButtonElement>('btn-restart').addEventListener('click', startRace)
el<HTMLButtonElement>('btn-how').addEventListener('click', () => {
  phase = 'how'
  showScreen(phase)
})
el<HTMLButtonElement>('btn-how-back').addEventListener('click', () => {
  phase = 'title'
  showScreen(phase)
})
el<HTMLButtonElement>('btn-title').addEventListener('click', () => {
  phase = 'title'
  showScreen(phase)
})
el<HTMLButtonElement>('btn-resume').addEventListener('click', togglePause)
el<HTMLButtonElement>('btn-pause').addEventListener('click', togglePause)
muteButton.addEventListener('click', () => {
  const muted = sound.toggleMute()
  muteButton.textContent = muted ? '\u00d7' : '\u266a'
  muteButton.setAttribute('aria-label', muted ? 'Unmute sound' : 'Mute sound')
})

resize()
put('title-best', String(bestScore()))
rivals = rivalColors.map(([color, accent], i) => ({
  z: 1200 + i * 3800,
  offset: [-0.62, 0.55, -0.15, 0.68, -0.48][i],
  speed: MAX_SPEED * (0.38 + i * 0.04),
  color,
  accent,
  wobble: i,
  art: rivalArt[i],
}))
showScreen('title')
updateHud()
requestAnimationFrame(tick)
