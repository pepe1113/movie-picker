import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useMutation } from '@tanstack/react-query'
import { ChevronDown, RotateCcw, Sparkles } from 'lucide-react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { useTranslation } from 'react-i18next'
import { AiRecommendationCarousel } from '@/components/features/ai-picker/AiRecommendationCarousel'
import { PickerQuestions } from '@/components/features/ai-picker/PickerQuestions'
import { queryPlanBadges } from '@/components/features/ai-picker/queryPlanBadges'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import {
  MAX_MOVIE_REQUEST_LENGTH,
  RECOMMENDATION_DEADLINE_MS,
  RecommendationRequestError,
  type ChoiceAnswers,
  type PickerAnswers,
} from '@/services/supabase/aiRecommendationContract'
import type { MediaType } from '@/services/tmdb/types'
import { useAuthStore } from '@/stores/authStore'
import { useLanguageStore } from '@/stores/languageStore'
import { usePickerStore } from '@/stores/pickerStore'
import { cn } from '@/lib/utils'

interface AiMoviePickerProps {
  onBrowseMovies?: () => void
}

interface RequestTemplate {
  emoji: string
  label: string
  prompt: string
}

const EXPECTED_RECOMMENDATION_MS = 4_000
const LOADING_MESSAGE_INTERVAL_MS = 2_500
const PROGRESS_TEXT_INTERVAL_MS = 500
const WAITING_PROGRESS_CAP = 99

function getWaitingProgress(elapsedMs: number) {
  const ratio = elapsedMs / EXPECTED_RECOMMENDATION_MS
  // Reach 86% around the expected duration; only completion renders 100%.
  return Math.min(
    WAITING_PROGRESS_CAP,
    Math.floor(100 * (1 - Math.exp(-2 * ratio))),
  )
}

function SlidingText({
  value,
  className,
}: {
  value: string
  className?: string
}) {
  const shouldReduceMotion = useReducedMotion()

  return (
    <span className={cn('inline-grid overflow-hidden', className)}>
      <AnimatePresence initial={false} mode="popLayout">
        <motion.span
          key={value}
          initial={{
            opacity: 0,
            y: shouldReduceMotion ? 0 : '100%',
          }}
          animate={{ opacity: 1, y: 0 }}
          exit={{
            opacity: 0,
            y: shouldReduceMotion ? 0 : '-100%',
          }}
          transition={{ duration: shouldReduceMotion ? 0 : 0.2 }}
        >
          {value}
        </motion.span>
      </AnimatePresence>
    </span>
  )
}

