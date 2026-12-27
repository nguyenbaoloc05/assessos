import { useEffect, useRef, useState } from 'react'
import { Camera, X, ZoomIn, ZoomOut } from 'lucide-react'

export function SheetLightbox({ src, title, onClose }: { src: string; title: string; onClose: () => void }) {
  const [zoom, setZoom] = useState(1)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" onClick={onClose}>
      <div className="modal-card" onClick={e => e.stopPropagation()}>
        <div className="card-head" style={{ marginBottom: 0 }}>
          <strong className="mono" style={{ fontSize: 13 }}>{title}</strong>
          <div className="toolbar-group">
            <button type="button" className="btn btn-icon" aria-label="Zoom out" onClick={() => setZoom(z => Math.max(0.75, +(z - 0.25).toFixed(2)))}>
              <ZoomOut size={15} />
            </button>
            <span className="mono" style={{ fontSize: 12, minWidth: 44, textAlign: 'center' }}>{Math.round(zoom * 100)}%</span>
            <button type="button" className="btn btn-icon" aria-label="Zoom in" onClick={() => setZoom(z => Math.min(2.5, +(z + 0.25).toFixed(2)))}>
              <ZoomIn size={15} />
            </button>
            <button type="button" className="btn btn-icon" aria-label="Close" onClick={onClose}>
              <X size={15} />
            </button>
          </div>
        </div>
        <div className="modal-stage">
          <img src={src} alt={title} style={{ width: `${zoom * 100}%`, maxHeight: zoom === 1 ? '74vh' : 'none' }} />
        </div>
      </div>
    </div>
  )
}

export function CameraModal({ onCapture, onClose }: { onCapture: (f: File) => void; onClose: () => void }) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let alive = true
    let stream: MediaStream | undefined
    navigator.mediaDevices
      .getUserMedia({ video: { facingMode: 'environment' } })
      .then(s => {
        stream = s
        if (!alive) s.getTracks().forEach(t => t.stop())
        else if (videoRef.current) videoRef.current.srcObject = s
      })
      .catch(() => {
        if (alive) setError('Cannot access camera. Grant permission or upload a JPG/PNG image.')
      })
    return () => {
      alive = false
      stream?.getTracks().forEach(t => t.stop())
    }
  }, [])

  function snap() {
    const v = videoRef.current
    if (!v) return
    const c = document.createElement('canvas')
    c.width = v.videoWidth
    c.height = v.videoHeight
    c.getContext('2d')?.drawImage(v, 0, 0)
    c.toBlob(
      b => {
        if (b) {
          onCapture(new File([b], 'camera.jpg', { type: 'image/jpeg' }))
          onClose()
        }
      },
      'image/jpeg',
      0.92,
    )
  }

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" onClick={onClose}>
      <div className="modal-card" style={{ maxWidth: 640 }} onClick={e => e.stopPropagation()}>
        <div className="card-head" style={{ marginBottom: 0 }}>
          <h3 className="card-title"><Camera size={15} /> Capture answer sheet</h3>
          <button type="button" className="btn btn-icon" aria-label="Close" onClick={onClose}><X size={15} /></button>
        </div>
        <div className="modal-stage">
          {error ? <p style={{ color: 'var(--wrong-fg)', padding: 16 }}>{error}</p> : <video ref={videoRef} autoPlay playsInline muted onLoadedData={() => setReady(true)} />}
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="button" className="btn btn-primary" disabled={!ready} onClick={snap}>
            <Camera size={14} /> Take photo
          </button>
        </div>
      </div>
    </div>
  )
}

export function ToastBar({ message, tone, onClose }: { message: string; tone: 'neutral' | 'success' | 'error'; onClose: () => void }) {
  useEffect(() => {
    if (!message) return
    const t = setTimeout(onClose, 4200)
    return () => clearTimeout(t)
  }, [message, onClose])

  if (!message) return null
  return (
    <div className={`toast ${tone}`} role="status">
      <span>{message}</span>
      <button type="button" onClick={onClose} aria-label="Dismiss">×</button>
    </div>
  )
}
