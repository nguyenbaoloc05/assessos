import { useEffect, useState } from 'react'
import HistoryFolders from './HistoryFolders'
import { FolderOpen, Trash2 } from 'lucide-react'
import { api, errorText } from './assessments'

type Course = { course:string; papers:number; batches:number; latest:string }
type Paper = { batch_id:string; exam_id:string; batch:string; path:string; code:string; correct:number; size:number; score:number; max_score:number; graded_at:string }
type Props = { course:string; choose:(name:string)=>void; open:(exam:string,batch:string,path:string)=>void }

function gradingTime(utc:string) {
  const iso = /[zZ]|[+-]\d{2}:?\d{2}$/.test(utc) ? utc : utc.replace(' ','T')+'Z'
  return new Date(iso).toLocaleString(undefined,{dateStyle:'short',timeStyle:'short'})
}

export default function CourseHistory(props:Props) {
  const [mode,setMode]=useState<'history'|'manage'|'trash'>('history')
  if(mode!=='history')return <HistoryFolders course={props.course} trash={mode==='trash'} back={()=>setMode('history')}/>
  return <CourseList {...props} manage={()=>setMode('manage')} trash={()=>setMode('trash')}/>
}

function CourseList({course,choose,open,manage,trash}:Props & {manage:()=>void;trash:()=>void}) {
  const [courses,setCourses]=useState<Course[]>()
  const [papers,setPapers]=useState<Paper[]>()
  const [error,setError]=useState('')
  useEffect(()=>{
    const c=new AbortController()
    const request=course
      ? api<Paper[]>('history/papers?course='+encodeURIComponent(course),{signal:c.signal}).then(setPapers)
      : api<Course[]>('history/courses',{signal:c.signal}).then(setCourses)
    request.catch(e=>{if(!c.signal.aborted)setError(errorText(e))})
    return ()=>c.abort()
  },[course])
  return <section className="studio-panel"><header><h2>{course||'Graded courses'}</h2><div className="import-actions">{course&&<><button onClick={()=>choose('')}>All courses</button><button onClick={manage}>Manage batches</button></>}<button onClick={trash} title="Trash" aria-label="Trash"><Trash2 size={18} aria-hidden="true"/></button></div></header>
    {error?<p role="alert">{error}</p>:course?(papers===undefined?<p>Loading sheets…</p>:<div className="batch-table"><table><thead><tr>
      {['Sheet','Batch','Exam code','Correct','Score','Graded at (local time)'].map(h=><th key={h}>{h}</th>)}
    </tr></thead><tbody>{papers.map(p=><tr key={JSON.stringify([p.batch_id,p.path])}>
      <td><button className="view-graded-row" title={p.path} onClick={()=>open(p.exam_id,p.batch_id,p.path)}>{p.path.split('/').pop()}</button></td>
      <td>{p.batch}</td><td>{p.code}</td><td>{p.correct}/{p.size}</td><td>{p.score}/{p.max_score}</td><td>{gradingTime(p.graded_at)}</td>
    </tr>)}</tbody></table></div>):courses===undefined?<p>Loading courses…</p>:courses.length?courses.map(c=>
      <button key={c.course} className="archive-row" onClick={()=>choose(c.course)}><strong><FolderOpen size={16} aria-hidden="true"/> {c.course}</strong>
      <span>{c.papers} sheets · {c.batches} batches · {gradingTime(c.latest)}</span></button>):<p>No graded sheets yet. Use Grade &amp; save to start your grading history.</p>}
  </section>
}
