import ScoreDistribution from './ScoreDistribution'
import ScanSheetWorkspace from './ScanSheetWorkspace'
import { NO_EXAM_CODE } from './examCode'
import GradedSheetPreview from './GradedSheetPreview'
import { readPreview, type SheetPreview } from './sheetPreview'
import { api,newBatchId,examLabel,jsonRequest,sampleId,type Assessment } from './assessments'
import { useEffect, useRef, useState } from 'react'
import type { ChangeEvent, ReactNode } from 'react'
import { ScanLine, Layers, Camera, CloudUpload, Play, SlidersHorizontal, Contact, Trophy, ListChecks, ChartColumn, FileSpreadsheet, FileText, Save, CircleCheck, X, ClipboardList, Check, Images, Timer, Files, Activity, FolderOpen, ChevronRight } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { format } from './graphicExam'
import { courses, paperPath } from './examCourses'
import { isSupabaseConfigured, samplePublicUrl, sampleStoragePath, uploadSheetToStorage } from './lib/supabase'
type Props = {scanOnly:boolean;openHistory:(id:string)=>void;exam:Assessment;catalog:Assessment[];changeCourse:(id:string)=>void;openExam:()=>void;openBatch:()=>void;initialPaper?:string}
type Result = { max_score:number; correct:number; final_score:number; items:{question:number;answer:string|null;correct_answer:string;status:string;points:number}[] }
type ResultResponse={grade:Result;annotated_sheet?:string}
function Title({icon:Icon,children}:{icon:LucideIcon;children:ReactNode}) { return <h3><Icon size={17}/>{children}</h3> }
function download(blob:Blob,name:string){ const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000) }

function Capture({close,accept}:{close:()=>void;accept:(f:File)=>void}){
  const video=useRef<HTMLVideoElement>(null), [error,setError]=useState(''),[ready,setReady]=useState(false)
  useEffect(()=>{let disposed=false;let stream:MediaStream|undefined
    async function start(){try{stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:'environment'}})
      if(disposed)stream.getTracks().forEach(t=>t.stop());else if(video.current)video.current.srcObject=stream
    }catch{if(!disposed)setError('Cannot open the camera. Allow camera access or upload an image.')}}
    void start();return()=>{disposed=true;stream?.getTracks().forEach(t=>t.stop())}
  },[])
  return <dialog open className="dw-dialog"><Title icon={Camera}>Capture answer sheet</Title><video ref={video} autoPlay playsInline muted onLoadedData={()=>setReady(true)}/>
    {error && <p role="alert">{error}</p>}<button onClick={close}>Close</button> <button disabled={!ready} onClick={()=>{
    const v=video.current;if(!v)return;const c=document.createElement('canvas');c.width=v.videoWidth;c.height=v.videoHeight;c.getContext('2d')?.drawImage(v,0,0)
    c.toBlob(b=>{if(b){accept(new File([b],'camera.jpg',{type:'image/jpeg'}));close()}},'image/jpeg',0.92)
  }}>Take photo</button></dialog>
}

