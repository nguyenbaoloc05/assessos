import { useEffect, useState } from 'react'
import { ArrowLeft, Eye, FileSpreadsheet, Play, RotateCcw, Trash2 } from 'lucide-react'
import {
  api,
  apiUrl,
  downloadWorkbook,
  errorText,
  examTitle,
  formatScore,
  jsonRequest,
  type BatchDetail,
  type GradeResponse,
  type HistoryFolder,
} from '../api'
import { SheetLightbox } from '../components/Overlays'

type Props = {
  initialBatchId: string
  onResume: (detail: BatchDetail) => void
  onNotify: (msg: string, tone?: 'neutral' | 'success' | 'error') => void
}

export default function HistoryPage({ initialBatchId, onResume, onNotify }: Props) {
  const [folders, setFolders] = useState<HistoryFolder[]>([])
  const [courseFilter, setCourseFilter] = useState('')
  const [trashed, setTrashed] = useState(false)
  const [reload, setReload] = useState(0)
  const queryKey = `${trashed}:${courseFilter}:${reload}`
  const [loadedKey, setLoadedKey] = useState('')
  const loading = loadedKey !== queryKey

  const [detail, setDetail] = useState<BatchDetail | null>(null)
  const [sheetView, setSheetView] = useState<{ title: string; graded: string; original: string; showOrig: boolean } | null>(null)

  useEffect(() => {
    const ctrl = new AbortController()
    const qs = new URLSearchParams({ trashed: String(trashed) })
    if (courseFilter) qs.set('course', courseFilter)
    api<HistoryFolder[]>(`history/folders?${qs.toString()}`, { signal: ctrl.signal })
      .then(rows => setFolders(rows))
      .catch(e => {
        if (!ctrl.signal.aborted) onNotify(errorText(e), 'error')
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoadedKey(queryKey)
      })
    return () => ctrl.abort()
  }, [courseFilter, trashed, reload, queryKey, onNotify])

  useEffect(() => {
    if (!initialBatchId) return
    const ctrl = new AbortController()
    api<BatchDetail>(`batches/${initialBatchId}`, { signal: ctrl.signal })
      .then(setDetail)
      .catch(e => {
        if (!ctrl.signal.aborted) onNotify(errorText(e), 'error')
      })
    return () => ctrl.abort()
  }, [initialBatchId, onNotify])

  async function openBatch(id: string) {
    try {
      setDetail(await api<BatchDetail>(`batches/${id}`))
    } catch (e) {
      onNotify(errorText(e), 'error')
    }
  }

  async function toggleTrash(id: string, toTrash: boolean) {
    try {
      await api('history/trash', jsonRequest('POST', { ids: [id], trashed: toTrash }))
      onNotify(toTrash ? 'Moved batch to Trash.' : 'Restored batch.', 'success')
      setDetail(null)
      setReload(n => n + 1)
    } catch (e) {
      onNotify(errorText(e), 'error')
    }
  }

  async function inspectPaper(batchId: string, path: string) {
    try {
      const data = await api<GradeResponse>(`batches/${batchId}/paper?path=${encodeURIComponent(path)}`)
      const graded = data.annotated_sheet ?? ''
      const original = data.original_url ?? apiUrl(`batches/${batchId}/original?path=${encodeURIComponent(path)}`)
      if (graded || original) setSheetView({ title: path, graded, original, showOrig: !graded })
    } catch (e) {
      onNotify(errorText(e), 'error')
    }
  }

  async function exportDetail(csv = false) {
    if (!detail) return
    const rows: (string | number | null)[][] = [
      ['Course', 'Exam', 'Batch', 'Sheet', 'Code', 'Status', 'Correct', 'Questions', 'Score', 'Max', 'Graded At'],
      ...detail.papers.map(p => [
        detail.exam.course,
        examTitle(detail.exam),
        detail.name,
        p.path,
        p.code,
        p.status,
        p.correct ?? '',
        detail.exam.size,
        p.score ?? '',
        detail.exam.max_score,
        p.graded_at ?? '',
      ]),
    ]
    await downloadWorkbook(`${detail.name.replace(/[^A-Za-z0-9_-]+/g, '_')}.${csv ? 'csv' : 'xlsx'}`, 'History', rows, csv)
    onNotify(`Exported ${csv ? 'CSV' : 'Excel'}.`, 'success')
  }

  const courseNames = [...new Set(folders.map(f => f.course))].sort()

  if (detail) {
    const incomplete = detail.papers.some(p => p.status !== 'graded')
    return (
      <>
        <section className="toolbar">
          <div className="toolbar-group">
            <button type="button" className="btn" onClick={() => setDetail(null)}><ArrowLeft size={14} /> Back</button>
            <strong>{detail.name}</strong>
            <span className="pill pill-info mono">{detail.exam.course} · Form{detail.exam.size} · /{detail.exam.max_score}</span>
          </div>
          <div className="toolbar-group">
            {incomplete && (
              <button type="button" className="btn btn-primary" onClick={() => onResume(detail)}>
                <Play size={14} /> Resume
              </button>
            )}
            <button type="button" className="btn" onClick={() => void exportDetail(false)}><FileSpreadsheet size={14} /> Excel</button>
            <button type="button" className="btn" onClick={() => void exportDetail(true)}>CSV</button>
          </div>
        </section>

        <section className="card">
          <div className="table-wrap">
            <table className="tbl">
              <thead>
                <tr>
                  <th>Sheet</th>
                  <th>Code</th>
                  <th>Status</th>
                  <th>Score</th>
                  <th>Graded at</th>
                  <th style={{ width: 90 }}>Inspect</th>
                </tr>
              </thead>
              <tbody>
                {detail.papers.map(p => (
                  <tr key={p.path}>
                    <td className="mono">{p.path}</td>
                    <td className="mono">{p.code}</td>
                    <td>
                      <span className={`pill ${p.status === 'graded' ? 'pill-valid' : p.status === 'error' ? 'pill-wrong' : 'pill-blank'}`}>
                        {p.status}
                      </span>
                    </td>
                    <td className="mono" style={{ fontWeight: 600 }}>
                      {p.score != null ? `${formatScore(p.score)}/${detail.exam.max_score} (${p.correct}/${detail.exam.size})` : '—'}
                    </td>
                    <td className="mono muted">{p.graded_at ? new Date(p.graded_at).toLocaleString() : '—'}</td>
                    <td>
                      {p.status === 'graded' && (
                        <button type="button" className="btn btn-icon" title="View sheet" onClick={() => void inspectPaper(detail.id, p.path)}>
                          <Eye size={14} />
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {sheetView && (
          <SheetLightbox
            src={sheetView.showOrig ? sheetView.original : sheetView.graded}
            title={`${sheetView.title} (${sheetView.showOrig ? 'Original' : 'Graded'})`}
            onClose={() => setSheetView(null)}
          />
        )}
      </>
    )
  }

  return (
    <>
      <section className="toolbar">
        <div className="toolbar-group">
          <div className="segmented" role="group">
            <button type="button" aria-pressed={!trashed} onClick={() => setTrashed(false)}>Active</button>
            <button type="button" aria-pressed={trashed} onClick={() => setTrashed(true)}>Trash</button>
          </div>
          <label className="field-inline">
            Course
            <select value={courseFilter} onChange={e => setCourseFilter(e.target.value)}>
              <option value="">All courses</option>
              {courseNames.map(c => <option key={c} value={c}>{c}</option>)}
            </select>
          </label>
        </div>
        <span className="pill pill-blank mono">{folders.length} batch(es)</span>
      </section>

      <section className="card">
        {loading ? (
          <p className="muted" style={{ padding: '24px 0', textAlign: 'center' }}>Loading saved batches…</p>
        ) : folders.length === 0 ? (
          <p className="muted" style={{ padding: '24px 0', textAlign: 'center' }}>
            {trashed ? 'Trash is empty.' : 'No saved batches yet. Save a single sheet or run Batch grading.'}
          </p>
        ) : (
          <div className="table-wrap">
            <table className="tbl">
              <thead>
                <tr>
                  <th>Batch</th>
                  <th>Course</th>
                  <th>Sheets</th>
                  <th>Average</th>
                  <th>Date</th>
                  <th style={{ width: 110 }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {folders.map(f => (
                  <tr key={f.id}>
                    <td><strong>{f.name}</strong></td>
                    <td>{f.course} <span className="mono muted">· {f.size}Q</span></td>
                    <td className="mono">{f.graded}/{f.total}{f.errors > 0 ? ` (${f.errors} err)` : ''}</td>
                    <td className="mono" style={{ fontWeight: 600 }}>
                      {f.average != null ? `${formatScore(f.average)}/${f.max_score}` : '—'}
                    </td>
                    <td className="mono muted">{new Date(f.created_at).toLocaleString()}</td>
                    <td>
                      <div className="toolbar-group">
                        {!trashed && (
                          <button type="button" className="btn btn-icon" title="Open batch" onClick={() => void openBatch(f.id)}>
                            <Eye size={14} />
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn btn-icon"
                          title={trashed ? 'Restore' : 'Move to trash'}
                          onClick={() => void toggleTrash(f.id, !trashed)}
                        >
                          {trashed ? <RotateCcw size={14} /> : <Trash2 size={14} />}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  )
}
