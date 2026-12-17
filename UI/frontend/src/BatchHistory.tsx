import { useEffect,useState } from 'react'
import { api,apiUrl,errorText,examLabel,examTitle,type Assessment,type BatchDetail,type BatchSummary } from './assessments'
import GradedSheetPreview from './GradedSheetPreview'
import {readPreview} from './sheetPreview'

type Detail={annotated_sheet?:string;original_url?:string;grade:{correct:number;final_score:number;items:{question:number;status:string;answer:string|null;correct_answer:string;points:number}[]}}
export default function BatchHistory({exam,selected,select,resume,reports,initialPath}:{initialPath:string;exam:Assessment;selected:string;select:(id:string)=>void;resume:(b:BatchDetail)=>void;reports:boolean}){
  const [original,setOriginal]=useState(false)
  const [list,setList]=useState<BatchSummary[]>([]),[batch,setBatch]=useState<BatchDetail>(),[path,setPath]=useState('')
  const [detail,setDetail]=useState<Detail>(),[error,setError]=useState(''),[loading,setLoading]=useState(true)
  useEffect(()=>{const c=new AbortController()
    async function load(){setLoading(true);setError('');setBatch(undefined);setPath(initialPath);setDetail(undefined);setOriginal(false)
      try{const rows=await api<BatchSummary[]>('batches?exam_id='+exam.id,{signal:c.signal});setList(rows)
        if(selected&&rows.some(b=>b.id===selected))setBatch(await api<BatchDetail>('batches/'+selected,{signal:c.signal}))
      }catch(e){if(!c.signal.aborted)setError(errorText(e))}finally{if(!c.signal.aborted)setLoading(false)}}
    void load();return ()=>c.abort()
  },[exam.id,selected,initialPath])
  useEffect(()=>{const c=new AbortController()
    if(path&&batch)api<Detail>('batches/'+batch.id+'/paper?path='+encodeURIComponent(path),{signal:c.signal}).then(data=>{if(!c.signal.aborted)setDetail(data)}).catch(e=>{if(!c.signal.aborted)setError(errorText(e))})
    return ()=>c.abort()
  },[path,batch])
  async function exportResults(csv=false){
    if(!batch)return
    try{const {Workbook}=await import('exceljs'),book=new Workbook(),ws=book.addWorksheet('Gradebook')
      ws.addRow(['Course','Exam','Batch','Key revision','Sheet','Exam code','Answer key','Status','Correct','Questions','Score','Max score','Graded at (UTC)'])
      for(const r of batch.papers)ws.addRow([batch.exam.course,examTitle(batch.exam),batch.name,batch.exam.revision,r.path,r.code,r.answer_code,r.status,r.correct,batch.exam.size,r.score,batch.exam.max_score,r.graded_at])
      ws.columns.forEach(col=>{col.width=22})
      const buffer=csv?await book.csv.writeBuffer():await book.xlsx.writeBuffer()
      const url=URL.createObjectURL(new Blob([buffer]));const a=document.createElement('a');a.href=url;a.download=batch.exam.course+'-'+batch.id+(csv?'.csv':'.xlsx');a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)
    }catch(e){setError(errorText(e))}
  }
  const preview=detail&&readPreview(detail)
  const current=list.find(b=>b.id===batch?.id)
  return <section className="studio-panel saved-grades"><header><div><h2>{reports?'Batch reports':'Grading history'}</h2>
    <p>{examLabel(exam)}</p></div>{batch&&<button onClick={()=>select('')}>{reports?'All batches':'Back to course'}</button>}</header>
    {error&&<p role="alert">{error}</p>}
    {loading?<p>Loading batches…</p>:!batch?<>{list.length?list.map(b=><button className="archive-row" key={b.id} onClick={()=>select(b.id)}><strong>{b.name}</strong><span>{b.created_at} UTC · {b.graded}/{b.total} saved · {b.errors} errors</span></button>):<p>No saved batches yet. Grade sheets in Batch grading to see them here.</p>}</>:<>
      <header><div><h3>{batch.name}</h3><p>{examLabel(batch.exam)} · Form{batch.exam.size} · Key revision {batch.exam.revision}</p></div>
        <div className="import-actions">{current&&current.graded<current.total&&<button onClick={()=>resume(batch)}>Resume batch</button>}
          <button onClick={()=>exportResults()}>Export Excel</button><button onClick={()=>exportResults(true)}>Export CSV</button><button onClick={()=>window.print()}>Print / Save PDF</button></div></header>
      <p>{current?.graded}/{current?.total} sheets saved · Average score {current?.average?.toFixed(2)??'—'}/{batch.exam.max_score}</p>
      <div className="history-paper-layout"><div className="batch-table"><table><thead><tr><th>Sheet</th><th>Exam code</th><th>Correct</th><th>Score / {batch.exam.max_score}</th><th>Status</th></tr></thead>
        <tbody>{batch.papers.map(r=><tr key={r.path} className={r.path===path?'is-viewed':''}><td>{r.status==='graded'?<button className="view-graded-row" onClick={()=>{if(r.path!==path){setDetail(undefined);setOriginal(false);setPath(r.path)}}}>{r.path}</button>:r.path}</td><td>{r.code}</td><td>{r.correct??'—'}/{batch.exam.size}</td><td>{r.score??'—'}</td><td>{r.error??r.status}</td></tr>)}</tbody></table></div>
        {preview&&<aside><button aria-pressed={original} onClick={()=>setOriginal(!original)}>{original?'Show graded sheet':'Show original sheet'}</button>
          <GradedSheetPreview sheet={original?{src:detail?.original_url||apiUrl('batches/'+batch.id+'/original?path='+encodeURIComponent(path)),flags:''}:preview} name={path}/></aside>}</div>
      {detail&&<details><summary>Question-by-question result</summary><table className="workspace-table"><thead><tr><th>Question</th><th>Detected</th><th>Key</th><th>Status</th><th>Points</th></tr></thead>
        <tbody>{detail.grade.items.map(item=><tr key={item.question}><td>{item.question}</td><td>{item.answer??'—'}</td><td>{item.correct_answer}</td><td>{item.status}</td><td>{item.points}</td></tr>)}</tbody></table></details>}
    </>}
  </section>
}
