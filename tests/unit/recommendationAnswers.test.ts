import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { emptyPlan } from '../../supabase/functions/recommend-movies/answers'
import {
  coordinateRecommendations,
  type CoordinatorConfig,
} from '../../supabase/functions/recommend-movies/orchestrator'
import {
  createQueryPlanSnapshot,
  validateRecommendationRequest,
  type RecommendationRequest,
} from '../../supabase/functions/recommend-movies/domain'
import { createLogRecord } from '../../supabase/functions/recommend-movies/logs'
import type { CandidateMedia } from '../../supabase/functions/recommend-movies/tmdb'

const config: CoordinatorConfig = {
  openaiApiKey: 'test-key',
  openaiBaseUrl: 'https://api.openai.test/v1',
  openaiModel: 'gpt-4o-mini',
  tmdbAccessToken: 'tmdb-token',
}

// Fixed clock so the era floors (current year minus 5) are deterministic.
const FIXED_NOW = new Date('2026-12-24T09:00:00Z')

function film(id: number, releaseDate = '2022-06-01') {
  return {
    adult: false,
    backdrop_path: null,
    genre_ids: [35],
    id,
    original_language: 'en',
    original_title: `Film ${id}`,
    overview: `Overview ${id}`,
    popularity: 10,
    poster_path: null,
    release_date: releaseDate,
    title: `Film ${id}`,
    video: false,
    vote_average: 7,
    vote_count: 5000,
  }
}

function show(id: number) {
  return {
    adult: false,
    backdrop_path: null,
    first_air_date: '2022-06-01',
    genre_ids: [35],
    id,
    name: `Show ${id}`,
    origin_country: ['US'],
    original_language: 'en',
    original_name: `Show ${id}`,
    overview: `Overview ${id}`,
    popularity: 10,
    poster_path: null,
    vote_average: 7,
    vote_count: 5000,
  }
}

const candidate = (id: number) =>
  ({ ...film(id), media_type: 'movie' }) as CandidateMedia

