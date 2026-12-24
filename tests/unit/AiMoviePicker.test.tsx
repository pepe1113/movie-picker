import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { I18nextProvider } from 'react-i18next'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { MediaItem, Movie, TvShow } from '@/services/tmdb/types'
import { requestContextRecommendations } from '@/services/supabase/aiRecommendations'
import { useAuthStore } from '@/stores/authStore'
import { usePickerStore } from '@/stores/pickerStore'

vi.mock('@/services/supabase/aiRecommendations', () => ({
  MAX_MOVIE_REQUEST_LENGTH: 500,
  RECOMMENDATION_DEADLINE_MS: 31_000,
  RecommendationRequestError: class RecommendationRequestError extends Error {},
  requestContextRecommendations: vi.fn(),
}))

vi.mock('@/components/features/ai-picker/AiRecommendationCarousel', () => ({
  AiRecommendationCarousel: ({
    recommendations,
  }: {
    recommendations: Array<{ movie: MediaItem; reason?: string }>
  }) => (
    <div>
      {recommendations.map((item) => (
        <article key={`${item.movie.media_type ?? 'movie'}:${item.movie.id}`}>
          <h3>
            {item.movie.media_type === 'tv'
              ? item.movie.name
              : item.movie.title}
          </h3>
          <p>{item.reason ?? item.movie.overview}</p>
        </article>
      ))}
    </div>
  ),
}))

beforeAll(() => {
  vi.stubGlobal('localStorage', {
    getItem: vi.fn(() => 'zh-TW'),
    setItem: vi.fn(),
    removeItem: vi.fn(),
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.clearAllMocks()
  usePickerStore.setState({ providers: [] })
  useAuthStore.setState({
    user: null,
    isAuthenticated: false,
    isLoading: false,
    error: null,
  })
})

function movie(id: number, title = `Movie ${id}`): Movie {
  return {
    adult: false,
    backdrop_path: null,
    genre_ids: [35],
    id,
    media_type: 'movie',
    original_language: 'en',
    original_title: title,
    overview: `Overview ${id}`,
    popularity: 10,
    poster_path: null,
    release_date: '2026-01-01',
    title,
    video: false,
    vote_average: 8,
    vote_count: 100,
  }
}

function tv(id: number, name = `Show ${id}`): TvShow {
  return {
    adult: false,
    backdrop_path: null,
    first_air_date: '2026-01-01',
    genre_ids: [35],
    id,
    media_type: 'tv',
    name,
    origin_country: ['JP'],
    original_language: 'ja',
    original_name: name,
    overview: `TV Overview ${id}`,
    popularity: 10,
    poster_path: null,
    vote_average: 8,
    vote_count: 100,
  }
}

function result(
  overrides: Partial<{
    media_type: 'movie' | 'tv'
    recommendations: Array<{
      media_id: number
      reason?: string
      kind: 'primary' | 'wildcard'
      media_snapshot: MediaItem
    }>
    used_fallback: boolean
  }> = {},
) {
  return {
    media_type: 'movie' as const,
    query_plan: {
      schema_version: 1 as const,
      hard_constraints: {
        exclude_genres: ['horror'],
        exclude_keywords: [],
        runtime_min: null,
        runtime_max: null,
        release_year_min: null,
        release_year_max: null,
        original_language: null,
        origin_country: null,
      },
      soft_preferences: {
        include_genres: [],
        keywords: [],
        qualities: ['輕鬆'],
      },
      people: [],
      people_match: 'any' as const,
    },
    direction: {
      summary: '今晚以輕鬆、好理解的作品轉換心情',
      labels: [{ text: '錯誤的 AI 標籤', kind: 'hard' as const }],
    },
    recommendations: [
      {
        media_id: 1,
        reason: '喜劇類型適合現在轉換心情。',
        kind: 'primary' as const,
        media_snapshot: movie(1, 'Context Pick'),
      },
    ],
    provider: 'openai' as const,
    model: 'gpt-4o-mini',
    used_fallback: false,
    ...overrides,
  }
}

function authenticate() {
  useAuthStore.setState({
    user: {
      uid: 'user-id',
      email: 'user@example.com',
      displayName: 'User',
      photoURL: null,
    },
    isAuthenticated: true,
    isLoading: false,
    error: null,
  })
}

const requestTemplates = [
  [
    '找回工作動力',
    '最近工作很挫折，想看能讓我重新找回工作動力、靠努力突破困境的故事。',
  ],
  ['下班放鬆', '下班很累，想看輕鬆溫暖、不要沉重也不要恐怖的。'],
  ['約會甜蜜', '想看適合情侶約會的浪漫喜劇，甜蜜、有趣，不要悲傷的愛情故事。'],
  ['燒腦反轉', '想看有巧妙反轉、需要動腦的懸疑故事，不要恐怖。'],
  ['平靜療癒', '想看節奏慢、讓人平靜療癒的日語作品，不要暴力和恐怖。'],
  ['韓國犯罪', '想看口碑很好的韓國犯罪驚悚。'],
  ['影展佳作', '想看近十年評價很高的劇情作品，最好是影展常客。'],
  ['冷門好片', '想看冷門但好看的獨立製作，不要好萊塢大製作。'],
] as const

async function renderPicker() {
  const [{ AiMoviePicker }, { default: i18n }] = await Promise.all([
    import('@/components/features/ai-picker/AiMoviePicker'),
    import('@/i18n/config'),
  ])
  await i18n.changeLanguage('zh-TW')
  const queryClient = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  })

  return render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <AiMoviePicker />
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  )
}

