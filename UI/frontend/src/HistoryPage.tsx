import { useEffect, useState } from 'react'
import { apiUrl } from './assessments'
import { displayExamCode } from './examCode'

type Entry = { submission_id: string; exam_code: string; source_image: string; total_score: number; submitted_at: string }
type Question = { question_no: number; selected_option: string | null; status: string; score_delta: number }

export default function HistoryPage() {
  const [entries, setEntries] = useState<Entry[]>([])
  const [selected, setSelected] = useState<string | null>(null)
  const [questions, setQuestions] = useState<Question[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    async function load() {
      try {
        const url = selected ? apiUrl('submissions/' + selected) : apiUrl('submissions')
        const response = await fetch(url, { signal: controller.signal })
        if (!response.ok) throw new Error()
        const data = await response.json()
        if (controller.signal.aborted) return
        if (selected) setQuestions(data.questions)
        else setEntries(data)
      } catch {
        if (!controller.signal.aborted) setError('Could not load grading history.')
      } finally {
        if (!controller.signal.aborted) setLoading(false)
      }
    }
    void load()
    return () => controller.abort()
  }, [selected])

  function select(id: string | null) {
    setLoading(true)
    setError('')
    setSelected(id)
  }
  const entry = entries.find(item => item.submission_id === selected)
  return <section className="exam-panel">
    <h2>Grading history</h2>
    {selected && <button onClick={() => select(null)}>Back to submissions</button>}
    {loading ? <p role="status">Loading…</p> : error ? <p role="alert">{error}</p> :
      entry ? <>
        <h3>{displayExamCode(entry.exam_code)} · {entry.source_image}</h3>
        <p className="score-summary">Score {entry.total_score}/10 · {questions.length} questions</p>
        <table><thead><tr><th>Question</th><th>Recorded answer</th><th>Status</th><th>Score</th></tr></thead>
          <tbody>{questions.map(q => <tr key={q.question_no}><td>{q.question_no}</td>
            <td>{q.selected_option ?? '—'}</td><td>{q.status}</td><td>{q.score_delta}</td></tr>)}</tbody>
        </table>
      </> : entries.length ? <ul className="history-list">{entries.map(item => <li key={item.submission_id}>
        <button onClick={() => select(item.submission_id)}><span><strong>{displayExamCode(item.exam_code)} · {item.source_image}</strong><small>{item.submitted_at}</small></span><b>{item.total_score}/10</b></button>
      </li>)}</ul> : <p>No saved submissions yet.</p>}
  </section>
}
