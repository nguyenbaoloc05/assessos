import { useState } from 'react'
import { Plus, Save, Trash2 } from 'lucide-react'
import { NO_EXAM_CODE, api, errorText, examLabel, examTitle, jsonRequest, type Assessment } from '../api'

type KeyRow = { code: string; answers: string[] }

type Props = {
  exam: Assessment
  catalog: Assessment[]
  onSelectExam: (id: string) => void
  onSaved: (exam: Assessment) => void
  onNotify: (msg: string, tone?: 'neutral' | 'success' | 'error') => void
}

export default function KeysPage({ exam, catalog, onSelectExam, onSaved, onNotify }: Props) {
  const [creating, setCreating] = useState(false)
  const [course, setCourse] = useState(exam.course)
  const [title, setTitle] = useState(examTitle(exam))
  const [size, setSize] = useState(exam.size)
  const [maxScore, setMaxScore] = useState<10 | 100>(exam.max_score)
  const [rows, setRows] = useState<KeyRow[]>(Object.entries(exam.keys).map(([code, answers]) => ({ code, answers: [...answers] })))
  const [active, setActive] = useState(0)
  const [pasted, setPasted] = useState('')
  const [busy, setBusy] = useState(false)

  const current = rows[active] ?? rows[0]

  function patchRow(patch: Partial<KeyRow>) {
    setRows(old => old.map((r, i) => (i === active ? { ...r, ...patch } : r)))
  }

  function startNew() {
    setCreating(true)
    setCourse('')
    setTitle('')
    setSize(20)
    setMaxScore(10)
    setRows([{ code: '001', answers: Array(20).fill('') }])
    setActive(0)
    setPasted('')
  }

  function applyPaste() {
    const letters = pasted.toUpperCase().replace(/[^A-D]/g, '').split('')
    if (letters.length !== size) {
      return onNotify(`Paste exactly ${size} choices using A, B, C or D (got ${letters.length}).`, 'error')
    }
    patchRow({ answers: letters })
    setPasted('')
    onNotify('Applied pasted answer key.', 'success')
  }

  async function save() {
    const finalTitle = !creating && !examTitle(exam) && !title.trim() ? exam.title : title.trim()
    const keyMap = Object.fromEntries(rows.map(r => [r.code.trim(), r.answers]))
    if (
      !course.trim() ||
      !finalTitle ||
      Object.keys(keyMap).length !== rows.length ||
      rows.some(r => !r.code.trim() || r.answers.some(a => !['A', 'B', 'C', 'D'].includes(a)))
    ) {
      return onNotify('Fill course, exam title, unique exam codes, and every answer (A–D).', 'error')
    }
    setBusy(true)
    try {
      const saved = await api<Assessment>(
        creating ? 'exams' : `exams/${exam.id}`,
        jsonRequest(creating ? 'POST' : 'PUT', {
          course: course.trim(),
          title: finalTitle,
          size,
          max_score: maxScore,
          keys: keyMap,
          revision: exam.revision,
        }),
      )
      setCreating(false)
      onSaved(saved)
    } catch (e) {
      onNotify(errorText(e), 'error')
    } finally {
      setBusy(false)
    }
  }

  const filled = current.answers.filter(Boolean).length

  return (
    <>
      <section className="toolbar">
        <div className="toolbar-group">
          {!creating && (
            <label className="field-inline">
              Exam
              <select value={exam.id} disabled={busy} onChange={e => onSelectExam(e.target.value)}>
                {catalog.map(c => (
                  <option key={c.id} value={c.id}>{examLabel(c)}</option>
                ))}
              </select>
            </label>
          )}
          <span className="pill pill-info mono">Rev {exam.revision} · {maxScore / size} pts/Q</span>
        </div>
        <div className="toolbar-group">
          <button type="button" className="btn" disabled={busy} onClick={startNew}><Plus size={14} /> New exam</button>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void save()}>
            <Save size={14} /> {busy ? 'Saving…' : 'Save keys'}
          </button>
        </div>
      </section>

      <section className="card">
        <div className="toolbar-group" style={{ marginBottom: 12 }}>
          <label className="field-inline">
            Course
            <input type="text" list="courses-dl" value={course} onChange={e => setCourse(e.target.value)} style={{ width: 210 }} />
          </label>
          <datalist id="courses-dl">
            {[...new Set(catalog.map(c => c.course))].map(n => <option key={n} value={n} />)}
          </datalist>

          <label className="field-inline">
            Title
            <input type="text" value={title} onChange={e => setTitle(e.target.value)} style={{ width: 180 }} placeholder="Midterm / Final" />
          </label>

          <label className="field-inline">
            Format
            <select
              value={size}
              disabled={!creating}
              onChange={e => {
                const n = Number(e.target.value)
                setSize(n)
                setRows(old => old.map(r => ({ ...r, answers: Array.from({ length: n }, (_, i) => r.answers[i] ?? '') })))
              }}
            >
              <option value={20}>Form20 (20Q)</option>
              <option value={40}>Form40 (40Q)</option>
            </select>
          </label>

          <label className="field-inline">
            Scale
            <select value={maxScore} onChange={e => setMaxScore(e.target.value === '100' ? 100 : 10)}>
              <option value={10}>10 pts</option>
              <option value={100}>100 pts</option>
            </select>
          </label>
        </div>

        <div className="toolbar-group" style={{ paddingBottom: 10, borderBottom: '1px solid var(--border)' }}>
          {rows.map((r, i) => (
            <button
              key={i}
              type="button"
              className={`btn mono ${i === active ? 'btn-soft' : ''}`}
              onClick={() => setActive(i)}
            >
              {r.code || 'New'}
            </button>
          ))}
          <button
            type="button"
            className="btn"
            onClick={() => {
              setRows(old => [...old, { code: '', answers: Array(size).fill('') }])
              setActive(rows.length)
            }}
          >
            <Plus size={13} /> Code
          </button>

          <span className="divider" />

          <label className="field-inline">
            Code
            <input
              type="text"
              className="mono"
              value={current.code === NO_EXAM_CODE ? '' : current.code}
              disabled={current.code === NO_EXAM_CODE}
              onChange={e => patchRow({ code: e.target.value })}
              style={{ width: 92 }}
            />
          </label>
          <label className="checkline">
            <input
              type="checkbox"
              checked={current.code === NO_EXAM_CODE}
              onChange={e => patchRow({ code: e.target.checked ? NO_EXAM_CODE : '' })}
            />
            Uncoded
          </label>
          {rows.length > 1 && (
            <button
              type="button"
              className="btn btn-icon"
              title="Remove code"
              onClick={() => {
                setRows(old => old.filter((_, i) => i !== active))
                setActive(0)
              }}
            >
              <Trash2 size={14} />
            </button>
          )}
          <span className="pill pill-valid mono" style={{ marginLeft: 'auto' }}>{filled}/{size} set</span>
        </div>

        <div className="toolbar-group" style={{ marginTop: 10 }}>
          <input
            type="text"
            className="mono"
            value={pasted}
            onChange={e => setPasted(e.target.value)}
            placeholder={`Quick paste ${size} letters (e.g. ABCD...)`}
            style={{ flex: 1, minWidth: 220 }}
          />
          <button type="button" className="btn" onClick={applyPaste}>Apply string</button>
        </div>

        <div className="key-grid">
          {current.answers.map((ans, idx) => (
            <label key={idx} className="key-item mono">
              <span>Q{String(idx + 1).padStart(2, '0')}</span>
              <select
                value={ans}
                onChange={e => patchRow({ answers: current.answers.map((v, j) => (j === idx ? e.target.value : v)) })}
              >
                <option value="">—</option>
                {(['A', 'B', 'C', 'D'] as const).map(c => <option key={c} value={c}>{c}</option>)}
              </select>
            </label>
          ))}
        </div>
      </section>
    </>
  )
}
