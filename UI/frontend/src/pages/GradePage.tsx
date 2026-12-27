import { useEffect, useRef, useState } from 'react'
import type { ChangeEvent } from 'react'
import {
  Camera,
  Check,
  CloudUpload,
  FileSpreadsheet,
  Images,
  ListChecks,
  Loader2,
  Play,
  Printer,
  RotateCcw,
  Save,
  Timer,
  Trophy,
  X,
} from 'lucide-react'
import {
  NO_EXAM_CODE,
  api,
  classifyOmr,
  courses,
  downloadWorkbook,
  errorText,
  examLabel,
  formatScore,
  isSupabaseConfigured,
  jsonRequest,
  newBatchId,
  paperPath,
  sampleId,
  samplePublicUrl,
  sampleStoragePath,
  uploadSheetToStorage,
  type Assessment,
  type CorrectionEntry,
  type GradeResponse,
  type GradeResult,
} from '../api'
import { CameraModal, SheetLightbox } from '../components/Overlays'

type Props = {
  exam: Assessment
  catalog: Assessment[]
  onSelectExam: (id: string) => void
  onNotify: (msg: string, tone?: 'neutral' | 'success' | 'error') => void
}

type Filter = 'all' | 'incorrect' | 'uncertain'
const nowMs = () => performance.now()

