import { useQuery } from '@tanstack/react-query'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router-dom'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  AdminRequiredError,
  listRecommendationLogs,
  type LoggedAnswers,
  type LoggedMedia,
  type RecommendationLog,
} from '@/services/supabase/recommendationLogs'
import { useAuthStore } from '@/stores/authStore'

const PROVIDER_NAMES: Record<number, string> = {
  8: 'Netflix',
  337: 'Disney+',
  119: 'Prime Video',
  159: 'Catchplay',
  350: 'Apple TV',
}

function answerLabels(answers: LoggedAnswers, t: TFunction) {
  const choices = (['mood', 'runtime', 'era', 'popularity'] as const).flatMap(
    (key) => {
      const value = answers[key]
      return value
        ? [t(`admin.answers.${key}.${value}`, { defaultValue: value })]
        : []
    },
  )
  const providers = (answers.providers ?? []).map(
    (id) => PROVIDER_NAMES[id] ?? String(id),
  )
  return [...choices, ...providers]
}

function MediaList({
  items,
  mediaType,
}: {
  items: LoggedMedia[]
  mediaType: RecommendationLog['media_type']
}) {
  const { t } = useTranslation()

  return (
    <ol className="list-decimal space-y-1 pl-6">
      {items.map((item) => (
        <li key={item.id}>
          <Link to={`/${mediaType}/${item.id}`} className="underline">
            {item.title}
          </Link>{' '}
          <span className="text-muted-foreground">
            ({item.year || '—'} · {t('admin.votes', { total: item.votes })})
          </span>
        </li>
      ))}
    </ol>
  )
}

function LogEntry({ log }: { log: RecommendationLog }) {
  const { t, i18n } = useTranslation()

  return (
    <details className="bg-card border-border rounded-lg border break-words">
      <summary className="cursor-pointer space-y-2 p-4">
        <span className="text-muted-foreground text-sm">
          <time dateTime={log.created_at}>
            {new Date(log.created_at).toLocaleString(i18n.language)}
          </time>
          {' · '}
          {t(`mediaType.${log.media_type}`)}
        </span>
        <p className="font-semibold">
          {log.request_text || t('admin.buttonsOnly')}
        </p>
        <span className="flex flex-wrap gap-2">
          {answerLabels(log.answers, t).map((label) => (
            <Badge key={label} variant="secondary">
              {label}
            </Badge>
          ))}
        </span>
        {log.recommendations.length > 0 && (
          <p className="text-sm">
            {log.recommendations.map((item) => item.title).join(' / ')}
          </p>
        )}
        {log.error && <p className="text-destructive text-sm">{log.error}</p>}
      </summary>

      <div className="border-border space-y-4 border-t p-4 text-sm">
        <section>
          <h2 className="mb-2 font-semibold">{t('admin.picks')}</h2>
          <MediaList items={log.recommendations} mediaType={log.media_type} />
        </section>
        <section>
          <h2 className="mb-2 font-semibold">
            {t('admin.candidates', { total: log.candidates.length })}
          </h2>
          <MediaList items={log.candidates} mediaType={log.media_type} />
        </section>
        <section>
          <h2 className="mb-2 font-semibold">{t('admin.queryPlan')}</h2>
          <pre className="bg-muted overflow-x-auto rounded-lg p-3 text-xs">
            {JSON.stringify(log.query_plan, null, 2)}
          </pre>
        </section>
        <p className="text-muted-foreground">
          {t('admin.duration', { ms: log.duration_ms })}
          {' · '}
          {t(log.used_fallback ? 'admin.fallbackUsed' : 'admin.fallbackUnused')}
        </p>
      </div>
    </details>
  )
}

export function Component() {
  const { t } = useTranslation()
  const userId = useAuthStore((state) => state.user?.uid)
  const logsQuery = useQuery({
    queryKey: ['recommendation-logs', userId],
    queryFn: listRecommendationLogs,
    enabled: Boolean(userId),
    retry: false,
  })

  const message = (text: string) => (
    <p className="text-muted-foreground py-20 text-center">{text}</p>
  )

  if (logsQuery.isPending) return message(t('admin.loading'))
  if (logsQuery.error instanceof AdminRequiredError)
    return message(t('admin.notAdmin'))
  if (logsQuery.isError)
    return (
      <div className="space-y-3 py-20 text-center">
        <p className="text-destructive">{t('admin.loadFailed')}</p>
        <Button variant="outline" onClick={() => logsQuery.refetch()}>
          {t('admin.retry')}
        </Button>
      </div>
    )
  if (logsQuery.data.length === 0) return message(t('admin.empty'))

  return (
    <div className="space-y-3">
      {logsQuery.data.map((log) => (
        <LogEntry key={log.id} log={log} />
      ))}
    </div>
  )
}
