import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import bigData from '../../../exam_folders/Big_Data_Form20/dataset.json'
import dataScience from '../../../exam_folders/Data_Science_and_Artificial_Intelligence_Form20/dataset.json'
import graphic from '../../../exam_folders/Graphic_Design_Form40/dataset.json'
import marketing from '../../../exam_folders/Marketing_Research_Form40/dataset.json'
import machineLearning from '../../../exam_folders/Machine_Learning_Form40/dataset.json'

export const NO_EXAM_CODE = 'No exam code'
const API_BASE = (import.meta.env.VITE_API_BASE_URL ?? '/api').trim().replace(/\/+$/, '')
const SUPABASE_URL = (import.meta.env.VITE_SUPABASE_URL ?? '').trim().replace(/\/+$/, '')
const SUPABASE_KEY = (import.meta.env.VITE_SUPABASE_ANON_KEY ?? '').trim()
export const STORAGE_BUCKET = (import.meta.env.VITE_SUPABASE_STORAGE_BUCKET ?? 'exam-sheets').trim()
export const isSupabaseConfigured = Boolean(SUPABASE_URL && SUPABASE_KEY)

const supabase: SupabaseClient | null = isSupabaseConfigured
  ? createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { persistSession: false, autoRefreshToken: false } })
  : null

export type Assessment = {
  id: string
  course: string
  title: string
  size: number
  max_score: 10 | 100
  keys: Record<string, string[]>
  revision: number
}

export type GradeItem = {
  question: number
  answer: string | null
  correct_answer: string
  status: string
  points: number
}

export type GradeResult = {
  max_score: number
  correct: number
  final_score: number
  items: GradeItem[]
}

export type GradeResponse = {
  exam_code: string
  grade: GradeResult
  annotated_sheet?: string
  original_url?: string
  reviewed_questions?: number[]
}

export type BatchSummary = {
  id: string
  name: string
  created_at: string
  total: number
  graded: number
  errors: number
  average: number | null
  included_in_batch?: number
}

export type SavedPaper = {
  path: string
  code: string
  answer_code: string
  status: 'graded' | 'error' | 'pending'
  error: string | null
  score: number | null
  correct: number | null
  graded_at: string | null
}

export type BatchDetail = {
  id: string
  name: string
  exam: Assessment
  papers: SavedPaper[]
}

export type HistoryFolder = {
  id: string
  exam_id: string
  course: string
  title: string
  size: number
  max_score: number
  name: string
  created_at: string
  trashed_at: string | null
  total: number
  graded: number
  errors: number
  average: number | null
}

export type CorrectionEntry = {
  answer: string | null
  status: 'VALID' | 'BLANK' | 'MULTIPLE'
  reason: string
}

export type OmrState = 'valid' | 'wrong' | 'uncertain' | 'blank'

export const courses = {
  'data-science-ai': {
    name: 'Data Science and Artificial Intelligence',
    folder: 'Data_Science_and_Artificial_Intelligence_Form20',
    size: 20,
    data: dataScience,
    codeFolders: false,
  },
  graphic: { name: 'Graphic Design', folder: 'Graphic_Design_Form40', size: 40, data: graphic, codeFolders: true },
  marketing: { name: 'Marketing Research', folder: 'Marketing_Research_Form40', size: 40, data: marketing, codeFolders: false },
  'big-data': { name: 'Big Data', folder: 'Big_Data_Form20', size: 20, data: bigData, codeFolders: true },
  'machine-learning': {
    name: 'Machine Learning',
    folder: 'Machine_Learning_Form40',
    size: 40,
    data: machineLearning,
    codeFolders: false,
  },
}

export type CourseId = keyof typeof courses

export function sampleId(exam: Assessment): CourseId | undefined {
  if (!Object.hasOwn(courses, exam.id)) return undefined
  const id = exam.id as CourseId
  return courses[id].size === exam.size ? id : undefined
}

export function paperPath(course: CourseId, paper: { id: string; code: string }): string {
  return (courses[course].codeFolders ? `${paper.code}/` : '') + `${paper.id}.png`
}

