import {
  genresFor,
  type ContextPlan,
  type MediaType,
  type Mood,
  type RecommendationRequest,
} from './domain.ts'

const MOOD_LABELS: Record<Mood, { 'zh-TW': string; en: string }> = {
  relaxed: { 'zh-TW': '輕鬆好笑', en: 'Light and funny' },
  heartwarming: { 'zh-TW': '溫暖療癒', en: 'Warm and comforting' },
  thrilling: { 'zh-TW': '刺激緊張', en: 'Exciting and tense' },
  romantic: { 'zh-TW': '浪漫', en: 'Romantic' },
  mind_bending: { 'zh-TW': '燒腦', en: 'Mind-bending' },
}

/** TMDB has no mood filter, so each mood searches the genres that carry it. */
const MOOD_GENRES: Record<Mood, Record<MediaType, string[]>> = {
  relaxed: {
    movie: ['comedy', 'family', 'animation'],
    tv: ['comedy', 'family'],
  },
  heartwarming: {
    movie: ['family', 'animation', 'drama'],
    tv: ['family', 'drama'],
  },
  thrilling: {
    movie: ['action', 'thriller', 'adventure'],
    tv: ['action_adventure', 'crime'],
  },
  // TMDB has no romance genre for TV; rerank picks the romantic dramas.
  romantic: { movie: ['romance'], tv: ['drama'] },
  mind_bending: {
    movie: ['mystery', 'thriller', 'science_fiction'],
    tv: ['mystery', 'sci_fi_fantasy'],
  },
}

/** The plan for a request answered only with buttons; needs no model call. */
export function emptyPlan(): ContextPlan {
  return {
    intent_summary: '',
    hard_constraints: { exclude_genre_ids: [], exclude_keywords: [] },
    soft_preferences: { include_genres: [], keywords: [], qualities: [] },
    people: [],
    people_match: 'any',
    display_labels: { hard: [], soft: [] },
    discover_plan: {
      include_genres: [],
      exclude_genre_ids: [],
      exclude_keywords: [],
      keywords: [],
    },
  }
}

/** Applies the button answers; they win over anything read from the text. */
export function applyAnswers(
  request: RecommendationRequest,
  original: ContextPlan,
  currentYear = new Date().getFullYear(),
): ContextPlan {
  const { answers, media_type: mediaType, locale } = request
  let plan = original

  const limits: Partial<ContextPlan['hard_constraints']> = {}
  if (answers?.era) {
    limits.release_year_min = {
      recent: currentYear - 5,
      modern: 2000,
      classic: undefined,
    }[answers.era]
    limits.release_year_max = answers.era === 'classic' ? 1999 : undefined
  }
  if (answers?.runtime && mediaType === 'movie') {
    limits.runtime_min = undefined
    limits.runtime_max = answers.runtime === 'under_100' ? 100 : 120
  }
  plan = {
    ...plan,
    hard_constraints: { ...plan.hard_constraints, ...limits },
    discover_plan: { ...plan.discover_plan, ...limits },
  }

  const mood = answers?.mood ?? plan.mood
  if (!mood) return plan

  const label = MOOD_LABELS[mood][locale]
  const { qualities } = plan.soft_preferences
  const namesConcept =
    plan.discover_plan.include_genres.length > 0 ||
    plan.discover_plan.keywords.length > 0 ||
    plan.people.length > 0
  const genres = genresFor(mediaType)
  const source = answers?.mood ? ('explicit' as const) : ('inferred' as const)
  return {
    ...plan,
    intent_summary:
      plan.intent_summary ||
      (locale === 'zh-TW'
        ? `想看${label}的${mediaType === 'movie' ? '電影' : '影集'}`
        : `${label} ${mediaType === 'movie' ? 'movies' : 'shows'}`),
    soft_preferences: {
      ...plan.soft_preferences,
      qualities:
        answers?.mood && !qualities.includes(label)
          ? [label, ...qualities].slice(0, 3)
          : qualities,
    },
    discover_plan: {
      ...plan.discover_plan,
      include_genres: namesConcept
        ? plan.discover_plan.include_genres
        : MOOD_GENRES[mood][mediaType]
            .map((name) => ({ id: genres[name]!, source }))
            .filter(
              ({ id }) => !plan.discover_plan.exclude_genre_ids.includes(id),
            ),
    },
  }
}
