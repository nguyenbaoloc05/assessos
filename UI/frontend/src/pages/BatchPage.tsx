import { useEffect, useRef, useState } from 'react'
import { Eye, FileSpreadsheet, Files, FolderOpen, Library, Loader2, Play, RotateCcw, Square, Trash2 } from 'lucide-react'
import {
  NO_EXAM_CODE,
  api,
  batchName,
  courseForPath,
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
  type BatchDetail,
  type GradeResponse,
} from '../api'
import { SheetLightbox } from '../components/Overlays'

type Row = {
  path: string
  code: string
  answerCode: string
  file?: File
  url?: string
  storagePath?: string
  selected: boolean
  status: string
  score?: number | null
  correct?: number | null
  error?: string | null
  preview?: string
}

type Props = {
  exam: Assessment
  catalog: Assessment[]
  resume?: BatchDetail
  onSelectExam: (id: string) => void
  onOpenHistory: (batchId: string) => void
  onResetResume: () => void
  onNotify: (msg: string, tone?: 'neutral' | 'success' | 'error') => void
}

const relPath = (f: File) => f.webkitRelativePath || f.name

export default function BatchPage({ exam, catalog, resume, onSelectExam, onOpenHistory, onResetResume, onNotify }: Props) {
  const sId = sampleId(exam)
  const codes = Object.keys(exam.keys)
  const library = sId
    ? courses[sId].data.students.map(p => {
        const route = `${sId}/phieu/${paperPath(sId, p)}`
        return { code: p.code, path: paperPath(sId, p), url: samplePublicUrl(route), storagePath: sampleStoragePath(route) }
      })
    : []

  const [batchId, setBatchId] = useState(resume?.id ?? '')
  const tokenRef = useRef(resume?.id ?? newBatchId())
  const [name, setName] = useState(resume?.name ?? batchName)
  const [aligned, setAligned] = useState(false)
  const [busy, setBusy] = useState(false)
  const [view, setView] = useState<{ title: string; src: string } | null>(null)
  const [rows, setRows] = useState<Row[]>(() =>
    resume
      ? resume.papers.map(p => ({ ...p, answerCode: p.answer_code, selected: p.status !== 'graded' }))
      : [],
  )

  const abortRef = useRef<AbortController | null>(null)
  const folderRef = useRef<HTMLInputElement>(null)
  const filesRef = useRef<HTMLInputElement>(null)

  useEffect(() => () => abortRef.current?.abort(), [])

  function inferCode(path: string, filename: string): string {
    const parent = path.split('/').at(-2) ?? ''
    if (codes.includes(parent)) return parent
    const match = library.find(p => p.path.split('/').at(-1)?.toLowerCase() === filename.toLowerCase())
    if (match && codes.includes(match.code)) return match.code
    return codes.length === 1 ? codes[0] : ''
  }

  function addFiles(list: File[]) {
    const imgs = list.filter(f => /\.(png|jpe?g)$/i.test(f.name))
    if (!imgs.length) return onNotify('Choose JPG or PNG images.', 'error')

    if (batchId) {
      let matched = 0
      setRows(old =>
        old.map(r => {
          if (r.status === 'graded') return r
          const f = imgs.find(i => relPath(i) === r.path) ?? imgs.find(i => i.name === r.path.split('/').at(-1))
          if (f) {
            matched++
            return { ...r, file: f, selected: true }
          }
          return r
        }),
      )
      return onNotify(`Matched ${matched} remaining sheet(s).`, 'success')
    }

    const detected = new Set(imgs.map(f => courseForPath(relPath(f))).filter(Boolean))
    if (sId && detected.size === 1 && !rows.length) {
      const [other] = detected
      if (other && other !== sId) onSelectExam(other)
    }

    const existing = new Set(rows.map(r => r.path))
    const added: Row[] = []
    for (const f of imgs) {
      const path = relPath(f)
      if (existing.has(path)) continue
      existing.add(path)
      const c = inferCode(path, f.name)
      added.push({ file: f, path, code: c, answerCode: c === NO_EXAM_CODE ? codes[0] : c, selected: true, status: 'pending' })
    }
    setRows(old => [...old, ...added])
    onNotify(`Added ${added.length} sheet(s).`, 'success')
  }

  function loadSamples() {
    if (!library.length) return onNotify('No built-in sample library for this custom exam.', 'neutral')
    const byPath = new Map(library.map(p => [p.path, p]))
    if (batchId) {
      setRows(old => old.map(r => ({ ...r, url: byPath.get(r.path)?.url ?? r.url, storagePath: byPath.get(r.path)?.storagePath ?? r.storagePath })))
      return onNotify('Attached sample storage paths.', 'success')
    }
    const existing = new Set(rows.map(r => r.path))
    const added: Row[] = library
      .filter(p => !existing.has(p.path))
      .map(p => ({ ...p, answerCode: codes.includes(p.code) ? p.code : codes[0], selected: true, status: 'pending' }))
    setRows(old => [...old, ...added])
    onNotify(`Loaded ${added.length} sample sheets.`, 'success')
  }

  function patchRow(path: string, patch: Partial<Row>) {
    setRows(old => old.map(r => (r.path === path ? { ...r, ...patch } : r)))
  }

  const pending = rows.filter(r => r.selected && r.status !== 'graded')
  const gradedCount = rows.filter(r => r.status === 'graded').length
  const pct = rows.length ? Math.round((gradedCount / rows.length) * 100) : 0

  async function runBatch() {
    if (busy || !pending.length) return
    if (!name.trim() || pending.some(r => !r.code || !Object.hasOwn(exam.keys, r.answerCode))) {
      return onNotify('Enter a batch name and assign a valid exam code to every selected sheet.', 'error')
    }
    if (pending.some(r => !r.file && !r.storagePath && !r.url)) {
      return onNotify('Attach image files or sample library before grading.', 'error')
    }

    const ctrl = new AbortController()
    abortRef.current = ctrl
    setBusy(true)
    try {
      let id = batchId
      if (!id) {
        const res = await api<{ id: string }>('batches', {
          ...jsonRequest('POST', {
            id: tokenRef.current,
            exam_id: exam.id,
            revision: exam.revision,
            name: name.trim(),
            papers: pending.map(r => ({ path: r.path, code: r.code, answer_code: r.answerCode })),
          }),
          signal: ctrl.signal,
        })
        id = res.id
        setBatchId(id)
        setRows(pending)
      }

      for (const r of pending) {
        if (ctrl.signal.aborted) break
        patchRow(r.path, { status: 'grading', error: null })
        try {
          const body = new FormData()
          body.append('path', r.path)
          body.append('already_aligned', String(r.file ? aligned : true))
          if (r.file) {
            if (isSupabaseConfigured) {
              body.append('storage_path', await uploadSheetToStorage(r.file, `originals/${id}`))
            } else {
              body.append('file', r.file)
            }
          } else if (r.storagePath) {
            body.append('storage_path', r.storagePath)
          } else {
            const blob = await (await fetch(r.url!, { signal: ctrl.signal })).blob()
            body.append('file', new File([blob], r.path.split('/').at(-1) ?? 'sheet.png'))
          }
          const data = await api<GradeResponse>(`batches/${id}/grade`, { method: 'POST', body, signal: ctrl.signal })
          patchRow(r.path, {
            status: 'graded',
            score: data.grade.final_score,
            correct: data.grade.correct,
            preview: data.annotated_sheet,
          })
        } catch (e) {
          patchRow(r.path, { status: ctrl.signal.aborted ? 'pending' : 'error', error: ctrl.signal.aborted ? null : errorText(e) })
        }
      }
      if (!ctrl.signal.aborted) onNotify('Batch grading finished.', 'success')
    } catch (e) {
      if (!ctrl.signal.aborted) onNotify(errorText(e), 'error')
    } finally {
      abortRef.current = null
      setBusy(false)
    }
  }

  async function inspectRow(r: Row) {
    if (r.preview) return setView({ title: r.path, src: r.preview })
    if (!batchId) return
    try {
      const data = await api<GradeResponse>(`batches/${batchId}/paper?path=${encodeURIComponent(r.path)}`)
      if (data.annotated_sheet) setView({ title: r.path, src: data.annotated_sheet })
    } catch (e) {
      onNotify(errorText(e), 'error')
    }
  }

  async function exportBatch() {
    const out: (string | number | null)[][] = [
      ['Sheet', 'Code', 'Key', 'Status', 'Correct', 'Questions', 'Score', 'Max'],
      ...rows.map(r => [r.path, r.code, r.answerCode, r.status, r.correct ?? '', exam.size, r.score ?? '', exam.max_score]),
    ]
    await downloadWorkbook(`${name.replace(/[^A-Za-z0-9_-]+/g, '_')}.xlsx`, 'Batch', out)
    onNotify('Exported batch Excel.', 'success')
  }

  function startFresh() {
    onResetResume()
    setBatchId('')
    tokenRef.current = newBatchId()
    setName(batchName())
    setRows([])
  }

  return (
    <>
      <input hidden ref={filesRef} type="file" multiple accept="image/jpeg,image/png" onChange={e => { addFiles(Array.from(e.target.files ?? [])); e.target.value = '' }} />
      <input
        hidden
        ref={folderRef}
        type="file"
        multiple
        {...({ webkitdirectory: '' } as Record<string, string>)}
        onChange={e => { addFiles(Array.from(e.target.files ?? [])); e.target.value = '' }}
      />

      <section className="toolbar">
        <div className="toolbar-group">
          <label className="field-inline">
            Course
            <select value={exam.id} disabled={busy || Boolean(batchId)} onChange={e => onSelectExam(e.target.value)}>
              {catalog.map(c => (
                <option key={c.id} value={c.id}>{examLabel(c)}</option>
              ))}
            </select>
          </label>
          <input type="text" value={name} disabled={busy || Boolean(batchId)} onChange={e => setName(e.target.value)} style={{ width: 220 }} placeholder="Batch name" />
          <label className="checkline">
            <input type="checkbox" checked={aligned} onChange={e => setAligned(e.target.checked)} />
            Aligned
          </label>
        </div>

        <div className="toolbar-group">
          <button type="button" className="btn" disabled={busy} onClick={() => folderRef.current?.click()}><FolderOpen size={14} /> Folder</button>
          <button type="button" className="btn" disabled={busy} onClick={() => filesRef.current?.click()}><Files size={14} /> Files</button>
          {library.length > 0 && (
            <button type="button" className="btn" disabled={busy} onClick={loadSamples}><Library size={14} /> Samples ({library.length})</button>
          )}
          {busy ? (
            <button type="button" className="btn btn-danger" onClick={() => abortRef.current?.abort()}><Square size={13} /> Stop</button>
          ) : (
            <button type="button" className="btn btn-primary" disabled={!pending.length} onClick={() => void runBatch()}>
              <Play size={14} /> Grade ({pending.length})
            </button>
          )}
        </div>
      </section>

      <section className="card">
        <div className="card-head">
          <h2 className="card-title">
            Sheets queue <span className="pill pill-info mono">{gradedCount}/{rows.length} graded</span>
          </h2>
          <div className="toolbar-group">
            {gradedCount > 0 && (
              <button type="button" className="btn" onClick={() => void exportBatch()}><FileSpreadsheet size={14} /> Excel</button>
            )}
            {batchId && (
              <button type="button" className="btn btn-soft" onClick={() => onOpenHistory(batchId)}>Open in History</button>
            )}
            {rows.length > 0 && !busy && (
              <button type="button" className="btn" onClick={startFresh}><RotateCcw size={13} /> New batch</button>
            )}
          </div>
        </div>

        {rows.length > 0 && (
          <div className="progress-track"><div className="progress-fill" style={{ width: `${pct}%` }} /></div>
        )}

        {rows.length === 0 ? (
          <p className="muted" style={{ padding: '26px 0', textAlign: 'center' }}>
            Import a folder, select multiple JPG/PNG sheets, or load the built-in sample library to start batch grading.
          </p>
        ) : (
          <div className="table-wrap">
            <table className="tbl">
              <thead>
                <tr>
                  <th style={{ width: 32 }}>#</th>
                  <th>Sheet</th>
                  <th>Code</th>
                  <th>Status</th>
                  <th>Score</th>
                  <th style={{ width: 90 }}>Action</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={r.path}>
                    <td className="mono muted">{i + 1}</td>
                    <td className="mono">{r.path}</td>
                    <td>
                      <select
                        value={r.code}
                        disabled={busy || Boolean(batchId)}
                        onChange={e => {
                          const c = e.target.value
                          patchRow(r.path, { code: c, answerCode: c === NO_EXAM_CODE ? codes[0] : c })
                        }}
                      >
                        <option value="">Select…</option>
                        {[...codes, ...(codes.includes(NO_EXAM_CODE) ? [] : [NO_EXAM_CODE])].map(c => (
                          <option key={c} value={c}>{c}</option>
                        ))}
                      </select>
                    </td>
                    <td>
                      {r.status === 'grading' ? (
                        <span className="pill pill-info"><Loader2 size={11} className="spin" /> Grading</span>
                      ) : r.status === 'graded' ? (
                        <span className="pill pill-valid">Graded</span>
                      ) : r.status === 'error' ? (
                        <span className="pill pill-wrong" title={r.error ?? ''}>Error</span>
                      ) : (
                        <span className="pill pill-blank">Pending</span>
                      )}
                      {r.error && <div className="muted" style={{ fontSize: 11, marginTop: 2 }}>{r.error}</div>}
                    </td>
                    <td className="mono" style={{ fontWeight: 600 }}>
                      {r.score != null ? `${formatScore(r.score)} / ${exam.max_score} (${r.correct}/${exam.size})` : '—'}
                    </td>
                    <td>
                      {r.status === 'graded' ? (
                        <button type="button" className="btn btn-icon" title="Inspect graded sheet" onClick={() => void inspectRow(r)}>
                          <Eye size={14} />
                        </button>
                      ) : !batchId ? (
                        <button type="button" className="btn btn-icon" title="Remove" disabled={busy} onClick={() => setRows(old => old.filter(x => x.path !== r.path))}>
                          <Trash2 size={14} />
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {view && <SheetLightbox src={view.src} title={view.title} onClose={() => setView(null)} />}
    </>
  )
}
