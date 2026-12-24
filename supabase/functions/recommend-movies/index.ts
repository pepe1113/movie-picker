import { createClient } from 'npm:@supabase/supabase-js@2'
import { corsHeaders } from 'npm:@supabase/supabase-js@2/cors'
import {
  createQueryPlanSnapshot,
  hasMediaTypeMismatch,
  validateRecommendationRequest,
  wantsQueryPlan,
} from './domain.ts'
import {
  coordinateRecommendations,
  RecommendationConditionError,
  RecommendationStageError,
  type CoordinatorConfig,
} from './orchestrator.ts'
import {
  anonymousDailyLimit,
  consumeAnonymousQuota,
  getOptionalUserId,
  hasUserAuthorization,
} from './access.ts'
import {
  createHistoryRecord,
  saveAuthenticatedHistory,
  saveHistoryInBackground,
} from './history.ts'
import { createLogRecord } from './logs.ts'

declare const EdgeRuntime: {
  waitUntil(promise: Promise<unknown>): void
}

const DEADLINE_MS = 30_000

function jsonResponse(
  body: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {},
) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      'Content-Type': 'application/json',
      ...extraHeaders,
    },
  })
}

function getRequiredEnv(name: string) {
  const value = Deno.env.get(name)
  if (!value) throw new Error(`Missing required secret: ${name}`)
  return value
}

function getCoordinatorConfig(): CoordinatorConfig {
  return {
    openaiApiKey: getRequiredEnv('OPENAI_API_KEY'),
    openaiBaseUrl: getRequiredEnv('OPENAI_BASE_URL'),
    openaiModel: getRequiredEnv('OPENAI_MODEL'),
    openrouterApiKey: Deno.env.get('OPENROUTER_API_KEY'),
    omdbApiKey: Deno.env.get('OMDB_API_KEY'),
    tmdbAccessToken: getRequiredEnv('TMDB_ACCESS_TOKEN'),
  }
}

async function handleRecommendation(req: Request, signal: AbortSignal) {
  let request
  try {
    request = validateRecommendationRequest(await req.json())
  } catch (error) {
    return jsonResponse(
      { error: error instanceof Error ? error.message : 'Invalid request' },
      400,
    )
  }

  if (hasMediaTypeMismatch(request)) {
    return jsonResponse({ error: 'media_type_mismatch' }, 422)
  }

  const authorization = req.headers.get('Authorization')
  const supabaseUrl = getRequiredEnv('SUPABASE_URL')
  const anonKey = getRequiredEnv('SUPABASE_ANON_KEY')
  const hasUserToken = hasUserAuthorization(
    authorization,
    req.headers.get('apikey'),
    anonKey,
  )
  const userClient = hasUserToken
    ? createClient(supabaseUrl, getRequiredEnv('SUPABASE_ANON_KEY'), {
        global: { headers: { Authorization: authorization! } },
      })
    : null
  const userId = await getOptionalUserId(userClient)

  if (hasUserToken && !userId) {
    return jsonResponse({ error: 'Invalid or expired authentication' }, 401)
  }

  const serviceClient = createClient(
    supabaseUrl,
    getRequiredEnv('SUPABASE_SERVICE_ROLE_KEY'),
  )
  if (!userId) {
    if (Deno.env.get('ANONYMOUS_RECOMMENDATIONS_ENABLED') === 'false') {
      return jsonResponse({ error: 'Anonymous recommendations disabled' }, 503)
    }
    try {
      const allowed = await consumeAnonymousQuota(
        serviceClient,
        anonymousDailyLimit(Deno.env.get('ANONYMOUS_DAILY_LIMIT')),
      )
      if (!allowed) {
        return jsonResponse({ error: 'Anonymous daily limit reached' }, 429, {
          'Retry-After': '86400',
        })
      }
    } catch (error) {
      console.error('anonymous recommendation quota failed', error)
      return jsonResponse(
        { error: 'Anonymous recommendations unavailable' },
        503,
      )
    }
  }

  const startedAt = performance.now()
  const saveLog = (outcome: Parameters<typeof createLogRecord>[2]) => {
    const record = createLogRecord(
      request,
      performance.now() - startedAt,
      outcome,
    )
    saveHistoryInBackground(
      (task) => EdgeRuntime.waitUntil(task),
      async () => {
        const { error } = await serviceClient
          .from('recommendation_logs')
          .insert(record)
        if (error) throw error
      },
      (error) => console.error('recommendation log insert failed', error),
    )
  }

  let result
  try {
    result = await coordinateRecommendations(
      request,
      getCoordinatorConfig(),
      signal,
    )
  } catch (error) {
    saveLog({
      error:
        error instanceof RecommendationConditionError
          ? `${error.code}: ${error.condition}`
          : error instanceof Error
            ? error.message
            : 'unknown',
    })
    if (error instanceof RecommendationConditionError) {
      return jsonResponse(
        { error: error.code, condition: error.condition },
        422,
      )
    }
    if (error instanceof RecommendationStageError) {
      console.error(error.message, error.cause)
      const message =
        error.stage === 'plan'
          ? 'Unable to plan recommendations. Please retry.'
          : 'Unable to find matching titles. Please retry.'
      return jsonResponse({ error: message }, signal.aborted ? 504 : 502)
    }
    throw error
  }

  const queryPlan = createQueryPlanSnapshot(
    request.media_type,
    result.plan,
    result.resolvedPeople,
    result.resolvedKeywords,
  )
  saveLog({
    queryPlan,
    candidates: result.candidates,
    picks: result.recommendations.map((item) => item.media_snapshot),
    usedFallback: result.usedFallback,
  })
  saveAuthenticatedHistory(
    userId,
    (task) => EdgeRuntime.waitUntil(task),
    async (verifiedUserId) => {
      const historyRecord = createHistoryRecord(
        verifiedUserId,
        request.media_type,
        result.plan,
        queryPlan,
        result.candidates.map((media) => media.id),
        result.recommendations,
        result.resolvedPeople,
        result.resolvedKeywords,
        result.provider,
        result.model,
      )
      const { error } = await userClient!
        .from('ai_recommendation_runs')
        .insert(historyRecord)
      if (error) throw error
    },
  )

  return jsonResponse({
    media_type: request.media_type,
    ...(wantsQueryPlan(req.headers.get('Accept'))
      ? { query_plan: queryPlan }
      : {}),
    direction: {
      summary: result.plan.intent_summary,
      labels: [
        ...result.plan.display_labels.hard.map((text) => ({
          text,
          kind: 'hard',
        })),
        ...result.plan.display_labels.soft.map((text) => ({
          text,
          kind: 'soft',
        })),
      ],
    },
    recommendations: result.recommendations,
    provider: result.provider,
    model: result.model,
    used_fallback: result.usedFallback,
  })
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }
  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405)
  }

  const controller = new AbortController()
  const abortFromClient = () => controller.abort(req.signal.reason)
  req.signal.addEventListener('abort', abortFromClient, { once: true })
  const deadline = setTimeout(
    () => controller.abort(new Error('recommendation deadline exceeded')),
    DEADLINE_MS,
  )

  try {
    return await handleRecommendation(req, controller.signal)
  } catch (error) {
    console.error('recommend-movies failed', error)
    return jsonResponse({ error: 'Recommendation request failed' }, 500)
  } finally {
    clearTimeout(deadline)
    req.signal.removeEventListener('abort', abortFromClient)
  }
})
