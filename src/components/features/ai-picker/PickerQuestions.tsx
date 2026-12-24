import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import {
  ANSWER_OPTIONS,
  STREAMING_PROVIDERS,
  type ChoiceAnswers,
} from '@/services/supabase/aiRecommendationContract'
import type { MediaType } from '@/services/tmdb/types'
import { cn } from '@/lib/utils'

interface PickerQuestionsProps {
  mediaType: MediaType
  choices: ChoiceAnswers
  providers: number[]
  onChoicesChange: (choices: ChoiceAnswers) => void
  onProvidersChange: (providers: number[]) => void
}

function Option({
  selected,
  onClick,
  children,
}: {
  selected: boolean
  onClick: () => void
  children: string
}) {
  return (
    <Button
      type="button"
      variant={selected ? 'default' : 'secondary'}
      aria-pressed={selected}
      onClick={onClick}
      className={cn(
        'h-10 rounded-full border px-4 text-sm shadow-none',
        selected
          ? 'border-transparent'
          : 'bg-background/55 hover:bg-primary/10 hover:border-primary/35 border-white/10',
      )}
    >
      {children}
    </Button>
  )
}

export function PickerQuestions({
  mediaType,
  choices,
  providers,
  onChoicesChange,
  onProvidersChange,
}: PickerQuestionsProps) {
  const { t } = useTranslation()
  const questions = (['mood', 'runtime', 'era', 'popularity'] as const).filter(
    // Runtime would mean episode length for TV, which is not the question.
    (question) => question !== 'runtime' || mediaType === 'movie',
  )

  return (
    <div className="space-y-5">
      {questions.map((question) => {
        const label = t(`aiPicker.questions.${question}.label`)
        return (
          <div key={question} role="group" aria-label={label}>
            <p className="mb-2 text-sm font-semibold">{label}</p>
            <div className="flex flex-wrap gap-2">
              {question !== 'mood' && (
                <Option
                  selected={!choices[question]}
                  onClick={() =>
                    onChoicesChange({ ...choices, [question]: undefined })
                  }
                >
                  {t('aiPicker.questions.any')}
                </Option>
              )}
              {ANSWER_OPTIONS[question].map((option) => {
                const selected = choices[question] === option
                return (
                  <Option
                    key={option}
                    selected={selected}
                    onClick={() =>
                      onChoicesChange({
                        ...choices,
                        [question]: selected ? undefined : option,
                      })
                    }
                  >
                    {t(`aiPicker.questions.${question}.${option}`)}
                  </Option>
                )
              })}
            </div>
          </div>
        )
      })}

      <div role="group" aria-label={t('aiPicker.questions.providers.label')}>
        <p className="mb-2 text-sm font-semibold">
          {t('aiPicker.questions.providers.label')}
        </p>
        <div className="flex flex-wrap gap-2">
          <Option
            selected={providers.length === 0}
            onClick={() => onProvidersChange([])}
          >
            {t('aiPicker.questions.any')}
          </Option>
          {STREAMING_PROVIDERS.map(({ id, name }) => {
            const selected = providers.includes(id)
            return (
              <Option
                key={id}
                selected={selected}
                onClick={() =>
                  onProvidersChange(
                    selected
                      ? providers.filter((item) => item !== id)
                      : [...providers, id],
                  )
                }
              >
                {name}
              </Option>
            )
          })}
        </div>
        <p className="text-muted-foreground mt-2 text-xs">
          {t('aiPicker.questions.providers.note')}
        </p>
      </div>
    </div>
  )
}
