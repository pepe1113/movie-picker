import type { MediaType } from '@/services/tmdb/types'
import { getSupabaseClient } from './client'

export interface LoggedMedia {
  id: number
  title: string
  year: string
  votes: number
}

export interface LoggedAnswers {
  mood?: string
  runtime?: string
  era?: string
  popularity?: string
  providers?: number[]
}

export interface RecommendationLog {
  id: string
  created_at: string
  media_type: MediaType
  request_text: string
  answers: LoggedAnswers
  query_plan: unknown
  candidates: LoggedMedia[]
  recommendations: LoggedMedia[]
  used_fallback: boolean
  error: string | null
  duration_ms: number
}

export class AdminRequiredError extends Error {
  constructor() {
    super('Admin role required')
    this.name = 'AdminRequiredError'
  }
}

export async function listRecommendationLogs() {
  const client = getSupabaseClient()
  // Refresh so a newly granted role reaches the JWT that RLS reads.
  const { data: auth, error: authError } = await client.auth.refreshSession()
  if (authError) throw new Error(authError.message)
  // RLS returns zero rows to non-admins, so check the role to tell them apart from "no logs".
  if (auth.user?.app_metadata.role !== 'admin') throw new AdminRequiredError()

  const { data, error } = await client
    .from('recommendation_logs')
    .select(
      'id, created_at, media_type, request_text, answers, query_plan, candidates, recommendations, used_fallback, error, duration_ms',
    )
    .order('created_at', { ascending: false })
    .limit(100)
  if (error) throw new Error(error.message)

  return (data ?? []) as RecommendationLog[]
}