export default function ExamDashboard(props: Props) {
  const {exam}=props
  const initialCode=courses.graphic.data.students.find(p=>p.id===props.initialPaper)?.code
  const firstCode=(exam.id==='graphic'&&initialCode&&exam.keys[initialCode])?initialCode:Object.keys(exam.keys)[0]
  const [code,setCode]=useState(firstCode)
  const [answerCode,setAnswerCode]=useState(firstCode)
  const [chosen,setChosen]=useState(props.initialPaper??'')
  const [showPractice,setShowPractice]=useState(!!props.initialPaper)
  const [upload,setUpload]=useState<{file:File;url:string}|null>(null)
  const file=upload?.file??null
  function setFile(next:File|null){setUpload(next?{file:next,url:URL.createObjectURL(next)}:null)}
  useEffect(()=>()=>{if(upload)URL.revokeObjectURL(upload.url)},[upload])
  const id=sampleId(exam), course=id?courses[id]:undefined
  const group=course?.data.students.filter(s=>s.code===answerCode)??[]
  const paperId=group.find(p=>p.id===chosen)?.id??group[0]?.id??''
  function chooseCode(c:string){setCode(c);if(c!==NO_EXAM_CODE||exam.keys[c])setAnswerCode(c)}
  return <Desk {...props} key={JSON.stringify([paperId,code,answerCode,!!file])} file={file} preview={upload?.url??''} setFile={setFile}
    code={code} keyCode={answerCode} chooseCode={chooseCode} chooseKey={setAnswerCode} showPractice={showPractice} selectPaper={id=>{setFile(null);setShowPractice(true);setChosen(id)}} paperId={paperId}/>
}
type DeskProps=Props & {showPractice:boolean;preview:string;file:File|null;setFile:(f:File)=>void;code:string;keyCode:string;chooseCode:(c:string)=>void;chooseKey:(c:string)=>void;selectPaper:(p:string)=>void;paperId:string}
function Desk({scanOnly,openHistory,showPractice,paperId,selectPaper,openExam,openBatch,exam,catalog,changeCourse,code,keyCode,chooseCode,chooseKey,file,preview,setFile}: DeskProps){
  const courseId=exam.id, id=sampleId(exam), course=id?courses[id]:undefined
  const size=exam.size, keys=exam.keys, codes=Object.keys(keys), key=keys[keyCode]
  const papers=course?.data.students??[], group=papers.filter(p=>p.code===keyCode), paper=group.find(p=>p.id===paperId)
  const originalKeys=course && codes.length===Object.keys(course.data.keys).length && codes.every(c=>keyMatches(c))
  function keyMatches(c:string){return keys[c].join('')===(course?.data.keys as Record<string,string[]>|undefined)?.[c]?.join('')}
  const batchKeys={...keys,[NO_EXAM_CODE]:key}
  function setSize(n:number){if(size!==n){const candidate=catalog.find(x=>x.size===n&&x.course===exam.course)??catalog.find(x=>x.size===n);if(candidate)changeCourse(candidate.id)}}
  const [camera,setCamera]=useState(false),[confirm,setConfirm]=useState(false)
  const [aligned,setAligned]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState(''),[elapsed,setElapsed]=useState<number|null>(null)
  const [graded,setGraded]=useState<Result|null>(null),[saved,setSaved]=useState(false),[onlyWrong,setOnlyWrong]=useState(false)
  const [marked,setMarked]=useState<SheetPreview>()
  const saveId=useRef(newBatchId())
  const input=useRef<HTMLInputElement>(null), controller=useRef<AbortController|null>(null)
  useEffect(()=>()=>controller.current?.abort(),[])
  const filename=paper ? paper.id+'.png' : 'sample20.png'
  const sampleRoute=paper && id ? courseId+'/phieu/'+paperPath(id,paper) : ''
  const source=sampleRoute ? samplePublicUrl(sampleRoute) : '/form'+size+'.png'
  const img=file?preview:courseId==='graphic'&&exam.max_score===10&&paper&&originalKeys?samplePublicUrl('graphic/da_cham/'+paper.id+'.webp'):source
  const sample:Result|null=paper&&originalKeys&&!file&&courseId!=='machine-learning'?{max_score:exam.max_score,correct:paper.correct,final_score:paper.correct*exam.max_score/size,items:key.map((k,i)=>({question:i+1,answer:paper.answers[i],correct_answer:k,status:'VALID',points:paper.answers[i]===k ? exam.max_score/size : 0}))}:null
  const hasSampleOverlay = courseId === 'graphic' && exam.max_score === 10 && !!sample
  const hasMarkedImage = !!marked || hasSampleOverlay
  const storedPreview: SheetPreview = {
    src: img, flags: '',
    summary: hasSampleOverlay && sample ? `Score: ${format(sample.final_score)}/${sample.max_score} · ${sample.correct}/${size} correct` : undefined,
  }
  const result=graded??sample
  const subject=exam.course
  function choose(f:File){if(!['image/jpeg','image/png'].includes(f.type)||f.size>10*1024*1024){setMessage('Choose a JPG or PNG up to 10 MB.');return}
    setFile(f);setGraded(null);setMarked(undefined);setSaved(false);saveId.current=newBatchId();setElapsed(null);setOnlyWrong(false);setMessage('');setAligned(false)}
  async function run(save=false){if(busy)return;setConfirm(false);setBusy(true);setMessage('');const abort=new AbortController();controller.current=abort
    try{
      const sheetName=file?.name ?? filename
      const body=new FormData()
      body.append('answers',JSON.stringify(key));body.append('exam_code',code);body.append('form_size',String(size));body.append('confirmed_form20','true');body.append('already_aligned',String(file?aligned:!!paper))
      if(file){
        if(isSupabaseConfigured){
          const prefix=save ? 'originals/'+saveId.current : 'trials/'+newBatchId()
          const storagePath=await uploadSheetToStorage(file,prefix)
          body.append('storage_path',storagePath)
          body.append('filename',file.name)
        }else{
          body.append('file',file)
        }
      }else if(sampleRoute){
        body.append('storage_path',sampleStoragePath(sampleRoute))
        body.append('filename',sheetName)
      }else{
        const image=new File([await(await fetch(source,{signal:abort.signal})).blob()],filename,{type:'image/png'})
        body.append('file',image)
      }
      const start=performance.now()
      let data:ResultResponse
      if(save){
        const path=sheetName
        await api('batches',{...jsonRequest('POST',{id:saveId.current,exam_id:exam.id,revision:exam.revision,name:'Single sheet · '+path,papers:[{path,code,answer_code:keyCode}]}),signal:abort.signal})
        body.append('path',path)
        data=await api<ResultResponse>('batches/'+saveId.current+'/grade',{method:'POST',body,signal:abort.signal})
        setSaved(true)
      }else{
        body.append('include_preview','true');body.append('max_score',String(exam.max_score))
        data=await api<ResultResponse>('sheets/grade',{method:'POST',body,signal:abort.signal})
      }
      setGraded(data.grade);setMarked(readPreview(data));setElapsed((performance.now()-start)/1000)
      setMessage(save?'Submission saved. View it in History.':'Grading complete')
    }catch(e){if(!abort.signal.aborted)setMessage(e instanceof Error?e.message:'Cannot reach the server.')}finally{if(!abort.signal.aborted)setBusy(false)}
  }
  async function excel(){if(!result)return;try{const {Workbook}=await import('exceljs');const wb=new Workbook();const ws=wb.addWorksheet('Results');ws.addRow([subject,'Exam code',code,'Score',result.final_score,'Max score',result.max_score]);ws.addRow(['Question','Detected answer','Answer key','Status','Score']);result.items.forEach(i=>ws.addRow([i.question,i.answer,i.correct_answer,i.status,i.points]));download(new Blob([await wb.xlsx.writeBuffer()]),'OMR-'+code+'.xlsx')}catch{setMessage('Excel export failed. Try again.')}}
  const name=file?.name??(paper?.id??'Choose a sheet to grade')
  const captureControls=<>
    <input hidden type="file" accept="image/jpeg,image/png" ref={input} onChange={(e:ChangeEvent<HTMLInputElement>)=>{const f=e.target.files?.[0];if(f)choose(f);e.target.value=''}}/>
    {camera&&<Capture close={()=>setCamera(false)} accept={choose}/>}
  </>
  if(scanOnly){
    const hasPractice=!!paper && (showPractice || !!graded)
    return <ScanSheetWorkspace name={name} image={file?preview:source} marked={marked}
      hasSheet={!!file||hasPractice} file={file} size={size} code={code} keyCode={keyCode} codes={codes}
      samples={group} selectedSample={!file&&hasPractice?paperId:''} busy={busy} saved={saved}
      aligned={aligned} message={message} controls={captureControls} chooseCode={chooseCode} chooseKey={chooseKey}
      chooseSample={selectPaper} setAligned={setAligned} upload={()=>input.current?.click()} capture={()=>setCamera(true)}
      grade={()=>void run(true)} history={()=>openHistory(saveId.current)}/>
  }
  return <div className="desk">
    <section className="dw-box dw-templates"><Title icon={ScanLine}>Sheet format</Title><div className="template-buttons">{[20,40].map(n=><button className={n===size?'picked':''} aria-pressed={n===size} key={n} onClick={()=>setSize(n)}><ClipboardList/><span><b>{n} questions</b><small>Choices A–D · 1–{n}</small></span>{n===size?<CircleCheck/>:<i/>}</button>)}</div></section>
    <section className="dw-box dw-mini"><Title icon={Layers}>Form previews</Title>{[20,40].map(n=><a key={n} href={'/form'+n+'.png'} target="_blank" rel="noreferrer"><img src={'/form'+n+'.png'} alt={'Sample form '+n}/><small>{n} questions</small></a>)}</section>
    <section className="dw-box dw-scan"><Title icon={Camera}>Scan or upload</Title><div className="scan-buttons"><button disabled={busy} onClick={()=>input.current?.click()}><CloudUpload/>Upload</button><button onClick={openBatch}><FolderOpen/>Batch</button><button disabled={busy} onClick={()=>setCamera(true)}><Camera/>Camera</button><button disabled={busy||(!file&&!paper)} onClick={()=>file?setConfirm(true):void run(true)}><Play/>{busy?'Grading…':'Grade'}</button></div>
    </section>
    <section className="dw-box dw-preview">
      <header><Title icon={Images}>Sheet review</Title></header>
      <GradedSheetPreview name={name} sheet={marked ?? storedPreview}
        onOpen={()=>{if(paper && !file && !hasMarkedImage && !busy) void run()}}>
        {!hasMarkedImage && (busy ? <p role="status">Grading sheet…</p> : <>
          {message && <p role="status">{message}</p>}
          <div className="review-confirm">
            {file && <label><input type="checkbox" checked={aligned} onChange={e=>setAligned(e.target.checked)}/> Image already aligned to 1200 × 1700 px</label>}
            <button type="button" disabled={!file&&!paper} onClick={()=>void run(true)}>{file?'Confirm format and grade':'Grade sheet'}</button>
            {file && <small>Check the orientation, all four corners, Form{size} and exam code {code}.</small>}
          </div>
        </>)}
      </GradedSheetPreview><small title={name}>{name} · {file?'Uploaded sheet':'Sample sheet'}</small>
    </section>
    <section className="dw-box dw-settings"><Title icon={SlidersHorizontal}>Grading settings</Title><label>Exam code<select aria-label="Exam code" value={code} disabled={busy} onChange={e=>chooseCode(e.target.value)}>{Object.keys(batchKeys).map(c=><option key={c}>{c}</option>)}</select></label>
      <label>Course<select aria-label="Course" value={courseId} disabled={busy} onChange={e=>changeCourse(e.target.value)}>{catalog.map(c=><option key={c.id} value={c.id}>{examLabel(c)}</option>)}</select></label><div className="dw-field">{code===NO_EXAM_CODE ? <><span>Answer key</span>{!keys[NO_EXAM_CODE]&&codes.length>1?<select aria-label="Answer key for uncoded sheet" value={keyCode} onChange={e=>chooseKey(e.target.value)}>{codes.map(c=><option key={c}>{c}</option>)}</select>:<b>{keyCode===NO_EXAM_CODE?'Configured':keyCode}</b>}</> : <><span>Fill threshold</span><b>0.30</b></>}{<button onClick={openExam} aria-label="Edit answer key"><ChevronRight size={13}/></button>}</div></section>
    <section className="dw-box dw-student"><Title icon={Contact}>Exam details</Title><b>{subject}</b><small>Form{size} · {exam.max_score} points · {code===NO_EXAM_CODE?code:'Code '+code}</small>{!file&&course?<label>Sample candidate<select value={paperId} onChange={e=>selectPaper(e.target.value)}>{group.map(p=><option key={p.id}>{p.id}</option>)}</select></label>:<small title={name}>{name}</small>}</section>
    <section className="dw-box dw-score"><Title icon={Trophy}>Grading result</Title><div><CircleCheck/><span><b>{result?'Score: '+format(result.final_score)+'/'+result.max_score:'Awaiting grading'}</b><small>{result?result.correct+'/'+size+' correct':'Grade a sheet to see its score'}</small></span></div></section>
    <section className="dw-box dw-key"><header><Title icon={ListChecks}>Answer key</Title>{result&&<button aria-pressed={onlyWrong} onClick={()=>setOnlyWrong(!onlyWrong)}>{onlyWrong?'Show all':'Incorrect only'}</button>}</header><div className="answer-matrix">{key.map((k,i)=>{const item=result?.items[i];const miss=item&&item.points===0;return (!onlyWrong||miss)&&<div key={i} className={miss?'miss':''} title={'Question '+(i+1)+': '+(item?.answer??'—')+' / '+k}><small>{i+1}</small><b>{k}</b></div>})}</div>{onlyWrong&&result?.correct===size&&<small>All answers are correct.</small>}</section>
    <section className="dw-box dw-stat"><Title icon={Activity}>Exam statistics</Title><div><span><Files/><b>{course?papers.length:size}</b><small>{course?'Sample sheets':'Questions per sheet'}</small></span><span><Layers/><b>{codes.filter(c=>c!==NO_EXAM_CODE).length}</b><small>Exam code</small></span><span><Timer/><b>{elapsed===null?'—':format(elapsed)+' s'}</b><small>Grading time</small></span></div></section>
    <section className="dw-box dw-chart"><Title icon={ChartColumn}>Class score distribution</Title>
      <ScoreDistribution key={exam.id} exam={exam} sample={originalKeys?papers.map(p=>p.correct):[]}/></section>
    <footer className="dw-footer"><span role="status" title={message}><Check/>{message||'Ready to grade'}</span><button disabled={!result} onClick={excel}><FileSpreadsheet/>Export Excel</button><button disabled={!result} onClick={()=>window.print()}><FileText/>Export PDF</button><button disabled={busy||!result||saved} onClick={()=>void run(true)}><Save/>{saved?'Saved':'Save results'}</button></footer>
    {confirm&&<dialog open className="dw-dialog"><Title icon={ScanLine}>Confirm sheet details</Title><p>Is this {size}-question sheet upright, with all four corners visible and exam code {code}?</p><label><input type="checkbox" checked={aligned} onChange={e=>setAligned(e.target.checked)}/> Image already aligned to 1200 × 1700 px</label><button onClick={()=>setConfirm(false)}><X size={14}/> Cancel</button><button onClick={()=>run(true)}>Confirm and grade</button></dialog>}
    {captureControls}
  </div>
}

