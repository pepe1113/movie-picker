import type { QueryPlanSnapshot, RecommendationRequest } from './domain.ts'
import type { CandidateMedia } from './tmdb.ts'

const summarize = (media: CandidateMedia) => ({
  id: media.id,
  title: media.media_type === 'movie' ? media.title : media.name,
  year: (media.media_type === 'movie'
    ? media.release_date
    : media.first_air_date
  ).slice(0, 4),
  votes: media.vote_count,
})

/** One row per request: what was asked, what was found, what was picked. */
export function createLogRecord(
  request: RecommendationRequest,
  durationMs: number,
  outcome:
    | { error: string }
    | {
        queryPlan: QueryPlanSnapshot
        candidates: CandidateMedia[]
        picks: CandidateMedia[]
        usedFallback: boolean
      },
): Record<string, unknown> {
  const base = {
    media_type: request.media_type,
    locale: request.locale,
    request_text: request.request,
    answers: request.answers ?? {},
    duration_ms: Math.round(durationMs),
  }
  if ('error' in outcome) return { ...base, error: outcome.error }
  return {
    ...base,
    query_plan: outcome.queryPlan,
    candidates: outcome.candidates.map(summarize),
    recommendations: outcome.picks.map(summarize),
    used_fallback: outcome.usedFallback,
  }
}