export function courseForPath(path: string): CourseId | undefined {
  const parts = path.split('/')
  const parent = parts.at(-2)
  const stem = parts.at(-1)?.replace(/\.(png|jpe?g)$/i, '').toUpperCase()
  const ids = Object.keys(courses) as CourseId[]
  const named = ids.find(id => parts.some(p => p.toLowerCase() === courses[id].folder.toLowerCase()))
  if (named) return named
  const byCode = ids.filter(id => parent && Object.hasOwn(courses[id].data.keys, parent))
  if (byCode.length === 1) return byCode[0]
  return ids.find(id => courses[id].data.students.some(s => s.id === stem))
}

export function apiUrl(path: string): string {
  return `${API_BASE}/${path.replace(/^\/+/, '')}`
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(apiUrl(path), init)
  if (!res.ok) {
    const data = await res.json().catch(() => null)
    throw new Error(typeof data?.detail === 'string' ? data.detail : `Request failed (${res.status}).`)
  }
  return res.json()
}

export const jsonRequest = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
})

export const errorText = (e: unknown) => (e instanceof Error ? e.message : 'Could not reach the server.')
export const formatScore = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0$/, ''))
export const examTitle = (exam: Assessment) => (Object.hasOwn(courses, exam.id) && exam.title === 'Practice exam' ? '' : exam.title)
export const examLabel = (exam: Assessment) => [exam.course, examTitle(exam)].filter(Boolean).join(' · ')
export const batchName = () => 'Batch · ' + new Date().toLocaleString()

export function classifyOmr(status: string, points: number): OmrState {
  const s = status.toUpperCase()
  if (s === 'UNCERTAIN') return 'uncertain'
  if (s === 'BLANK') return 'blank'
  if (s === 'MULTIPLE') return 'wrong'
  return points > 0 ? 'valid' : 'wrong'
}

export function newBatchId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const b = crypto.getRandomValues(new Uint8Array(16))
  b[6] = (b[6] & 0x0f) | 0x40
  b[8] = (b[8] & 0x3f) | 0x80
  const h = Array.from(b, x => x.toString(16).padStart(2, '0')).join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

function encodeStorage(path: string): string {
  return path.replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/')
}

export const sampleStoragePath = (route: string) => 'samples/' + route.replace(/^\/+/, '')

export function samplePublicUrl(route: string): string {
  const clean = route.replace(/^\/+/, '')
  if (!SUPABASE_URL) return apiUrl('exam-files/' + clean)
  return `${SUPABASE_URL}/storage/v1/object/public/${STORAGE_BUCKET}/${encodeStorage(sampleStoragePath(clean))}`
}

export async function uploadSheetToStorage(file: File, prefix: string): Promise<string> {
  if (!supabase) throw new Error('Supabase Storage is not configured.')
  const safeName = (file.name.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._]+|[._]+$/g, '') || 'sheet.jpg').slice(0, 100)
  const objectPath = `${prefix.replace(/^\/+|\/+$/g, '')}/${newBatchId().slice(0, 12)}_${safeName}`
  const contentType = file.type || (file.name.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg')
  const { error } = await supabase.storage.from(STORAGE_BUCKET).upload(objectPath, file, {
    contentType,
    upsert: true,
    cacheControl: '31536000',
  })
  if (error) throw new Error(`Storage upload failed: ${error.message}`)
  return objectPath
}

export async function downloadWorkbook(filename: string, sheetName: string, rows: (string | number | null)[][], csv = false) {
  const { Workbook } = await import('exceljs')
  const wb = new Workbook()
  const ws = wb.addWorksheet(sheetName)
  rows.forEach(r => ws.addRow(r))
  ws.columns.forEach(col => {
    col.width = 20
  })
  const buf = csv ? await wb.csv.writeBuffer() : await wb.xlsx.writeBuffer()
  const blob = new Blob([buf], { type: csv ? 'text/csv;charset=utf-8' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
