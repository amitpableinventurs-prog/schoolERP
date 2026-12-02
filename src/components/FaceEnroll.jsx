import { useEffect, useRef, useState } from 'react'
import { Camera, Image as ImageIcon, ScanFace, Upload } from 'lucide-react'
import { api } from '../lib/api.js'
import { fileUrl } from '../lib/files.js'
import { loadFace, loadImage, readFace, startCamera, stopCamera } from '../lib/face.js'
import { Modal, Segmented, useToast } from './ui.jsx'

const SAMPLES = 5
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

// Enrols a face for the face kiosk: 5 camera samples (head turned slightly between them),
// or one clear photo. Only the face descriptors are saved, not the pictures.
export default function FaceEnroll({ type, person, onClose, onSaved }) {
  const video = useRef(null)
  const faceapi = useRef(null)
  const fileInput = useRef(null)
  const stopRef = useRef(false)
  const [mode, setMode] = useState('camera')
  const [status, setStatus] = useState('Loading face recognition…')
  const [camReady, setCamReady] = useState(false)
  const [count, setCount] = useState(0)
  const [busy, setBusy] = useState(false)
  const [conflict, setConflict] = useState(null)
  const toast = useToast()

  useEffect(() => {
    if (mode !== 'camera') return undefined
    let stream = null
    let cancelled = false
    ;(async () => {
      try {
        faceapi.current = await loadFace()
        if (cancelled) return
        setStatus('Starting the camera…')
        stream = await startCamera(video.current)
        if (cancelled) return stopCamera(stream)
        setCamReady(true)
        setStatus(`Ask ${person.name.split(' ')[0]} to look at the camera in good light, then press Capture.`)
      } catch (e) {
        setStatus(e.message)
      }
    })()
    return () => { cancelled = true; stopRef.current = true; setCamReady(false); stopCamera(stream) }
  }, [mode, person.name])

  const save = async (descriptors, force = false) => {
    setBusy(true)
    try {
      await api.post(`/biometric/people/${type}/${person._id}/face`, { descriptors, force })
      toast(`Face enrolled for ${person.name}.`)
      onSaved()
    } catch (e) {
      if (e.status === 409) setConflict({ message: e.message, descriptors })
      else {
        toast(e.message, 'error')
        setStatus(e.message)
      }
    } finally {
      setBusy(false)
    }
  }

  const capture = async () => {
    setConflict(null)
    setBusy(true)
    stopRef.current = false
    setCount(0)
    const got = []
    const started = Date.now()
    while (got.length < SAMPLES && Date.now() - started < 20_000 && !stopRef.current) {
      const v = video.current
      const face = v && await readFace(faceapi.current, v, { inputSize: 416, minScore: 0.6 })
      if (face && face.score > 0.7 && face.box.width >= (v.videoWidth || 640) * 0.22) {
        got.push(face.descriptor)
        setCount(got.length)
        setStatus(got.length < SAMPLES ? `Sample ${got.length} of ${SAMPLES} - turn the head a little left / right` : 'Saving…')
        await wait(500)
      } else {
        setStatus(face ? 'Come a little closer to the camera' : 'No face seen - look straight at the camera')
        await wait(150)
      }
    }
    if (stopRef.current) return
    if (got.length < 3) {
      setBusy(false)
      setStatus('Could not get a clear face. Improve the light (face the window, not behind it) and try again.')
      return
    }
    await save(got)
  }

  const fromImage = async (src) => {
    setConflict(null)
    setBusy(true)
    setStatus('Reading the photo…')
    try {
      const fa = await loadFace()
      const face = await readFace(fa, await loadImage(src), { inputSize: 608, minScore: 0.5 })
      if (!face) {
        setStatus('No face found in this photo. Use a clear, front-facing photo with only this person in it.')
        setBusy(false)
        return
      }
      await save([face.descriptor])
    } catch (e) {
      setStatus(e.message)
      setBusy(false)
    }
  }

  const pickFile = (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (file) fromImage(URL.createObjectURL(file))
  }

  return (
    <Modal title={`Enrol face - ${person.name}`} onClose={onClose} footer={<>
      <button className="btn" onClick={onClose}>Close</button>
      {conflict && <button className="btn btn-primary" disabled={busy} onClick={() => save(conflict.descriptors, true)}>Save anyway</button>}
      {mode === 'camera' && !conflict && <button className="btn btn-primary" disabled={!camReady || busy} onClick={capture}><Camera size={15} /> {busy ? `Capturing ${count}/${SAMPLES}…` : 'Capture'}</button>}
    </>}>
      <div className="stack">
        <Segmented value={mode} onChange={(m) => { setMode(m); setConflict(null); setStatus(m === 'camera' ? 'Loading face recognition…' : 'Choose a clear, front-facing photo.') }} options={[{ value: 'camera', label: 'Camera' }, { value: 'photo', label: 'Photo' }]} />
        {mode === 'camera' ? (
          <div className="enroll-cam">
            <video ref={video} autoPlay muted playsInline />
            <div className="kiosk-oval" />
            {count > 0 && <div className="enroll-count"><ScanFace size={14} /> {count}/{SAMPLES}</div>}
          </div>
        ) : (
          <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
            <button className="btn" disabled={busy} onClick={() => fileInput.current?.click()}><Upload size={15} /> Choose photo</button>
            {person.photo && <button className="btn" disabled={busy} onClick={() => fromImage(fileUrl(person.photo))}><ImageIcon size={15} /> Use profile photo</button>}
            <input ref={fileInput} type="file" accept="image/*" hidden onChange={pickFile} />
          </div>
        )}
        {conflict ? <div className="alert alert-error">{conflict.message}</div> : <p className="small text-2" style={{ margin: 0 }}>{status}</p>}
        <p className="small muted" style={{ margin: 0 }}>Only a face template (128 numbers) is stored, not the photo. Five camera samples recognise better than one photo.</p>
      </div>
    </Modal>
  )
}