export default function GradePage({ exam, catalog, onSelectExam, onNotify }: Props) {
  const sId = sampleId(exam)
  const course = sId ? courses[sId] : undefined
  const codes = Object.keys(exam.keys)
  const [code, setCode] = useState(codes[0] ?? NO_EXAM_CODE)
  const [answerCode, setAnswerCode] = useState(codes[0] ?? NO_EXAM_CODE)
  const group = course?.data.students.filter(s => s.code === answerCode) ?? []
  const [paperId, setPaperId] = useState(group[0]?.id ?? '')

  const [upload, setUpload] = useState<{ file: File; url: string } | null>(null)
  const [aligned, setAligned] = useState(false)
  const [cameraOpen, setCameraOpen] = useState(false)
  const [zoomOpen, setZoomOpen] = useState(false)

  const [busy, setBusy] = useState(false)
  const [graded, setGraded] = useState<GradeResult | null>(null)
  const [annotatedSrc, setAnnotatedSrc] = useState('')
  const [elapsed, setElapsed] = useState<number | null>(null)
  const [saved, setSaved] = useState(false)
  const [filter, setFilter] = useState<Filter>('all')

  const [corrections, setCorrections] = useState<Record<string, CorrectionEntry>>({})
  const [reviewedQs, setReviewedQs] = useState<number[]>([])
  const [editingQ, setEditingQ] = useState<number | null>(null)

  const fileInput = useRef<HTMLInputElement>(null)
  const batchToken = useRef(newBatchId())
  const abortRef = useRef<AbortController | null>(null)

  useEffect(() => () => {
    abortRef.current?.abort()
    if (upload) URL.revokeObjectURL(upload.url)
  }, [upload])

  const activePaper = group.find(p => p.id === paperId) ?? group[0]
  const key = exam.keys[answerCode] ?? exam.keys[codes[0]] ?? []
  const sampleRoute = activePaper && sId ? `${exam.id}/phieu/${paperPath(sId, activePaper)}` : ''
  const rawSrc = upload?.url ?? (sampleRoute ? samplePublicUrl(sampleRoute) : `/form${exam.size}.png`)

  const originalKeys =
    course &&
    codes.length === Object.keys(course.data.keys).length &&
    codes.every(c => exam.keys[c]?.join('') === (course.data.keys as Record<string, string[]>)[c]?.join(''))

  const sampleFallback: GradeResult | null =
    !upload && activePaper && originalKeys && exam.id !== 'machine-learning'
      ? {
          max_score: exam.max_score,
          correct: activePaper.correct,
          final_score: (activePaper.correct * exam.max_score) / exam.size,
          items: key.map((k, i) => ({
            question: i + 1,
            answer: activePaper.answers[i],
            correct_answer: k,
            status: 'VALID',
            points: activePaper.answers[i] === k ? exam.max_score / exam.size : 0,
          })),
        }
      : null

  const result = graded ?? sampleFallback
  const displaySrc =
    annotatedSrc ||
    (!upload && exam.id === 'graphic' && exam.max_score === 10 && activePaper && originalKeys
      ? samplePublicUrl(`graphic/da_cham/${activePaper.id}.webp`)
      : rawSrc)
  const sheetName = upload?.file.name ?? (activePaper ? `${activePaper.id}.png` : `form${exam.size}.png`)

  function resetRun() {
    setGraded(null)
    setAnnotatedSrc('')
    setElapsed(null)
    setSaved(false)
    setCorrections({})
    setReviewedQs([])
    setEditingQ(null)
    setFilter('all')
    batchToken.current = newBatchId()
  }

  function pickFile(f: File) {
    if (!['image/jpeg', 'image/png'].includes(f.type) || f.size > 10 * 1024 * 1024) {
      onNotify('Choose a JPG or PNG image up to 10 MB.', 'error')
      return
    }
    if (upload) URL.revokeObjectURL(upload.url)
    setUpload({ file: f, url: URL.createObjectURL(f) })
    setAligned(false)
    resetRun()
  }

  function switchSize(size: number) {
    if (exam.size === size) return
    const next = catalog.find(x => x.size === size && x.course === exam.course) ?? catalog.find(x => x.size === size)
    if (next) onSelectExam(next.id)
  }

  async function runGrade(opts?: { save?: boolean; nextCorrections?: Record<string, CorrectionEntry> }) {
    if (busy) return
    const save = Boolean(opts?.save)
    const activeCorr = opts?.nextCorrections ?? corrections
    setBusy(true)
    abortRef.current?.abort()
    const ctrl = new AbortController()
    abortRef.current = ctrl

    try {
      const form = new FormData()
      form.append('answers', JSON.stringify(key))
      form.append('exam_code', code)
      form.append('form_size', String(exam.size))
      form.append('confirmed_form20', 'true')
      form.append('already_aligned', String(upload ? aligned : Boolean(activePaper)))
      form.append('include_preview', 'true')
      form.append('max_score', String(exam.max_score))

      if (Object.keys(activeCorr).length > 0 && !save) {
        form.append('corrections', JSON.stringify(activeCorr))
      }

      if (upload) {
        if (isSupabaseConfigured) {
          const prefix = save ? `originals/${batchToken.current}` : `trials/${newBatchId()}`
          const sp = await uploadSheetToStorage(upload.file, prefix)
          form.append('storage_path', sp)
          form.append('filename', upload.file.name)
        } else {
          form.append('file', upload.file)
        }
      } else if (sampleRoute) {
        form.append('storage_path', sampleStoragePath(sampleRoute))
        form.append('filename', sheetName)
      } else {
        const blob = await (await fetch(rawSrc, { signal: ctrl.signal })).blob()
        form.append('file', new File([blob], sheetName, { type: 'image/png' }))
      }

      const t0 = nowMs()
      let data: GradeResponse
      if (save) {
        await api('batches', {
          ...jsonRequest('POST', {
            id: batchToken.current,
            exam_id: exam.id,
            revision: exam.revision,
            name: `Single · ${sheetName}`,
            papers: [{ path: sheetName, code, answer_code: answerCode }],
          }),
          signal: ctrl.signal,
        })
        form.append('path', sheetName)
        data = await api<GradeResponse>(`batches/${batchToken.current}/grade`, {
          method: 'POST',
          body: form,
          signal: ctrl.signal,
        })
        setSaved(true)
      } else {
        data = await api<GradeResponse>('sheets/grade', { method: 'POST', body: form, signal: ctrl.signal })
      }

      setGraded(data.grade)
      if (data.annotated_sheet) setAnnotatedSrc(data.annotated_sheet)
      setReviewedQs(data.reviewed_questions ?? [])
      setElapsed((nowMs() - t0) / 1000)
      if (save) onNotify('Saved to Supabase History.', 'success')
      else if (opts?.nextCorrections) onNotify(`Manual review updated (${Object.keys(activeCorr).length} 'R').`, 'success')
    } catch (e) {
      if (!ctrl.signal.aborted) onNotify(errorText(e), 'error')
    } finally {
      if (!ctrl.signal.aborted) setBusy(false)
    }
  }

  function applyManualReview(qNo: number, status: 'VALID' | 'BLANK' | 'MULTIPLE' | 'RESET', choice?: string) {
    const next = { ...corrections }
    if (status === 'RESET') {
      delete next[String(qNo)]
    } else {
      next[String(qNo)] = {
        answer: status === 'VALID' ? choice ?? null : null,
        status,
        reason: 'Instructor manual review',
      }
    }
    setCorrections(next)
    setEditingQ(null)
    void runGrade({ nextCorrections: next })
  }

  async function exportSingle() {
    if (!result) return
    const rows: (string | number | null)[][] = [
      [exam.course, 'Code', code, 'Score', result.final_score, 'Max', result.max_score],
      ['Question', 'Detected', 'Answer Key', 'Status', 'Reviewed', 'Points'],
      ...result.items.map(it => [
        it.question,
        it.answer ?? '',
        it.correct_answer,
        it.status,
        reviewedQs.includes(it.question) ? 'R' : '',
        it.points,
      ]),
    ]
    await downloadWorkbook(`AssessOS-${code}-${sheetName.replace(/\.\w+$/, '')}.xlsx`, 'Result', rows)
    onNotify('Exported Excel report.', 'success')
  }

  const counts = { valid: 0, wrong: 0, uncertain: 0, blank: 0 }
  result?.items.forEach(it => counts[classifyOmr(it.status, it.points)]++)
  const wrongTotal = counts.wrong + counts.uncertain + counts.blank

  return (
    <>
      <input
        hidden
        ref={fileInput}
        type="file"
        accept="image/jpeg,image/png"
        onChange={(e: ChangeEvent<HTMLInputElement>) => {
          const f = e.target.files?.[0]
          if (f) pickFile(f)
          e.target.value = ''
        }}
      />

      {/* 1. Compact Single-Line Control Bar */}
      <section className="toolbar" aria-label="Grading controls">
        <div className="toolbar-group">
          <div className="segmented" role="group" aria-label="Sheet size">
            {[20, 40].map(n => (
              <button key={n} type="button" aria-pressed={exam.size === n} onClick={() => switchSize(n)}>
                <span className="mono">{n}Q</span>
              </button>
            ))}
          </div>

          <span className="divider" />

          <label className="field-inline">
            Course
            <select value={exam.id} disabled={busy} onChange={e => onSelectExam(e.target.value)}>
              {catalog.map(c => (
                <option key={c.id} value={c.id}>{examLabel(c)}</option>
              ))}
            </select>
          </label>

          <label className="field-inline">
            Code
            <select
              value={code}
              disabled={busy}
              onChange={e => {
                const c = e.target.value
                setCode(c)
                if (c !== NO_EXAM_CODE || exam.keys[c]) setAnswerCode(c)
                resetRun()
              }}
            >
              {[...codes, ...(codes.includes(NO_EXAM_CODE) ? [] : [NO_EXAM_CODE])].map(c => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
          </label>

          {upload ? (
            <span className="chip" title={upload.file.name}>
              <span className="mono">{upload.file.name}</span>
              <button type="button" aria-label="Clear file" onClick={() => { setUpload(null); resetRun() }}>
                <X size={13} />
              </button>
            </span>
          ) : (
            group.length > 0 && (
              <label className="field-inline">
                Sample
                <select
                  value={activePaper?.id ?? ''}
                  disabled={busy}
                  onChange={e => {
                    setPaperId(e.target.value)
                    resetRun()
                  }}
                >
                  {group.map(p => (
                    <option key={p.id} value={p.id}>{p.id}</option>
                  ))}
                </select>
              </label>
            )
          )}
        </div>

        <div className="toolbar-group">
          {upload && (
            <label className="checkline" title="Check if image is already perspective-warped to 1200x1700">
              <input type="checkbox" checked={aligned} onChange={e => setAligned(e.target.checked)} />
              Aligned
            </label>
          )}
          <button type="button" className="btn" disabled={busy} onClick={() => fileInput.current?.click()}>
            <CloudUpload size={14} /> Upload
          </button>
          <button type="button" className="btn" disabled={busy} onClick={() => setCameraOpen(true)}>
            <Camera size={14} /> Camera
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || (!upload && !activePaper)}
            onClick={() => void runGrade()}
          >
            {busy ? <Loader2 size={14} className="spin" /> : <Play size={14} />}
            {busy ? 'Grading…' : 'Grade'}
          </button>
        </div>
      </section>

      {/* 2. Two-Column Focal Workspace */}
      <div className="focal-grid">
        <section className="card">
          <div className="card-head">
            <h2 className="card-title"><Images size={15} /> Sheet preview</h2>
            <span className="pill pill-blank mono">{upload ? 'Upload' : 'Sample'} · {sheetName}</span>
          </div>

          <div className="sheet-box" onClick={() => setZoomOpen(true)} title="Click to inspect full resolution">
            {busy && (
              <div className="sheet-busy">
                <Loader2 size={24} className="spin" style={{ color: 'var(--accent)' }} />
                <span>Running OpenCV OMR pipeline…</span>
              </div>
            )}
            <img src={displaySrc} alt={sheetName} />
          </div>

          <div className="sheet-foot">
            <span><strong>{exam.course}</strong> · Form{exam.size} · <span className="mono">{code}</span></span>
            <span className="mono">Click image to zoom</span>
          </div>
        </section>

        <div className="result-stack">
          <section className="card">
            <div className="score-row">
              <div>
                <h2 className="card-title" style={{ marginBottom: 6 }}><Trophy size={15} /> Grading result</h2>
                <div className="mono">
                  <span className="score-num">{result ? formatScore(result.final_score) : '—'}</span>
                  <span className="score-max">/ {result?.max_score ?? exam.max_score}</span>
                </div>
                <div className="toolbar-group" style={{ marginTop: 6 }}>
                  <span className="mono" style={{ fontWeight: 600 }}>
                    {result ? `${result.correct}/${exam.size} correct` : 'Ready to grade'}
                  </span>
                  {elapsed !== null && (
                    <span className="pill pill-info mono"><Timer size={11} /> {elapsed.toFixed(2)}s</span>
                  )}
                  {reviewedQs.length > 0 && (
                    <span className="pill pill-info mono">Reviewed: {reviewedQs.length} (R)</span>
                  )}
                </div>
              </div>

              <div className="toolbar-group">
                <button type="button" className="btn" disabled={!result} onClick={() => void exportSingle()}>
                  <FileSpreadsheet size={14} /> Excel
                </button>
                <button type="button" className="btn" disabled={!result} onClick={() => window.print()}>
                  <Printer size={14} /> Print
                </button>
                <button
                  type="button"
                  className={saved ? 'btn' : 'btn btn-soft'}
                  disabled={busy || (!upload && !activePaper) || saved}
                  onClick={() => void runGrade({ save: true })}
                >
                  {saved ? <Check size={14} /> : <Save size={14} />}
                  {saved ? 'Saved' : 'Save'}
                </button>
              </div>
            </div>

            {result && (
              <div className="pill-strip">
                <span className="pill pill-valid mono">Valid: {counts.valid}</span>
                <span className="pill pill-wrong mono">Wrong / Mult: {counts.wrong}</span>
                <span className="pill pill-uncertain mono">Uncertain: {counts.uncertain}</span>
                <span className="pill pill-blank mono">Blank: {counts.blank}</span>
              </div>
            )}
          </section>

          <section className="card">
            <div className="card-head">
              <h2 className="card-title"><ListChecks size={15} /> Answer review</h2>
              <div className="segmented" role="group" aria-label="Filter questions">
                <button type="button" aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>
                  All <span className="mono">({exam.size})</span>
                </button>
                <button type="button" aria-pressed={filter === 'incorrect'} onClick={() => setFilter('incorrect')}>
                  Incorrect <span className="mono">({wrongTotal})</span>
                </button>
                <button type="button" aria-pressed={filter === 'uncertain'} onClick={() => setFilter('uncertain')}>
                  Uncertain <span className="mono">({counts.uncertain})</span>
                </button>
              </div>
            </div>

            <div className="matrix">
              {key.map((k, idx) => {
                const qNo = idx + 1
                const item = result?.items[idx]
                const state = item ? classifyOmr(item.status, item.points) : null
                if (filter === 'incorrect' && (!item || item.points > 0)) return null
                if (filter === 'uncertain' && state !== 'uncertain') return null

                const val = !item
                  ? k
                  : state === 'blank'
                    ? '—'
                    : item.status === 'MULTIPLE'
                      ? '×2'
                      : item.answer ?? '?'
                const isRev = reviewedQs.includes(qNo)

                return (
                  <button
                    key={qNo}
                    type="button"
                    className={`cell ${state ? `state-${state}` : ''} ${editingQ === qNo ? 'editing' : ''}`}
                    title={item ? `Q${qNo}: ${item.answer ?? '—'} (Key ${k} · ${item.status}) — Click to review` : `Q${qNo}: Key ${k}`}
                    onClick={() => setEditingQ(editingQ === qNo ? null : qNo)}
                  >
                    {isRev && <span className="cell-r">R</span>}
                    <span className="cell-q">{String(qNo).padStart(2, '0')}</span>
                    <span className="cell-v">{val}</span>
                    {item && state !== 'valid' && <span className="cell-sub">Key {k}</span>}
                  </button>
                )
              })}
            </div>

            {editingQ !== null && (
              <div className="review-bar">
                <span className="mono" style={{ fontSize: 12, fontWeight: 600, color: 'var(--accent)' }}>
                  Manual review Q{String(editingQ).padStart(2, '0')} (Key {key[editingQ - 1]}) → marks 'R':
                </span>
                <div className="toolbar-group">
                  {(['A', 'B', 'C', 'D'] as const).map(ch => (
                    <button key={ch} type="button" className="btn mono" disabled={busy} onClick={() => applyManualReview(editingQ, 'VALID', ch)}>
                      {ch}
                    </button>
                  ))}
                  <button type="button" className="btn" disabled={busy} onClick={() => applyManualReview(editingQ, 'BLANK')}>Blank</button>
                  <button type="button" className="btn" disabled={busy} onClick={() => applyManualReview(editingQ, 'MULTIPLE')}>Mult</button>
                  {corrections[String(editingQ)] && (
                    <button type="button" className="btn" disabled={busy} onClick={() => applyManualReview(editingQ, 'RESET')}>
                      <RotateCcw size={12} /> Reset
                    </button>
                  )}
                  <button type="button" className="btn btn-icon" onClick={() => setEditingQ(null)}><X size={13} /></button>
                </div>
              </div>
            )}

            <div className="sheet-foot" style={{ marginTop: 12 }}>
              <span className="muted">Click any question cell to apply manual review ('R') and re-render sheet live.</span>
              <span className="mono">L=0.08 · H=0.30 · M=0.15</span>
            </div>
          </section>
        </div>
      </div>

      {zoomOpen && <SheetLightbox src={displaySrc} title={sheetName} onClose={() => setZoomOpen(false)} />}
      {cameraOpen && <CameraModal onCapture={pickFile} onClose={() => setCameraOpen(false)} />}
    </>
  )
}
