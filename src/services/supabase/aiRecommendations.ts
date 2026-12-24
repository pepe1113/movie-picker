import { z } from 'zod'
import type { MediaType } from '@/services/tmdb/types'
import {
  RECOMMENDATION_DEADLINE_MS,
  RecommendationRequestError,
  type ContextRecommendationResponse,
  type PickerAnswers,
} from './aiRecommendationContract'
import { getSupabaseClient } from './client'

export {
  MAX_MOVIE_REQUEST_LENGTH,
  RECOMMENDATION_DEADLINE_MS,
  RecommendationRequestError,
} from './aiRecommendationContract'
export type {
  ContextRecommendation,
  ContextRecommendationResponse,
  QueryPlanSnapshot,
  RecommendationErrorCode,
} from './aiRecommendationContract'

const QUERY_PLAN_ACCEPT = 'application/vnd.movie-picker.query-plan+json'

const queryPlanSchema = z
  .object({
    schema_version: z.literal(1),
    hard_constraints: z
      .object({
        exclude_genres: z.array(z.string()),
        exclude_keywords: z.array(
          z
            .object({
              lookup_name: z.string(),
              display_label: z.string(),
            })
            .strict(),
        ),
        runtime_min: z.number().int().nullable(),
        runtime_max: z.number().int().nullable(),
        release_year_min: z.number().int().nullable(),
        release_year_max: z.number().int().nullable(),
        original_language: z.string().nullable(),
        origin_country: z.string().nullable(),
      })
      .strict(),
    soft_preferences: z
      .object({
        include_genres: z.array(
          z
            .object({
              name: z.string(),
              source: z.enum(['explicit', 'inferred']),
            })
            .strict(),
        ),
        keywords: z.array(
          z
            .object({
              lookup_name: z.string(),
              display_label: z.string(),
              source: z.enum(['explicit', 'inferred']),
            })
            .strict(),
        ),
        qualities: z.array(z.string()),
      })
      .strict(),
    people: z.array(
      z
        .object({
          id: z.number().int().positive(),
          name: z.string(),
          role: z.enum(['cast', 'director', 'writer', 'producer']),
        })
        .strict(),
    ),
    people_match: z.enum(['any', 'all']),
  })
  .strict()

const mediaBase = {
  adult: z.boolean(),
  backdrop_path: z.string().nullable(),
  genre_ids: z.array(z.number().int()),
  id: z.number().int().positive(),
  original_language: z.string(),
  overview: z.string(),
  popularity: z.number().finite(),
  poster_path: z.string().nullable(),
  vote_average: z.number().finite(),
  vote_count: z.number().int().nonnegative(),
}

const movieSchema = z
  .object({
    ...mediaBase,
    media_type: z.literal('movie'),
    original_title: z.string(),
    release_date: z.string(),
    title: z.string().min(1),
    video: z.boolean(),
  })
  .strict()

const tvSchema = z
  .object({
    ...mediaBase,
    first_air_date: z.string(),
    media_type: z.literal('tv'),
    name: z.string().min(1),
    origin_country: z.array(z.string()),
    original_name: z.string(),
  })
  .strict()

const responseSchema: z.ZodType<ContextRecommendationResponse> = z
  .object({
    media_type: z.enum(['movie', 'tv']),
    query_plan: queryPlanSchema.optional(),
    direction: z
      .object({
        summary: z.string().trim().min(1),
        labels: z.array(
          z
            .object({
              text: z.string().trim().min(1),
              kind: z.enum(['hard', 'soft']),
            })
            .strict(),
        ),
      })
      .strict(),
    recommendations: z
      .array(
        z
          .object({
            media_id: z.number().int().positive(),
            reason: z.string().trim().min(1).optional(),
            kind: z.enum(['primary', 'wildcard']),
            media_snapshot: z.discriminatedUnion('media_type', [
              movieSchema,
              tvSchema,
            ]),
          })
          .strict(),
      )
      .max(5),
    provider: z.enum(['openai', 'openrouter']),
    model: z.string().min(1),
    used_fallback: z.boolean(),
  })
  .strict()

async function parseFunctionError(error: unknown) {
  const context =
    typeof error === 'object' && error !== null && 'context' in error
      ? error.context
      : undefined
  if (context instanceof Response) {
    const payload = (await context
      .clone()
      .json()
      .catch(() => null)) as {
      error?: unknown
      condition?: unknown
    } | null
    if (
      payload &&
      (payload.error === 'media_type_mismatch' ||
        payload.error === 'unresolved_person' ||
        payload.error === 'unresolved_keyword')
    ) {
      return new RecommendationRequestError(
        payload.error,
        typeof payload.condition === 'string' ? payload.condition : undefined,
      )
    }
  }
  return new RecommendationRequestError('unknown')
}

export async function requestContextRecommendations(
  request: string,
  locale: 'zh-TW' | 'en',
  mediaType: MediaType,
  signal?: AbortSignal,
  answers?: PickerAnswers,
): Promise<ContextRecommendationResponse> {
  const { data, error } = await getSupabaseClient().functions.invoke<unknown>(
    'recommend-movies',
    {
      body: {
        request: request.trim(),
        locale,
        media_type: mediaType,
        ...(answers ? { answers } : {}),
      },
      headers: { Accept: QUERY_PLAN_ACCEPT },
      signal,
      timeout: RECOMMENDATION_DEADLINE_MS,
    },
  )

  if (error) throw await parseFunctionError(error)

  const result = responseSchema.safeParse(data)
  if (!result.success) {
    throw new Error('AI recommendation response has an invalid structure')
  }
  return result.data
}
