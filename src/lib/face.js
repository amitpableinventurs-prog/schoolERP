// Face recognition in the browser with face-api (MIT, runs on TensorFlow.js). The library
// and its model files (~7 MB, served from /face-models) load only on the pages that need
// them. Only the 128-number face descriptor is sent to the server, never the picture.

let loading = null
export function loadFace() {
  if (!loading) {
    loading = (async () => {
      const faceapi = await import('@vladmandic/face-api')
      await faceapi.tf.ready()
      const uri = '/face-models'
      await Promise.all([
        faceapi.nets.tinyFaceDetector.loadFromUri(uri),
        faceapi.nets.faceLandmark68Net.loadFromUri(uri),
        faceapi.nets.faceRecognitionNet.loadFromUri(uri),
      ])
      return faceapi
    })().catch((error) => {
      loading = null
      throw new Error(`Face recognition could not load (${error.message}). Check the internet connection and reload.`, { cause: error })
    })
  }
  return loading
}

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y)
// Eye aspect ratio: ~0.3 open, ~0.15 closed.
const eyeRatio = (e) => (dist(e[1], e[5]) + dist(e[2], e[4])) / (2 * dist(e[0], e[3]))

// The most prominent face in a video / image / canvas: box, score, descriptor, eye openness.
export async function readFace(faceapi, input, { inputSize = 320, minScore = 0.5 } = {}) {
  const det = await faceapi
    .detectSingleFace(input, new faceapi.TinyFaceDetectorOptions({ inputSize, scoreThreshold: minScore }))
    .withFaceLandmarks()
    .withFaceDescriptor()
  if (!det) return null
  const pts = det.landmarks.positions
  return {
    box: det.detection.box,
    score: det.detection.score,
    descriptor: Array.from(det.descriptor),
    eyes: (eyeRatio(pts.slice(36, 42)) + eyeRatio(pts.slice(42, 48))) / 2,
  }
}

// Liveness: a printed photo or a still screen does not blink. Eyes open → closed → open.
export function blinkTracker() {
  let open = 0
  let closedAt = 0
  let blinked = false
  return {
    push(eyes, t = performance.now()) {
      open = Math.max(open * 0.97, eyes)
      if (open < 0.2) return blinked
      if (eyes < open * 0.72) {
        if (!closedAt) closedAt = t
      } else if (closedAt && eyes > open * 0.85) {
        if (t - closedAt < 1500) blinked = true
        closedAt = 0
      }
      return blinked
    },
    isOpen: (eyes) => open >= 0.2 && eyes > open * 0.85,
    reset() {
      open = 0
      closedAt = 0
      blinked = false
    },
    get blinked() { return blinked },
  }
}

export async function startCamera(video, facingMode = 'user') {
  if (!window.isSecureContext) throw new Error('The camera only works on an https:// address (or localhost).')
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('This browser cannot use the camera.')
  let stream
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode, width: { ideal: 640 }, height: { ideal: 480 } }, audio: false })
  } catch (error) {
    throw new Error(error.name === 'NotAllowedError' ? 'Camera permission was denied. Allow the camera for this site in the browser settings and reload.' : `The camera could not start (${error.message}).`, { cause: error })
  }
  video.srcObject = stream
  video.muted = true
  video.playsInline = true
  await video.play()
  return stream
}

export const stopCamera = (stream) => stream?.getTracks().forEach((t) => t.stop())

export const averageDescriptor = (list) => list[0].map((_, i) => list.reduce((s, d) => s + d[i], 0) / list.length)

export const faceDistance = (a, b) => Math.sqrt(a.reduce((s, x, i) => s + (x - b[i]) ** 2, 0))

// An image file / URL → HTMLImageElement ready for readFace.
export function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('The photo could not be opened.'))
    img.src = src
  })
}