function json(data: unknown) {
  return new Response(JSON.stringify(data), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

function plannerReply(args: Record<string, unknown>) {
  return json({
    choices: [
      {
        message: {
          tool_calls: [
            {
              type: 'function',
              function: {
                name: 'plan_movie_search',
                arguments: JSON.stringify(args),
              },
            },
          ],
        },
      },
    ],
  })
}

const plannerBase = {
  intent_summary: '想看輕鬆的電影',
  hard_constraints: { exclude_genres: [] },
  soft_preferences: { include_genres: [], keywords: [], qualities: [] },
  people: [],
  people_match: 'any',
  display_labels: { hard: [], soft: [] },
}

/** Answers planner calls with `planner` and discover calls with `results`. */
function fakeFetch(
  results: (url: URL) => unknown[],
  planner: Record<string, unknown> = plannerBase,
) {
  return vi.fn<typeof fetch>(async (input) => {
    const url = String(input)
    if (url.includes('/chat/completions')) return plannerReply(planner)
    return json({ results: results(new URL(url)) })
  })
}

function discoverUrls(fetcher: ReturnType<typeof fakeFetch>) {
  return fetcher.mock.calls
    .map(([input]) => new URL(String(input)))
    .filter((url) => url.pathname.includes('/discover/'))
}

const many = () => Array.from({ length: 10 }, (_, i) => film(i + 1))
const few = () => [film(1), film(2)]

function request(
  overrides: Partial<RecommendationRequest> = {},
): RecommendationRequest {
  return {
    request: '',
    locale: 'en',
    media_type: 'movie',
    answers: { mood: 'relaxed' },
    ...overrides,
  }
}

function run(
  req: RecommendationRequest,
  fetcher: ReturnType<typeof fakeFetch>,
) {
  return coordinateRecommendations(
    req,
    config,
    new AbortController().signal,
    fetcher,
  )
}

describe('button answers', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(FIXED_NOW)
  })
  afterEach(() => vi.useRealTimers())

  it('skips the planner when only buttons are answered', async () => {
    const fetcher = fakeFetch(many)

    await run(request(), fetcher)

    const urls = fetcher.mock.calls.map(([input]) => String(input))
    expect(urls.some((url) => url.includes('/chat/completions'))).toBe(false)
    expect(discoverUrls(fetcher).length).toBeGreaterThan(0)
    for (const url of discoverUrls(fetcher)) {
      expect(url.searchParams.get('with_genres')).toBe('35|10751|16')
    }
  })

  it('applies the watch provider filter to every discover request', async () => {
    const fetcher = fakeFetch(few)

    await run(
      request({ answers: { mood: 'relaxed', providers: [8, 337] } }),
      fetcher,
    )

    const urls = discoverUrls(fetcher)
    // Few results make the widest tiers run too, so all three are covered.
    expect(
      new Set(urls.map((url) => url.searchParams.get('vote_count.gte'))),
    ).toEqual(new Set(['1000', '300', '100']))
    expect(urls).toHaveLength(6)
    for (const url of urls) {
      expect(url.searchParams.get('watch_region')).toBe('TW')
      expect(url.searchParams.get('with_watch_providers')).toBe('8|337')
      expect(url.searchParams.get('with_watch_monetization_types')).toBe(
        'flatrate',
      )
    }
  })

  it('sets the release window for recent and modern eras', async () => {
    const recent = fakeFetch(many)
    await run(request({ answers: { era: 'recent' } }), recent)
    for (const url of discoverUrls(recent)) {
      expect(url.searchParams.get('primary_release_date.gte')).toBe(
        '2021-01-01',
      )
      expect(url.searchParams.get('primary_release_date.lte')).toBeNull()
    }

    const modern = fakeFetch(many)
    await run(request({ answers: { era: 'modern' } }), modern)
    for (const url of discoverUrls(modern)) {
      expect(url.searchParams.get('primary_release_date.gte')).toBe(
        '2000-01-01',
      )
      expect(url.searchParams.get('primary_release_date.lte')).toBeNull()
    }
  })

  it('sets an upper release bound for the classic era', async () => {
    const fetcher = fakeFetch(() =>
      Array.from({ length: 10 }, (_, i) => film(i + 1, '1985-06-01')),
    )

    await run(request({ answers: { era: 'classic' } }), fetcher)

    for (const url of discoverUrls(fetcher)) {
      expect(url.searchParams.get('primary_release_date.lte')).toBe(
        '1999-12-31',
      )
      expect(url.searchParams.get('primary_release_date.gte')).toBeNull()
    }
  })

  it('sets the movie runtime ceiling from the runtime button', async () => {
    const under100 = fakeFetch(many)
    await run(
      request({ answers: { mood: 'relaxed', runtime: 'under_100' } }),
      under100,
    )
    for (const url of discoverUrls(under100)) {
      expect(url.searchParams.get('with_runtime.lte')).toBe('100')
      expect(url.searchParams.get('with_runtime.gte')).toBeNull()
    }

    const under120 = fakeFetch(many)
    await run(
      request({ answers: { mood: 'relaxed', runtime: 'under_120' } }),
      under120,
    )
    for (const url of discoverUrls(under120)) {
      expect(url.searchParams.get('with_runtime.lte')).toBe('120')
    }
  })

  it('ignores the runtime button for TV', async () => {
    const fetcher = fakeFetch(() =>
      Array.from({ length: 10 }, (_, i) => show(i + 1)),
    )

    await run(
      request({
        media_type: 'tv',
        answers: { mood: 'heartwarming', runtime: 'under_100' },
      }),
      fetcher,
    )

    const urls = discoverUrls(fetcher)
    expect(urls.length).toBeGreaterThan(0)
    for (const url of urls) {
      expect(url.pathname).toContain('/discover/tv')
      expect(url.searchParams.get('with_runtime.lte')).toBeNull()
    }
  })

  it('lets era buttons override conflicting years from the planner', async () => {
    const fetcher = fakeFetch(many, {
      ...plannerBase,
      hard_constraints: {
        exclude_genres: [],
        release_year_min: 1980,
        release_year_max: 1990,
      },
    })

    await run(
      request({
        request: '想看 1980 到 1990 年代的電影',
        answers: { era: 'recent' },
      }),
      fetcher,
    )

    for (const url of discoverUrls(fetcher)) {
      expect(url.searchParams.get('primary_release_date.gte')).toBe(
        '2021-01-01',
      )
      expect(url.searchParams.get('primary_release_date.lte')).toBeNull()
    }
  })

  it('asks for popular titles from 5000 votes up', async () => {
    const fetcher = fakeFetch(many)

    await run(
      request({ answers: { mood: 'relaxed', popularity: 'popular' } }),
      fetcher,
    )

    expect(discoverUrls(fetcher)[0]?.searchParams.get('vote_count.gte')).toBe(
      '5000',
    )
  })

  it('caps hidden titles at 1000 votes', async () => {
    const fetcher = fakeFetch(many)

    await run(
      request({ answers: { mood: 'relaxed', popularity: 'hidden' } }),
      fetcher,
    )

    const urls = discoverUrls(fetcher)
    expect(urls.length).toBeGreaterThan(0)
    for (const url of urls) {
      expect(url.searchParams.get('vote_count.lte')).toBe('1000')
    }
  })

  it('searches the mood genres when the planner gives a mood but no genre', async () => {
    const fetcher = fakeFetch(many, { ...plannerBase, mood: 'relaxed' })

    await run(request({ answers: undefined, request: '想看點輕鬆的' }), fetcher)

    for (const url of discoverUrls(fetcher)) {
      expect(url.searchParams.get('with_genres')).toBe('35|10751|16')
    }
  })

  it('keeps only the explicit genre the planner names', async () => {
    const fetcher = fakeFetch(many, {
      ...plannerBase,
      mood: 'relaxed',
      soft_preferences: {
        include_genres: [{ name: 'romance', source: 'explicit' }],
        keywords: [],
        qualities: [],
      },
    })

    await run(request({ answers: undefined, request: '想看愛情片' }), fetcher)

    for (const url of discoverUrls(fetcher)) {
      expect(url.searchParams.get('with_genres')).toBe('10749')
    }
  })
})

