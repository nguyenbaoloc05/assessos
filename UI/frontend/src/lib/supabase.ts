import { createClient, type SupabaseClient } from '@supabase/supabase-js'

const supabaseUrl = (import.meta.env.VITE_SUPABASE_URL ?? '').trim().replace(/\/+$/, '')
const supabaseAnonKey = (import.meta.env.VITE_SUPABASE_ANON_KEY ?? '').trim()
export const STORAGE_BUCKET = (import.meta.env.VITE_SUPABASE_STORAGE_BUCKET ?? 'exam-sheets').trim()

export const isSupabaseConfigured = Boolean(supabaseUrl && supabaseAnonKey)

export const supabase: SupabaseClient | null = isSupabaseConfigured
  ? createClient(supabaseUrl, supabaseAnonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    })
  : null

function encodePath(path: string): string {
  return path
    .replace(/^\/+/, '')
    .split('/')
    .map(segment => encodeURIComponent(segment))
    .join('/')
}

function sanitizeFilename(name: string): string {
  const cleaned = name.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._]+|[._]+$/g, '')
  return (cleaned || 'sheet.jpg').slice(0, 100)
}

function randomToken(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID().slice(0, 12)
  const bytes = crypto.getRandomValues(new Uint8Array(6))
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
}

export function storagePublicUrl(storagePath: string): string {
  const clean = storagePath.replace(/^\/+/, '')
  if (!supabaseUrl) return '/api/exam-files/' + clean.replace(/^samples\//, '')
  return `${supabaseUrl}/storage/v1/object/public/${STORAGE_BUCKET}/${encodePath(clean)}`
}

export function sampleStoragePath(route: string): string {
  return 'samples/' + route.replace(/^\/+/, '')
}

export function samplePublicUrl(route: string): string {
  const clean = route.replace(/^\/+/, '')
  if (!supabaseUrl) return '/api/exam-files/' + clean
  return storagePublicUrl(sampleStoragePath(clean))
}

export async function uploadSheetToStorage(file: File, prefix: string): Promise<string> {
  if (!supabase) {
    throw new Error('Supabase Storage is not configured.')
  }
  const cleanPrefix = prefix.replace(/^\/+|\/+$/g, '')
  const objectPath = `${cleanPrefix}/${randomToken()}_${sanitizeFilename(file.name)}`
  const contentType = file.type || (file.name.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg')

  const { error } = await supabase.storage.from(STORAGE_BUCKET).upload(objectPath, file, {
    contentType,
    upsert: true,
    cacheControl: '31536000',
  })
  if (error) {
    throw new Error(`Could not upload answer sheet to storage: ${error.message}`)
  }
  return objectPath
}