export function AiMoviePicker({ onBrowseMovies }: AiMoviePickerProps) {
  const { t } = useTranslation()
  const requestTemplates = t('aiPicker.templates', {
    returnObjects: true,
  }) as RequestTemplate[]
  const loadingMessages = t('aiPicker.loadingMessages', {
    returnObjects: true,
  }) as string[]
  const language = useLanguageStore((state) => state.language)
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated)
  const isAuthLoading = useAuthStore((state) => state.isLoading)
  const [requestText, setRequestText] = useState('')
  const [mediaType, setMediaType] = useState<MediaType>('movie')
  const [choices, setChoices] = useState<ChoiceAnswers>({})
  const providers = usePickerStore((state) => state.providers)
  const setProviders = usePickerStore((state) => state.setProviders)
  const [inputError, setInputError] = useState(false)
  const [elapsedMs, setElapsedMs] = useState(0)
  const startedAtRef = useRef(0)

  const recommendationMutation = useMutation({
    mutationFn: async ({
      request,
      mediaType: selectedMediaType,
      answers,
    }: {
      request: string
      answers: PickerAnswers
      mediaType: MediaType
    }) => {
      const controller = new AbortController()
      const timeout = window.setTimeout(
        () => controller.abort(),
        RECOMMENDATION_DEADLINE_MS,
      )
      try {
        const { requestContextRecommendations } =
          await import('@/services/supabase/aiRecommendations')
        return await requestContextRecommendations(
          request,
          language,
          selectedMediaType,
          controller.signal,
          answers,
        )
      } finally {
        window.clearTimeout(timeout)
      }
    },
  })

  useEffect(() => {
    if (!recommendationMutation.isPending) return

    const timer = window.setInterval(
      () => setElapsedMs(Date.now() - startedAtRef.current),
      PROGRESS_TEXT_INTERVAL_MS,
    )

    return () => window.clearInterval(timer)
  }, [recommendationMutation.isPending])

  const startRecommendation = () => {
    const request = requestText.trim()
    if (request.length < 2 && !choices.mood) {
      setInputError(true)
      return
    }

    setInputError(false)
    setElapsedMs(0)
    startedAtRef.current = Date.now()
    recommendationMutation.mutate({
      request,
      mediaType,
      answers: { ...choices, ...(providers.length ? { providers } : {}) },
    })
  }

  const submitRequest = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    startRecommendation()
  }

  const applyTemplate = (prompt: string) => {
    setRequestText(prompt)
    setInputError(false)
  }

  const reset = () => {
    setRequestText('')
    setMediaType('movie')
    setChoices({})
    setInputError(false)
    recommendationMutation.reset()
  }

  const result = recommendationMutation.data
  const recommendations =
    result?.recommendations.map((recommendation) => ({
      movie: recommendation.media_snapshot,
      reason: recommendation.reason,
    })) ?? []
  const criteriaBadges = result
    ? result.query_plan
      ? queryPlanBadges(result.query_plan, t)
      : result.direction.labels
    : []
  const waitingProgress = getWaitingProgress(elapsedMs)
  const loadingMessageIndex =
    Math.floor(elapsedMs / LOADING_MESSAGE_INTERVAL_MS) % loadingMessages.length

  return (
    <section className="border-border bg-background relative isolate overflow-hidden border-b">
      <div className="absolute inset-0 bg-[radial-gradient(circle_at_50%_-10%,rgba(214,43,66,0.22),transparent_42%),linear-gradient(180deg,rgba(23,23,27,0.7),rgba(11,11,14,0.96))]" />
      <div className="border-primary/10 absolute top-1/2 left-1/2 size-[44rem] -translate-x-1/2 -translate-y-1/2 rounded-full border" />
      <div className="via-primary/70 absolute inset-x-0 top-0 h-px bg-linear-to-r from-transparent to-transparent" />

      <div className="relative container mx-auto flex min-h-[calc(100svh-64px)] flex-1 flex-col justify-center px-4 py-8 md:px-12 md:py-12 lg:px-16">
        {/* Full-bleed on phones; framed card from md up. */}
        <div className="md:bg-card/75 md:rounded-2xl md:border md:border-white/10 md:p-8 md:shadow-[0_24px_70px_rgba(108,18,35,0.22),0_12px_32px_rgba(0,0,0,0.45)] md:backdrop-blur-xl">
          {!result ? (
            <div className="mx-auto max-w-3xl space-y-7">
              <div className="space-y-3 text-center">
                <div className="text-primary bg-primary/10 border-primary/20 shadow-primary/10 mx-auto flex size-12 items-center justify-center rounded-xl border shadow-lg">
                  <Sparkles className="size-5" />
                </div>
                <h2 className="text-2xl font-bold tracking-tight text-balance md:text-3xl">
                  {t('aiPicker.requestTitle')}
                </h2>
                <p className="text-muted-foreground mx-auto max-w-xl text-sm leading-relaxed text-pretty">
                  {t('aiPicker.requestSubtitle')}
                </p>
              </div>

              <form
                onSubmit={submitRequest}
                hidden={recommendationMutation.isPending}
                className="space-y-5"
              >
                <div className="flex justify-center">
                  <div
                    role="group"
                    aria-label={t('aiPicker.mediaTypeLabel')}
                    className="bg-background/70 flex shrink-0 gap-1 rounded-full border border-white/8 p-1"
                  >
                    {(['movie', 'tv'] as const).map((type) => (
                      <Button
                        key={type}
                        type="button"
                        variant={mediaType === type ? 'default' : 'ghost'}
                        aria-pressed={mediaType === type}
                        disabled={recommendationMutation.isPending}
                        onClick={() => setMediaType(type)}
                        className={cn(
                          'h-8 gap-1.5 rounded-full px-3 text-sm shadow-none',
                          mediaType !== type &&
                            'text-muted-foreground hover:bg-white/5',
                        )}
                      >
                        <span aria-hidden="true">
                          {type === 'movie' ? '🎬' : '📺'}
                        </span>
                        {t(`mediaType.${type}`)}
                      </Button>
                    ))}
                  </div>
                </div>
                <PickerQuestions
                  mediaType={mediaType}
                  choices={choices}
                  providers={providers}
                  onChoicesChange={(next) => {
                    setChoices(next)
                    setInputError(false)
                  }}
                  onProvidersChange={setProviders}
                />
                <label
                  htmlFor="movie-request"
                  className="block text-sm font-semibold"
                >
                  {t('aiPicker.requestLabel')}
                </label>
                {/* One swipeable row on phones; wraps from md up. */}
                <div
                  role="group"
                  aria-label={t('aiPicker.templatesLabel')}
                  className="-mx-4 my-3 flex snap-x scroll-px-4 gap-2 overflow-x-auto px-4 [scrollbar-width:none] md:mx-0 md:flex-wrap md:overflow-visible md:px-0 [&::-webkit-scrollbar]:hidden"
                >
                  {requestTemplates.map((template) => (
                    <Button
                      key={template.label}
                      type="button"
                      variant="secondary"
                      disabled={recommendationMutation.isPending}
                      onClick={() => applyTemplate(template.prompt)}
                      className="bg-background/55 hover:bg-primary/10 hover:border-primary/35 h-9 flex-none snap-start gap-1.5 rounded-full border border-white/10 px-3 whitespace-nowrap shadow-none md:h-10 md:gap-2 md:px-4"
                    >
                      <span aria-hidden="true" className="text-base">
                        {template.emoji}
                      </span>
                      <span className="text-xs font-semibold sm:text-sm">
                        {template.label}
                      </span>
                    </Button>
                  ))}
                </div>
                <Textarea
                  id="movie-request"
                  value={requestText}
                  onChange={(event) => {
                    setRequestText(event.target.value)
                    if (inputError) setInputError(false)
                  }}
                  placeholder={t('aiPicker.requestPlaceholder')}
                  maxLength={MAX_MOVIE_REQUEST_LENGTH}
                  aria-invalid={inputError}
                  aria-describedby={
                    inputError ? 'movie-request-error' : 'movie-request-hint'
                  }
                  disabled={recommendationMutation.isPending}
                  className="bg-background/70 min-h-24 rounded-xl border border-white/8 shadow-none focus:border-white/20 focus:shadow-[0_0_0_3px_rgba(214,43,66,0.18)]"
                />
                <div className="flex items-start justify-between gap-4 text-xs">
                  <p
                    id={
                      inputError ? 'movie-request-error' : 'movie-request-hint'
                    }
                    className={
                      inputError ? 'text-destructive' : 'text-muted-foreground'
                    }
                  >
                    {inputError
                      ? t('aiPicker.requestRequired')
                      : t('aiPicker.requestHint')}
                  </p>
                  <span className="text-muted-foreground shrink-0 tabular-nums">
                    {requestText.length} / {MAX_MOVIE_REQUEST_LENGTH}
                  </span>
                </div>

                <p className="text-muted-foreground text-xs">
                  {t('aiPicker.questions.logNotice')}
                </p>

                {!isAuthLoading && !isAuthenticated && (
                  <p className="rounded-xl border border-[#539df5]/35 bg-[#539df5]/10 px-4 py-3 text-sm text-[#78b5ff]">
                    {t('aiPicker.signInToSave')}
                  </p>
                )}

                <Button
                  type="submit"
                  size="lg"
                  disabled={recommendationMutation.isPending}
                  className="relative w-full overflow-hidden rounded-xl shadow-[0_12px_30px_rgba(214,43,66,0.24)] before:pointer-events-none before:absolute before:inset-y-0 before:left-0 before:w-1/4 before:-translate-x-[150%] before:skew-x-[-20deg] before:bg-linear-to-r before:from-transparent before:via-white/40 before:to-transparent before:transition-transform before:duration-700 before:content-[''] hover:before:translate-x-[500%] focus-visible:before:translate-x-[500%] active:translate-y-px motion-reduce:before:hidden"
                >
                  <Sparkles
                    className={cn(
                      'size-4',
                      recommendationMutation.isPending &&
                        'animate-pulse motion-reduce:animate-none',
                    )}
                  />
                  {recommendationMutation.isPending
                    ? t('aiPicker.loadingButton')
                    : t('aiPicker.analyzeRequest')}
                </Button>
              </form>

              {recommendationMutation.isPending && (
                <div className="flex min-h-[27rem] flex-col justify-center gap-4">
                  <div className="flex items-center justify-between gap-4 text-base font-bold md:text-lg">
                    <span
                      role="status"
                      aria-live="polite"
                      className="min-w-0 flex-1"
                    >
                      <SlidingText
                        value={loadingMessages[loadingMessageIndex]}
                        className="w-full"
                      />
                    </span>
                    <SlidingText
                      value={`${waitingProgress}%`}
                      className="tabular-nums"
                    />
                  </div>
                  <div
                    role="progressbar"
                    aria-label={t('aiPicker.progressLabel')}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={waitingProgress}
                    className="bg-secondary relative h-4 w-full rounded-full border border-white/10 shadow-[0_12px_28px_rgba(0,0,0,0.3)]"
                  >
                    <div
                      data-testid="nyan-progress-fill"
                      className="nyan-progress-fill absolute inset-y-0 left-0 rounded-full transition-[width] duration-500"
                      style={{ width: `${waitingProgress}%` }}
                    >
                      <span className="nyan-progress-cat" aria-hidden="true">
                        <img
                          src="/images/nyan-cat.png"
                          height={600}
                          aria-hidden="true"
                          data-testid="nyan-cat"
                        />
                      </span>
                    </div>
                  </div>
                </div>
              )}

              {recommendationMutation.isError && (
                <div
                  role="alert"
                  className="border-destructive/40 bg-destructive/10 flex flex-col items-center justify-between gap-3 rounded-lg border px-4 py-3 text-sm sm:flex-row"
                >
                  <p className="text-destructive">
                    {recommendationMutation.error instanceof
                    RecommendationRequestError
                      ? t(
                          `aiPicker.errors.${recommendationMutation.error.code}`,
                          {
                            condition:
                              recommendationMutation.error.condition ?? '',
                          },
                        )
                      : t('aiPicker.analysisError')}
                  </p>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={startRecommendation}
                  >
                    <RotateCcw className="size-4" />
                    {t('aiPicker.retryAnalysis')}
                  </Button>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-6">
              <div className="space-y-1" aria-live="polite">
                <div className="flex justify-between text-xs">
                  <span>{t('aiPicker.progressLabel')}</span>
                  <span>100%</span>
                </div>
                <div
                  role="progressbar"
                  aria-label={t('aiPicker.progressLabel')}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={100}
                  className="bg-primary h-1 rounded-full"
                />
              </div>
              <div className="relative text-center">
                <p className="text-primary text-xs font-bold tracking-[1.4px] uppercase">
                  {t('aiPicker.directionTitle')}
                </p>
                <h2 className="mx-auto mt-2 max-w-3xl text-2xl font-bold tracking-tight text-balance">
                  {result.direction.summary}
                </h2>
                <div className="mt-3 flex flex-wrap justify-center gap-2">
                  {criteriaBadges.map((label) => (
                    <Badge
                      key={`${label.kind}-${label.text}`}
                      variant={label.kind === 'hard' ? 'outline' : 'secondary'}
                      className="rounded-full px-3 py-1.5"
                    >
                      {label.text}
                    </Badge>
                  ))}
                </div>
                <Button
                  variant="ghost"
                  onClick={reset}
                  className="mx-auto mt-3 sm:absolute sm:top-0 sm:right-0 sm:mt-0"
                >
                  <RotateCcw className="size-4" />
                  {t('aiPicker.restart')}
                </Button>
              </div>

              {recommendations.length === 0 ? (
                <div
                  role="status"
                  className="bg-secondary/70 rounded-lg p-6 text-center"
                >
                  <p className="text-muted-foreground">
                    {t('aiPicker.noResults')}
                  </p>
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={reset}
                    className="mt-4"
                  >
                    {t('aiPicker.refineRequest')}
                  </Button>
                </div>
              ) : (
                <AiRecommendationCarousel recommendations={recommendations} />
              )}
            </div>
          )}
        </div>

        {onBrowseMovies && (
          <button
            type="button"
            onClick={onBrowseMovies}
            className="text-muted-foreground hover:text-foreground mx-auto mt-7 flex flex-col items-center gap-2 text-xs font-bold tracking-[1.4px] uppercase transition-colors"
          >
            <span>{t('aiPicker.browseMoviesHint')}</span>
            <ChevronDown className="text-primary size-6 animate-bounce" />
          </button>
        )}
      </div>
    </section>
  )
}