describe('request validation', () => {
  const base = { locale: 'en', media_type: 'movie' }

  it('accepts a button-only request with a mood', () => {
    expect(() =>
      validateRecommendationRequest({
        ...base,
        request: '',
        answers: { mood: 'relaxed' },
      }),
    ).not.toThrow()
  })

  it('rejects an empty request with no mood', () => {
    expect(() =>
      validateRecommendationRequest({ ...base, request: '' }),
    ).toThrow('recommendation request is invalid')
    expect(() =>
      validateRecommendationRequest({
        ...base,
        request: '',
        answers: { era: 'recent' },
      }),
    ).toThrow('recommendation request is invalid')
  })

  it('rejects an unknown provider id', () => {
    expect(() =>
      validateRecommendationRequest({
        ...base,
        request: '想看電影',
        answers: { providers: [999] },
      }),
    ).toThrow('recommendation request is invalid')
  })

  it('rejects unknown answer keys', () => {
    expect(() =>
      validateRecommendationRequest({
        ...base,
        request: '想看電影',
        answers: { mood: 'relaxed', color: 'blue' },
      }),
    ).toThrow('recommendation request is invalid')
  })
})

describe('recommendation log records', () => {
  it('keeps text, answers, candidates and picks for a success', () => {
    const req = request({
      request: '想看輕鬆的',
      answers: { mood: 'relaxed', providers: [8] },
    })
    const picks = [candidate(1)]

    const record = createLogRecord(req, 123.4, {
      queryPlan: createQueryPlanSnapshot('movie', emptyPlan(), [], []),
      candidates: [candidate(1), candidate(2)],
      picks,
      usedFallback: false,
    })

    expect(record).toMatchObject({
      request_text: '想看輕鬆的',
      answers: { mood: 'relaxed', providers: [8] },
      duration_ms: 123,
      candidates: [
        { id: 1, title: 'Film 1', year: '2022', votes: 5000 },
        { id: 2, title: 'Film 2', year: '2022', votes: 5000 },
      ],
      recommendations: [{ id: 1, title: 'Film 1', year: '2022', votes: 5000 }],
      used_fallback: false,
    })
    expect(record).toHaveProperty('query_plan')
    expect(record).not.toHaveProperty('error')
  })

  it('keeps the error for a failure and omits the results', () => {
    const record = createLogRecord(request(), 50, {
      error: 'TMDB Discover request failed',
    })

    expect(record).toMatchObject({
      error: 'TMDB Discover request failed',
      duration_ms: 50,
      request_text: '',
    })
    expect(record).not.toHaveProperty('candidates')
    expect(record).not.toHaveProperty('recommendations')
  })

  it('stores no user id', () => {
    const record = createLogRecord(request(), 10, {
      queryPlan: createQueryPlanSnapshot('movie', emptyPlan(), [], []),
      candidates: [],
      picks: [],
      usedFallback: true,
    })

    expect(Object.keys(record).some((key) => /user/i.test(key))).toBe(false)
  })
})
