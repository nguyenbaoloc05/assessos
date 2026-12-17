import { useEffect, useRef, useState } from 'react'
import { FolderOpen, Files, Play, Library } from 'lucide-react'
import { api,batchName,newBatchId,errorText,jsonRequest,sampleId,type Assessment,type BatchDetail,type BatchSummary } from './assessments'
import { courses,courseForPath,paperPath } from './examCourses'
import { NO_EXAM_CODE } from './examCode'
import GradedSheetPreview from './GradedSheetPreview'
import {readPreview,type SheetPreview} from './sheetPreview'
import { isSupabaseConfigured, samplePublicUrl, sampleStoragePath, uploadSheetToStorage } from './lib/supabase'

type Row={path:string; code:string; answerCode:string; file?:File; url?:string; storagePath?:string; selected:boolean; status:string; score?:number|null; correct?:number|null; error?:string|null}
type Props={exam:Assessment; resume?:BatchDetail; initialFiles?:File[]; detect:(id:string,files:File[])=>void; history:(id?:string)=>void; fresh:()=>void}
type ResponseGrade=Parameters<typeof readPreview>[0]
const filePath=(f:File)=>f.webkitRelativePath||f.name

export default function BatchGrading({exam,resume,initialFiles,detect,history,fresh}:Props){
  const sample=sampleId(exam), codes=Object.keys(exam.keys)
  const library=sample?courses[sample].data.students.map(p=>{const route=sample+'/phieu/'+paperPath(sample,p);return {code:p.code,path:paperPath(sample,p),url:samplePublicUrl(route),storagePath:sampleStoragePath(route)}}):[]
  const [fallback,setFallback]=useState(codes.length===1?codes[0]:'')
  const [uncodedKey,setUncodedKey]=useState(codes.includes(NO_EXAM_CODE)?NO_EXAM_CODE:codes[0])
  function newRows(files:File[]):Row[] {
    return files.map(file=>{
      const path=filePath(file), parent=path.split('/').at(-2)??''
      const roster=library.find(p=>p.path.split('/').at(-1)?.toLowerCase()===file.name.toLowerCase())
      let code=fallback
      if(fallback!==NO_EXAM_CODE){
        if(codes.includes(parent)) code=parent
        else if(/^\d{3}$/.test(parent)) code=''
        else if(roster&&codes.includes(roster.code)) code=roster.code
      }
      return {file,path,code,answerCode:code===NO_EXAM_CODE?uncodedKey:code,selected:true,status:'pending'}
    })
  }
  const [rows,setRows]=useState<Row[]>(()=>resume?resume.papers.map(p=>({...p,answerCode:p.answer_code,selected:p.status!=='graded'})):newRows(initialFiles??[]))
  const [id,setId]=useState(resume?.id??''), token=useRef(resume?.id??newBatchId())
  const [name,setName]=useState(resume?.name??batchName)
  const [aligned,setAligned]=useState(false),[busy,setBusy]=useState(false),[notice,setNotice]=useState('')
  const [recent,setRecent]=useState<BatchSummary[]>([])
  const [showIncluded,setShowIncluded]=useState(false)
  const visible=recent.filter(b=>showIncluded||!b.included_in_batch)
  const [view,setView]=useState<{path:string;sheet:SheetPreview}>()
  const viewRequest=useRef(0), active=useRef<AbortController|null>(null), folder=useRef<HTMLInputElement>(null), files=useRef<HTMLInputElement>(null)
  const [refresh,setRefresh]=useState(0)
  useEffect(()=>()=>active.current?.abort(),[])
  useEffect(()=>{const c=new AbortController();api<BatchSummary[]>('batches?exam_id='+exam.id,{signal:c.signal}).then(setRecent).catch(e=>{if(!c.signal.aborted)setNotice(errorText(e))});return ()=>c.abort()},[exam.id,refresh])
  function patch(path:string,data:Partial<Row>){setRows(old=>old.map(r=>r.path===path?{...r,...data}:r))}
  function add(input:File[]){
    const images=input.filter(f=>/\.(png|jpe?g)$/i.test(f.name))
    if(!images.length){setNotice('Choose JPG or PNG answer sheets.');return}
    if(id){
      let matches=0
      const next=rows.map(r=>{
        if(r.status==='graded')return r
        const f=images.find(f=>filePath(f)===r.path)??images.find(f=>f.name===r.path.split('/').at(-1) && rows.filter(s=>s.path.split('/').at(-1)===f.name).length===1 && images.filter(x=>x.name===f.name).length===1)
        if(f){matches++;return {...r,file:f,selected:true}}return r
      })
      setRows(next);setNotice('Matched '+matches+' remaining sheets.');return
    }
    const known=new Set(images.map(f=>courseForPath(filePath(f))).filter(Boolean))
    if(sample&&known.size>1){setNotice('Select sheets for one course at a time.');return}
    const [other]=known
    if(sample&&other&&other!==sample&&!rows.length){detect(other,images);return}
    if(sample&&other&&other!==sample){setNotice('These sheets belong to a different course. Start a separate batch.');return}
    const paths=new Set(rows.map(r=>r.path))
    const added=newRows(images).filter(r=>{if(paths.has(r.path))return false;paths.add(r.path);return true})
    setRows([...rows,...added]);setNotice(added.length+' sheets added.')
  }
  const libraryOnly=rows.length>0&&rows.every(r=>(r.url||r.storagePath)&&!r.file)
  function addSamples(){
    const samples=new Map(library.map(p=>[p.path,p]))
    if(id){setRows(rows.map(r=>({...r,url:samples.get(r.path)?.url??r.url,storagePath:samples.get(r.path)?.storagePath??r.storagePath})));return}
    const known=new Set(rows.map(r=>r.path))
    const added=library.filter(p=>!known.has(p.path)).map(p=>{
      const code=fallback===NO_EXAM_CODE?fallback:codes.includes(p.code)?p.code:''
      return {...p,code,answerCode:code===NO_EXAM_CODE?uncodedKey:code,selected:true,status:'pending'}
    })
    setRows([...rows,...added]);setNotice('Library sheets are already aligned.')
  }
  const pending=rows.filter(r=>r.selected&&r.status!=='graded')
  const missingCodes=pending.filter(r=>!r.code||!Object.hasOwn(exam.keys,r.answerCode)).length
  const done=rows.filter(r=>r.status==='graded').length
  const finished=!!id&&rows.length>0&&done===rows.length
  async function openSheet(path:string){
    const seq=++viewRequest.current
    try{const data=await api<ResponseGrade>('batches/'+id+'/paper?path='+encodeURIComponent(path));const sheet=readPreview(data);if(sheet&&seq===viewRequest.current)setView({path,sheet})}catch(e){setNotice(errorText(e))}
  }
  async function run(){
    if(active.current||!pending.length)return
    if(!name.trim()||pending.some(r=>!r.code||!Object.hasOwn(exam.keys,r.answerCode))){setNotice('Enter a batch name and confirm each selected exam code.');return}
    if(pending.some(r=>!r.file&&!r.url&&!r.storagePath)){setNotice('Choose the original images or load matching samples for the remaining sheets.');return}
    const c=new AbortController();active.current=c;setBusy(true);setNotice('')
    try{
      let batch=id
      if(!batch){
        const payload={id:token.current,exam_id:exam.id,revision:exam.revision,name,papers:pending.map(r=>({path:r.path,code:r.code,answer_code:r.answerCode}))}
        const result=await api<{id:string}>('batches',{...jsonRequest('POST',payload),signal:c.signal})
        batch=result.id;setId(batch);setRows(pending)
      }
      let shown=!!view
      for(const r of pending){
        if(c.signal.aborted)break
        patch(r.path,{status:'grading',error:null})
        try{
          const body=new FormData();body.append('path',r.path);body.append('already_aligned',String(r.file?aligned:true))
          if(r.file){
            if(isSupabaseConfigured){
              const uploadedPath=await uploadSheetToStorage(r.file,'originals/'+batch)
              body.append('storage_path',uploadedPath)
            }else{
              body.append('file',r.file)
            }
          }else if(r.storagePath){
            body.append('storage_path',r.storagePath)
          }else{
            const res=await fetch(r.url!,{signal:c.signal});if(!res.ok)throw Error('Could not load this sample.')
            const image=new File([await res.blob()],r.path.split('/').at(-1)!)
            body.append('file',image)
          }
          const data=await api<ResponseGrade>('batches/'+batch+'/grade',{method:'POST',body,signal:c.signal})
          patch(r.path,{status:'graded',correct:data.grade.correct,score:data.grade.final_score})
          const sheet=readPreview(data);if(!shown&&sheet){shown=true;setView({path:r.path,sheet})}
        }catch(e){patch(r.path,{status:c.signal.aborted?'pending':'error',error:c.signal.aborted?null:errorText(e)})}
      }
    }catch(e){if(!c.signal.aborted)setNotice(errorText(e))}
    finally{active.current=null;setBusy(false);setRefresh(n=>n+1)}
  }
  return <div className="batch-workspace"><section className="studio-panel">
    <header><div><h2>{finished?name:id?'Saved batch':'Prepare a batch'}</h2>{id&&<p>{exam.size} questions · {exam.max_score}-point scale · Key revision {exam.revision}</p>}</div>
    {id&&<button disabled={busy} onClick={fresh}>New batch</button>}</header>
    {!finished&&<><div className="field-row"><label>Batch name<input value={name} disabled={busy||!!id} onChange={e=>setName(e.target.value)}/></label>
    {!id&&<label>Default exam code<select value={fallback} onChange={e=>{const code=e.target.value;setFallback(code);setRows(rows.map(r=>!r.code?{...r,code,answerCode:code===NO_EXAM_CODE?uncodedKey:code}:r))}}><option value="">Confirm per sheet</option>{[...new Set([...codes,NO_EXAM_CODE])].map(k=><option key={k}>{k}</option>)}</select></label>}
    {!id&&!codes.includes(NO_EXAM_CODE)&&<label>Answer key for uncoded sheets<select value={uncodedKey} onChange={e=>{setUncodedKey(e.target.value);setRows(rows.map(r=>r.code===NO_EXAM_CODE?{...r,answerCode:e.target.value}:r))}}>{codes.map(c=><option key={c}>{c}</option>)}</select></label>}</div>
    <div className="import-actions"><button disabled={busy} onClick={()=>folder.current?.click()}><FolderOpen/>Choose folder</button>
    <button disabled={busy} onClick={()=>files.current?.click()}><Files/>Choose images</button>
    {!!library.length&&<button disabled={busy} onClick={addSamples}><Library/>Load {library.length} sample sheets</button>}
    <input hidden ref={el=>{folder.current=el;el?.setAttribute('webkitdirectory','')}} type="file" multiple onChange={e=>{add(Array.from(e.target.files??[]));e.target.value=''}}/>
    <input hidden ref={files} type="file" multiple accept="image/png,image/jpeg" onChange={e=>{add(Array.from(e.target.files??[]));e.target.value=''}}/></div>
    <label className="checkline"><input type="checkbox" checked={libraryOnly||aligned} disabled={busy||libraryOnly} onChange={e=>setAligned(e.target.checked)}/>{libraryOnly?'Library sheets are already aligned':'Uploaded images already aligned to 1200 × 1700 px'}</label></>}
    {rows.length>0?<div className={view?'batch-queue batch-sheet-layout':'batch-queue'}><div className="batch-table"><table><thead><tr><th><input type="checkbox" aria-label="Select all" disabled={busy||!!id} checked={rows.every(r=>r.selected||r.status==='graded')} onChange={e=>setRows(rows.map(r=>({...r,selected:e.target.checked})))}/></th><th>Sheet</th><th>Exam code</th><th>Result</th></tr></thead>
    <tbody>{rows.map(r=><tr key={r.path} className={r.path===view?.path?'is-viewed':''}><td><input aria-label={'Select '+r.path} type="checkbox" disabled={busy||r.status==='graded'} checked={r.selected} onChange={e=>patch(r.path,{selected:e.target.checked})}/></td>
    <td>{r.status==='graded'?<button className="view-graded-row" onClick={()=>openSheet(r.path)}>{r.path}</button>:r.path}</td>
    <td>{id?r.code:<select aria-label={'Exam code '+r.path} value={r.code} disabled={busy} onChange={e=>patch(r.path,{code:e.target.value,answerCode:e.target.value===NO_EXAM_CODE?uncodedKey:e.target.value})}><option value="">Choose code…</option>{[...new Set([...codes,NO_EXAM_CODE])].map(c=><option key={c}>{c}</option>)}</select>}</td>
    <td>{r.status==='graded'?r.correct+'/'+exam.size+' · '+r.score+'/'+exam.max_score:r.error??(r.status==='grading'?'Grading…':'Ready')}</td></tr>)}</tbody></table></div>
    {view&&<aside><strong>{view.path}</strong><GradedSheetPreview sheet={view.sheet} name={view.path}/></aside>}</div>:<div className="import-empty">Choose a folder or add answer sheet images to begin.</div>}
    {missingCodes>0&&<p role="status">Choose an exam code for {missingCodes} selected sheet(s) before grading.</p>}
    {resume&&pending.some(r=>!r.file&&!r.url&&!r.storagePath)&&<p>Reattach the remaining images, or load the matching library samples. Completed sheets are already saved.</p>}
    <footer>{!finished&&<button className="action-primary" disabled={busy||!pending.length||missingCodes>0||!name.trim()} onClick={run}><Play size={15}/> Grade &amp; save ({pending.length})</button>}
    {busy&&<button onClick={()=>active.current?.abort()}>Stop</button>}
    {!id&&!!rows.length&&!busy&&<button onClick={()=>setRows([])}>Clear list</button>}
    {id&&<button className={finished?"action-primary":undefined} disabled={busy} onClick={()=>history(id)}>Open saved batch</button>}
    <span role="status">{done}/{rows.length} sheets saved. {notice}</span></footer>
  </section><details className="studio-panel saved-batch-list"><summary>Saved batches ({visible.length})</summary>
  <div>{recent.some(b=>b.included_in_batch===1)&&<label><input type="checkbox" checked={showIncluded} onChange={e=>setShowIncluded(e.target.checked)}/> Show earlier single sheets included in a batch</label>}{visible.length?visible.map(b=><button className="archive-row" key={b.id} onClick={()=>history(b.id)}>{b.name}<span>{b.graded}/{b.total} saved</span></button>):<p>No saved batches for this exam yet.</p>}
  <button onClick={()=>history()}>View full history</button></div></details></div>
}
