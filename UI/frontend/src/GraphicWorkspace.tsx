import { codes, exportResults, format, keys, papers } from './graphicExam'
import GradedSheetPreview from './GradedSheetPreview'
import { samplePublicUrl } from './lib/supabase'

type DemoPage = 'Scan sheets' | 'Answer key' | 'History' | 'Reports'
type Props = {
  page: DemoPage
  paperId: string
  select: (id: string) => void
  openPaper: (id: string) => void
}

export default function GraphicWorkspace({ page, paperId, select, openPaper }: Props) {
  const paper = papers.find(p => p.id === paperId)!
  const group = papers.filter(p => p.code === paper.code)
  const key = keys[paper.code]
  const preview = samplePublicUrl('graphic/da_cham/' + paper.id + '.webp')
  const avg = papers.reduce((sum,p) => sum + p.score, 0) / papers.length

  if (page === 'Reports') return <div className="gd report-view">
    <section className="gd-panel report-heading"><div><p className="gd-caption">Sample exam report</p><h2>Graphic Design</h2></div>
      <div className="report-actions"><button className="secondary-button" onClick={() => window.print()}>Print / Save PDF</button>
        <button className="primary-button" onClick={exportResults}>Export CSV</button></div></section>
    <section className="report-metrics">{[['Graded sheets','40'],['Exam codes','4'],['Average score',format(avg)+'/10']].map(([name,value]) =>
      <div className="gd-panel" key={name}><small>{name}</small><strong>{value}</strong></div>)}</section>
    <section className="gd-panel"><h3>Results by exam code</h3><table className="workspace-table">
      <thead><tr><th>Exam code</th><th>Sheets</th><th>Average</th><th>Highest score</th></tr></thead>
      <tbody>{codes.map(code => {const scores = papers.filter(p=>p.code===code).map(p=>p.score)
        return <tr key={code}><td>{code}</td><td>{scores.length}</td><td>{format(scores.reduce((a,b)=>a+b,0)/scores.length)}</td><td>{format(Math.max(...scores))}</td></tr>
      })}</tbody></table></section>
  </div>

  return <div className="gd">
    <section className="gd-panel workspace-toolbar"><div><p className="gd-caption">Sample exam · 40 questions</p><h2>Graphic Design</h2></div>
      <div className="gd-inputs"><label>Exam code<select aria-label="Exam code" value={paper.code} onChange={e => select(papers.find(p=>p.code===e.target.value)!.id)}>
        {codes.map(c=><option key={c}>{c}</option>)}</select></label>
        {page==='Scan sheets' && <label>Candidate<select aria-label="Candidate" value={paper.id} onChange={e=>select(e.target.value)}>
          {group.map(p=><option key={p.id}>{p.id}</option>)}</select></label>}</div></section>
    {page==='Answer key' && <section className="gd-panel"><header><h3>Answer key · Code {paper.code}</h3><span>40 questions</span></header>
      <div className="gd-answers key-grid">{key.map((answer,i)=><div key={i}><small>Question {i+1}</small><b>{answer}</b></div>)}</div></section>}
    {page==='History' && <section className="gd-panel"><header><h3>Graded submissions</h3><span>{group.length} sheets · Code {paper.code}</span></header>
      <table className="workspace-table"><thead><tr><th>Candidate</th><th>Correct answers</th><th>Score</th><th></th></tr></thead>
      <tbody>{group.map(p=><tr key={p.id}><td>{p.id}</td><td>{p.correct}/40</td><td>{format(p.score)}</td><td><button className="row-link" onClick={()=>openPaper(p.id)}>View sheet</button></td></tr>)}</tbody></table></section>}
    {page==='Scan sheets' && <div className="gd-columns">
      <section className="gd-panel gd-preview"><header><h3>Graded sample sheet</h3></header>
        <GradedSheetPreview name={paper.id} sheet={{src: preview, flags:'', summary:`Score: ${format(paper.score)}/10 · ${paper.correct}/40 correct`}}/>
        <footer>{paper.id}<span>Synthetic answer sheet</span></footer></section>
      <div className="gd-details scan-details"><section className="gd-panel gd-result"><div><h3>Exam score</h3><p>{paper.correct}/40 correct</p></div><strong>{format(paper.score)}<small>/10</small></strong></section>
      <section className="gd-panel"><h3>Answers to review</h3><table className="workspace-table"><thead><tr><th>Question</th><th>Detected answer</th><th>Answer key</th></tr></thead><tbody>
        {key.map((a,i)=>a!==paper.answers[i] && <tr key={i}><td>{i+1}</td><td>{paper.answers[i]}</td><td>{a}</td></tr>)}</tbody></table>
        {paper.correct===40 && <p>All 40 answers are correct.</p>}</section></div></div>}
  </div>
}
