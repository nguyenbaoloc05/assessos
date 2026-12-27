import { useCallback, useEffect, useState } from 'react'
import { CheckSquare, Clock3, FolderOpen, KeyRound, ScanLine } from 'lucide-react'
import { api, errorText, type Assessment, type BatchDetail } from './api'
import { ToastBar } from './components/Overlays'
import GradePage from './pages/GradePage'
import BatchPage from './pages/BatchPage'
import KeysPage from './pages/KeysPage'
import HistoryPage from './pages/HistoryPage'

const TABS = [
  { id: 'grade', label: 'Grade', desc: 'Single-sheet OMR grading, bubble inspection & manual review (R).', Icon: ScanLine },
  { id: 'batch', label: 'Batch', desc: 'Grade folders, multiple images, or sample libraries in one pass.', Icon: FolderOpen },
  { id: 'keys', label: 'Answer Keys', desc: 'Manage courses, Form20/Form40 layouts, scales & answer keys.', Icon: KeyRound },
  { id: 'history', label: 'History', desc: 'Inspect saved batches, graded overlays & export gradebooks.', Icon: Clock3 },
] as const

type TabId = (typeof TABS)[number]['id']

export default function App() {
  const [tab, setTab] = useState<TabId>('grade')
  const [catalog, setCatalog] = useState<Assessment[]>([])
  const [examId, setExamId] = useState(() => localStorage.getItem('omr.activeExam') || 'graphic')
  const [resumeBatch, setResumeBatch] = useState<BatchDetail | undefined>()
  const [historyBatchId, setHistoryBatchId] = useState('')
  const [toast, setToast] = useState<{ msg: string; tone: 'neutral' | 'success' | 'error' }>({ msg: '', tone: 'neutral' })

  const notify = useCallback((msg: string, tone: 'neutral' | 'success' | 'error' = 'neutral') => {
    setToast({ msg, tone })
  }, [])

  useEffect(() => {
    const ctrl = new AbortController()
    api<Assessment[]>('exams', { signal: ctrl.signal })
      .then(setCatalog)
      .catch(e => {
        if (!ctrl.signal.aborted) notify(errorText(e), 'error')
      })
    return () => ctrl.abort()
  }, [notify])

  const exam = catalog.find(e => e.id === examId) ?? catalog[0]

  function selectExam(id: string) {
    setExamId(id)
    localStorage.setItem('omr.activeExam', id)
  }

  function handleSavedExam(saved: Assessment) {
    setCatalog(old =>
      [...old.filter(x => x.id !== saved.id), saved].sort(
        (a, b) => a.course.localeCompare(b.course) || a.title.localeCompare(b.title),
      ),
    )
    selectExam(saved.id)
    notify('Answer keys saved.', 'success')
  }

  const activeMeta = TABS.find(t => t.id === tab)!

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark"><CheckSquare size={16} strokeWidth={2.3} /></span>
          <div>
            <strong>AssessOS</strong>
            <small>OMR Cloud Studio</small>
          </div>
        </div>

        <nav className="nav" aria-label="Main navigation">
          {TABS.map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              className={`nav-btn ${tab === id ? 'active' : ''}`}
              aria-current={tab === id ? 'page' : undefined}
              onClick={() => {
                if (id !== 'batch') setResumeBatch(undefined)
                if (id === 'history') setHistoryBatchId('')
                setTab(id)
              }}
            >
              <Icon size={16} />
              <span>{label}</span>
            </button>
          ))}
        </nav>

        <div className="sidebar-meta">
          <div className="meta-row">
            <span>Engine</span>
            <span className="mono" style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: 'var(--text)' }}>
              <span className="dot-live" /> v0.5
            </span>
          </div>
          {exam && (
            <div className="meta-row">
              <span>Template</span>
              <strong className="mono" style={{ color: 'var(--text)' }}>Form{exam.size}</strong>
            </div>
          )}
        </div>
      </aside>

      <main className="main">
        <header className="topbar">
          <div className="topbar-title">
            <h1>{activeMeta.label}</h1>
            <span>{activeMeta.desc}</span>
          </div>
        </header>

        <div className="content">
          {!exam ? (
            <div className="card muted" style={{ padding: '40px 20px', textAlign: 'center' }}>
              Loading AssessOS exam catalog…
            </div>
          ) : tab === 'grade' ? (
            <GradePage key={`${exam.id}:${exam.revision}`} exam={exam} catalog={catalog} onSelectExam={selectExam} onNotify={notify} />
          ) : tab === 'batch' ? (
            <BatchPage
              key={resumeBatch?.id ?? `${exam.id}:${exam.revision}`}
              exam={resumeBatch?.exam ?? exam}
              catalog={catalog}
              resume={resumeBatch}
              onSelectExam={selectExam}
              onOpenHistory={bid => { setHistoryBatchId(bid); setTab('history') }}
              onResetResume={() => setResumeBatch(undefined)}
              onNotify={notify}
            />
          ) : tab === 'keys' ? (
            <KeysPage
              key={`${exam.id}:${exam.revision}`}
              exam={exam}
              catalog={catalog}
              onSelectExam={selectExam}
              onSaved={handleSavedExam}
              onNotify={notify}
            />
          ) : (
            <HistoryPage
              initialBatchId={historyBatchId}
              onResume={b => { setResumeBatch(b); setTab('batch') }}
              onNotify={notify}
            />
          )}
        </div>
      </main>

      <ToastBar message={toast.msg} tone={toast.tone} onClose={() => setToast(t => ({ ...t, msg: '' }))} />
    </div>
  )
}
