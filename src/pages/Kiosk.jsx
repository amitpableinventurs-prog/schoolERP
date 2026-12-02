import { useEffect, useRef, useState } from 'react'
import { useParams } from 'react-router-dom'
import { CircleCheck, Maximize, ScanFace, TriangleAlert } from 'lucide-react'
import { api } from '../lib/api.js'
import { averageDescriptor, blinkTracker, loadFace, readFace, startCamera, stopCamera } from '../lib/face.js'

const RESULT_MS = 3500
const MIN_FACE = 0.18 // face width as a share of the picture: closer than this to count

const greeting = () => {
  const h = new Date().getHours()
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'
}

// Short tone: high for success, low for "try again" (kiosks are often watched from a distance).
let audio = null
function beep(good) {
  try {
    audio ||= new AudioContext()
    const osc = audio.createOscillator()
    const gain = audio.createGain()
    osc.frequency.value = good ? 880 : 220
    gain.gain.setValueAtTime(0.15, audio.currentTime)
    gain.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.35)
    osc.connect(gain).connect(audio.destination)
    osc.start()
    osc.stop(audio.currentTime + 0.35)
  } catch {
    // no sound available
  }
}

// Public face-recognition kiosk (/kiosk/<token>) for a tablet or PC with a camera at the
// gate / staff room. Faces are read in the browser; only the descriptor goes to the server.
export default function Kiosk() {
  const { token } = useParams()
  const video = useRef(null)
  const [info, setInfo] = useState(null)
  const [error, setError] = useState(null)
  const [phase, setPhase] = useState('loading') // loading | ready | blink | checking | result
  const [hint, setHint] = useState('Loading face recognition…')
  const [result, setResult] = useState(null)
  const [clock, setClock] = useState(() => new Date())

  // Kiosk details; asked again every minute so the office sees the kiosk as online.
  useEffect(() => {
    let stop = false
    const load = () => api.get(`/kiosk/${token}`).then(
      (d) => { if (!stop) setInfo(d) },
      (e) => { if (!stop && e.status && e.status < 500) setError(e.message) },
    )
    load()
    const timer = setInterval(load, 60_000)
    return () => { stop = true; clearInterval(timer) }
  }, [token])

  useEffect(() => {
    const timer = setInterval(() => setClock(new Date()), 1000)
    return () => clearInterval(timer)
  }, [])

  // Keep the screen on.
  useEffect(() => {
    let lock = null
    const grab = async () => { try { lock = await navigator.wakeLock?.request('screen') } catch { /* not supported */ } }
    grab()
    const again = () => document.visibilityState === 'visible' && grab()
    document.addEventListener('visibilitychange', again)
    return () => { document.removeEventListener('visibilitychange', again); lock?.release?.() }
  }, [])

  const ready = Boolean(info)
  const liveness = info?.liveness !== false

  useEffect(() => {
    if (!ready) return undefined
    let stream = null
    let faceapi = null
    let cancelled = false
    let timer = null
    const blink = blinkTracker()
    let samples = [] // { d, t, after } descriptors with eyes open; after = taken after the blink
    let lastFace = 0
    let pauseUntil = 0
    const idle = () => { setPhase('ready'); setHint('Look at the camera to mark attendance') }

    const tick = async () => {
      if (cancelled) return
      const now = performance.now()
      try {
        const v = video.current
        if (now < pauseUntil || !v || v.readyState < 2) return
        if (pauseUntil) { pauseUntil = 0; idle() }
        const face = await readFace(faceapi, v, { inputSize: 320 })
        if (cancelled) return
        if (!face || face.box.width < (v.videoWidth || 640) * MIN_FACE) {
          if (now - lastFace > 1200) {
            blink.reset()
            samples = []
            if (face) { setPhase('ready'); setHint('Come a little closer') } else idle()
          }
          return
        }
        lastFace = now
        const blinked = liveness ? blink.push(face.eyes, now) : true
        if (!liveness || blink.isOpen(face.eyes)) samples.push({ d: face.descriptor, t: now, after: blinked })
        samples = samples.filter((s) => now - s.t < 2500).slice(-6)
        if (!blinked) { setPhase('blink'); setHint('Please blink your eyes'); return }
        const fresh = samples.filter((s) => s.after)
        if (fresh.length < 2) { setPhase('checking'); setHint('Hold still…'); return }
        setPhase('checking')
        setHint('Checking…')
        let r
        try {
          r = await api.post(`/kiosk/${token}/punch`, { descriptor: averageDescriptor(fresh.slice(-3).map((s) => s.d)), live: true })
        } catch (e) {
          r = { ok: false, message: e.status ? e.message : 'No internet connection. Please try again in a moment.' }
        }
        if (cancelled) return
        setResult(r)
        setPhase('result')
        beep(r.ok)
        pauseUntil = performance.now() + RESULT_MS
        blink.reset()
        samples = []
      } catch (e) {
        console.error('[kiosk]', e)
      } finally {
        if (!cancelled) timer = setTimeout(tick, 120)
      }
    }

    ;(async () => {
      try {
        faceapi = await loadFace()
        if (cancelled) return
        setHint('Starting the camera…')
        stream = await startCamera(video.current)
        if (cancelled) return stopCamera(stream)
        idle()
        tick()
      } catch (e) {
        setError(e.message)
      }
    })()
    return () => { cancelled = true; clearTimeout(timer); stopCamera(stream) }
  }, [ready, liveness, token])

  const fullscreen = () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.())

  if (error) {
    return (
      <div className="kiosk">
        <div className="kiosk-center">
          <div className="kiosk-error"><TriangleAlert size={40} /><h1>Kiosk not available</h1><p>{error}</p></div>
        </div>
      </div>
    )
  }

  return (
    <div className="kiosk">
      <header className="kiosk-top">
        <div>
          <div className="kiosk-inst">{info?.institute || 'Attendance kiosk'}</div>
          <div className="kiosk-name"><ScanFace size={15} /> {info?.name || ''}{info?.location ? ` · ${info.location}` : ''}</div>
        </div>
        <div className="kiosk-clock">
          <strong>{clock.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}</strong>
          <span>{clock.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' })}</span>
        </div>
      </header>
      <div className="kiosk-center">
        <div className={`kiosk-cam phase-${phase}`}>
          <video ref={video} autoPlay muted playsInline />
          <div className="kiosk-oval" />
          {phase === 'result' && result && (
            <div className={`kiosk-result ${result.ok ? 'good' : 'bad'}`}>
              {result.ok ? <CircleCheck size={56} /> : <TriangleAlert size={56} />}
              {result.ok ? (
                <>
                  <h2>{greeting()}, {result.name.split(' ')[0]}</h2>
                  <div className="kiosk-big">{result.duplicate ? `Already marked at ${result.time}` : `${result.kind === 'out' ? 'Out' : 'In'} · ${result.time}`}</div>
                  <div className="kiosk-sub">{result.name}{result.sub ? ` · ${result.sub}` : ''}{!result.duplicate && result.kind === 'in' && result.late > 0 ? ` · Late by ${result.late} min` : ''}</div>
                </>
              ) : (
                <>
                  <h2>Try again</h2>
                  <div className="kiosk-sub">{result.message}</div>
                </>
              )}
            </div>
          )}
        </div>
      </div>
      <footer className="kiosk-foot">
        <div className={`kiosk-hint phase-${phase}`}>{hint}</div>
        <button type="button" className="kiosk-fs" onClick={fullscreen} aria-label="Full screen"><Maximize size={18} /></button>
      </footer>
    </div>
  )
}