describe('AiMoviePicker', () => {
  it.each(requestTemplates)(
    'fills the request from the %s template without submitting',
    async (label, prompt) => {
      const user = userEvent.setup()
      useAuthStore.setState({ isLoading: false })

      await renderPicker()
      expect(screen.queryByText(prompt)).not.toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: new RegExp(label) }))

      expect(screen.getByLabelText('想補充什麼？（選填）')).toHaveValue(prompt)
      expect(requestContextRecommendations).not.toHaveBeenCalled()
    },
  )

  it('submits with buttons alone and remembers the chosen services', async () => {
    const user = userEvent.setup()
    vi.mocked(requestContextRecommendations).mockResolvedValue(result())

    await renderPicker()
    await user.click(screen.getByRole('button', { name: /輕鬆好笑/ }))
    await user.click(screen.getByRole('button', { name: '2 小時內' }))
    await user.click(screen.getByRole('button', { name: 'Netflix' }))
    await user.click(screen.getByRole('button', { name: '幫我選片' }))

    expect(requestContextRecommendations).toHaveBeenCalledWith(
      '',
      'zh-TW',
      'movie',
      expect.any(AbortSignal),
      { mood: 'relaxed', runtime: 'under_120', providers: [8] },
    )

    await user.click(await screen.findByRole('button', { name: '重新選片' }))
    expect(screen.getByRole('button', { name: 'Netflix' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(screen.getByRole('button', { name: /輕鬆好笑/ })).toHaveAttribute(
      'aria-pressed',
      'false',
    )
  })

  it('asks for movie length only', async () => {
    const user = userEvent.setup()
    await renderPicker()
    expect(screen.getByText('有多少時間？')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '影集' }))
    expect(screen.queryByText('有多少時間？')).not.toBeInTheDocument()
  })

  it('supports keyboard template selection and clears the input error', async () => {
    const user = userEvent.setup()
    useAuthStore.setState({ isLoading: false })

    await renderPicker()
    expect(screen.getByRole('group', { name: '快速開始' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '幫我選片' }))
    expect(
      screen.getByText('請選一個感覺，或至少輸入兩個字。'),
    ).toBeInTheDocument()

    const template = screen.getByRole('button', {
      name: requestTemplates[0][0],
    })
    template.focus()
    await user.keyboard('{Enter}')

    expect(screen.getByLabelText('想補充什麼？（選填）')).toHaveValue(
      requestTemplates[0][1],
    )
    expect(
      screen.queryByText('請選一個感覺，或至少輸入兩個字。'),
    ).not.toBeInTheDocument()
    expect(requestContextRecommendations).not.toHaveBeenCalled()
  })

  it('lets a guest request recommendations and explains how history is saved', async () => {
    const user = userEvent.setup()
    useAuthStore.setState({ isLoading: false })
    vi.mocked(requestContextRecommendations).mockResolvedValue(result())

    await renderPicker()
    expect(
      screen.getByText('不用登入也能試用；登入後會保存推薦紀錄。'),
    ).toBeInTheDocument()

    await user.type(
      screen.getByLabelText('想補充什麼？（選填）'),
      '想看一部輕鬆喜劇',
    )
    await user.click(screen.getByRole('button', { name: '幫我選片' }))

    expect(requestContextRecommendations).toHaveBeenCalledOnce()
    expect(await screen.findByText('Context Pick')).toBeInTheDocument()
  })

  it('uses one coordinator request and reveals only the complete result', async () => {
    authenticate()
    const user = userEvent.setup()
    let resolveRequest: (value: ReturnType<typeof result>) => void = () =>
      undefined
    vi.mocked(requestContextRecommendations).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRequest = resolve
        }),
    )

    await renderPicker()
    await user.type(
      screen.getByLabelText('想補充什麼？（選填）'),
      '很無聊，想刺激一點但不要恐怖片。',
    )
    await user.click(screen.getByRole('button', { name: '幫我選片' }))

    expect(requestContextRecommendations).toHaveBeenCalledWith(
      '很無聊，想刺激一點但不要恐怖片。',
      'zh-TW',
      'movie',
      expect.any(AbortSignal),
      {},
    )
    expect(screen.queryByText('Context Pick')).not.toBeInTheDocument()

    await act(async () => resolveRequest(result()))

    expect(
      await screen.findByText('今晚以輕鬆、好理解的作品轉換心情'),
    ).toBeInTheDocument()
    expect(screen.getByText('排除 horror 類型')).toBeInTheDocument()
    expect(screen.getByText('輕鬆')).toBeInTheDocument()
    expect(screen.queryByText('錯誤的 AI 標籤')).not.toBeInTheDocument()
    expect(screen.getByText('Context Pick')).toBeInTheDocument()
    expect(screen.getByRole('progressbar')).toHaveAttribute(
      'aria-valuenow',
      '100',
    )
  })

  it('shows legacy labels until the opted-in Edge Function is deployed', async () => {
    authenticate()
    vi.mocked(requestContextRecommendations).mockResolvedValue({
      ...result(),
      query_plan: undefined,
    })

    await renderPicker()
    fireEvent.change(screen.getByLabelText('想補充什麼？（選填）'), {
      target: { value: '想看輕鬆電影' },
    })
    fireEvent.click(screen.getByRole('button', { name: '幫我選片' }))

    expect(await screen.findByText('錯誤的 AI 標籤')).toBeInTheDocument()
  })

  it('uses the expected request duration and caps waiting progress below completion', async () => {
    vi.useFakeTimers()
    authenticate()
    vi.mocked(requestContextRecommendations).mockImplementation(
      () => new Promise(() => undefined),
    )

    await renderPicker()
    fireEvent.change(screen.getByLabelText('想補充什麼？（選填）'), {
      target: { value: '想看輕鬆的電影' },
    })
    fireEvent.click(screen.getByRole('button', { name: '幫我選片' }))

    expect(screen.getByLabelText('想補充什麼？（選填）')).not.toBeVisible()
    expect(screen.getByRole('status')).toHaveTextContent(
      '正在請店員推薦一部片...',
    )
    expect(screen.getByTestId('nyan-cat')).toHaveAttribute(
      'aria-hidden',
      'true',
    )
    expect(screen.getByTestId('nyan-cat')).toHaveAttribute(
      'src',
      '/images/nyan-cat.png',
    )
    expect(screen.getByRole('progressbar')).toHaveAttribute(
      'aria-label',
      '魔法選片進度',
    )

    await act(async () => vi.advanceTimersByTime(1_000))
    expect(screen.getByRole('progressbar')).toHaveAttribute(
      'aria-valuenow',
      '39',
    )
    expect(screen.getByText('39%')).toBeInTheDocument()

    await act(async () => vi.advanceTimersByTime(1_500))
    expect(screen.getByRole('status')).toHaveTextContent('正在查看店員精選...')

    await act(async () => vi.advanceTimersByTime(27_400))
    const progressValue = Number(
      screen.getByRole('progressbar').getAttribute('aria-valuenow'),
    )
    expect(progressValue).toBeGreaterThan(0)
    expect(progressValue).toBeLessThanOrEqual(99)
    expect(screen.getByTestId('nyan-progress-fill')).toHaveStyle({
      width: `${progressValue}%`,
    })
    expect(screen.queryByRole('article')).not.toBeInTheDocument()
  })

  it('sends the selected TV type and renders a TV snapshot', async () => {
    authenticate()
    const user = userEvent.setup()
    vi.mocked(requestContextRecommendations).mockResolvedValue(
      result({
        media_type: 'tv',
        recommendations: [
          {
            media_id: 7,
            kind: 'primary',
            media_snapshot: tv(7, 'Light Japanese Show'),
          },
        ],
      }),
    )

    await renderPicker()
    await user.click(screen.getByRole('button', { name: '影集' }))
    await user.type(
      screen.getByLabelText('想補充什麼？（選填）'),
      '我想看點題材輕鬆的日劇',
    )
    await user.click(screen.getByRole('button', { name: '幫我選片' }))

    expect(requestContextRecommendations).toHaveBeenCalledWith(
      '我想看點題材輕鬆的日劇',
      'zh-TW',
      'tv',
      expect.any(AbortSignal),
      {},
    )
    expect(await screen.findByText('Light Japanese Show')).toBeInTheDocument()
  })

  it('shows a retryable error without automatically retrying', async () => {
    authenticate()
    const user = userEvent.setup()
    vi.mocked(requestContextRecommendations)
      .mockRejectedValueOnce(new Error('planning failed'))
      .mockResolvedValueOnce(result())

    await renderPicker()
    await user.type(
      screen.getByLabelText('想補充什麼？（選填）'),
      '心情不好，想轉換心情。',
    )
    await user.click(screen.getByRole('button', { name: '幫我選片' }))

    expect(
      await screen.findByText('這次無法完成選片，請再試一次。'),
    ).toBeInTheDocument()
    expect(requestContextRecommendations).toHaveBeenCalledTimes(1)

    await user.click(screen.getByRole('button', { name: '重新選片' }))
    expect(await screen.findByText('Context Pick')).toBeInTheDocument()
    expect(requestContextRecommendations).toHaveBeenCalledTimes(2)
  })

  it('shows an adjustable empty state instead of filling the list', async () => {
    authenticate()
    const user = userEvent.setup()
    vi.mocked(requestContextRecommendations).mockResolvedValue(
      result({ recommendations: [] }),
    )

    await renderPicker()
    await user.type(
      screen.getByLabelText('想補充什麼？（選填）'),
      '只想看非常特定的電影',
    )
    await user.click(screen.getByRole('button', { name: '幫我選片' }))

    expect(
      await screen.findByText(
        '找不到符合所有明確限制的內容，請調整描述後再試。',
      ),
    ).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '調整觀影需求' }))
    expect(screen.getByLabelText('想補充什麼？（選填）')).toBeInTheDocument()
  })

  it('uses movie overview for a fallback without a fake reason', async () => {
    authenticate()
    const user = userEvent.setup()
    vi.mocked(requestContextRecommendations).mockResolvedValue(
      result({
        recommendations: [
          {
            media_id: 2,
            kind: 'primary',
            media_snapshot: movie(2, 'Fallback Pick'),
          },
        ],
        used_fallback: true,
      }),
    )

    await renderPicker()
    await user.type(
      screen.getByLabelText('想補充什麼？（選填）'),
      '想看近年的日語療癒電影',
    )
    await user.click(screen.getByRole('button', { name: '幫我選片' }))

    expect(await screen.findByText('Fallback Pick')).toBeInTheDocument()
    expect(screen.getByText('Overview 2')).toBeInTheDocument()
  })
})
