// Live benchmark: runs every case in evals/benchmark/cases.json through the
// real planner, TMDB and Jev, grades results with an LLM judge, and checks
// the goals in evals/README.md.
//
//   bun run eval:benchmark                         # current checkout
//   bun run eval:benchmark -- --impl ../main-tree  # another checkout, e.g. a baseline
//   bun run eval:benchmark -- --baseline evals/results/<file>.json
//   bun run eval:benchmark -- --no-judge           # label-free signals only
//   bun run eval:benchmark -- --suite evals/benchmark/answers.json  # button answers
//   bun run eval:benchmark -- --repeat 1           # skip the stability check
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { prefersObscure } from '../supabase/functions/recommend-movies/discovery.ts'
import { constraintViolations } from '../supabase/functions/recommend-movies/verify.ts'
import type { RecommendationRequest } from '../supabase/functions/recommend-movies/domain.ts'
import type { CandidateMedia } from '../supabase/functions/recommend-movies/tmdb.ts'
import {
  averageBy,
  checkGoals,
  listSignals,
  ndcgAtK,
  precisionAtK,
  repeatOverlap,
  type Grade,
} from './eval/metrics.ts'

interface BenchmarkCase {
  id: number
  tag: string
  locale: 'zh-TW' | 'en'
  media_type: 'movie' | 'tv'
  request: string
  answers?: RecommendationRequest['answers']
  /** What the answers mean, for the judge; used when there is no request. */
  description?: string
}

function arg(name: string) {
  const index = process.argv.indexOf(name)
  return index >= 0 ? process.argv[index + 1] : undefined
}

function env(name: string, fallback?: string) {
  const value =
    process.env[name] ?? (fallback ? process.env[fallback] : undefined)
  if (!value) throw new Error(`Missing ${name} in the local environment`)
  return value
}

const impl = resolve(arg('--impl') ?? '.')
const repeat = Math.max(1, Number(arg('--repeat') ?? 2) || 1)
// Each case fans out to dozens of Jev calls, so only a few run at once.
const CONCURRENCY = 4
const judgeEnabled = !process.argv.includes('--no-judge')
const suite = JSON.parse(
  readFileSync(arg('--suite') ?? 'evals/benchmark/cases.json', 'utf8'),
) as {
  version: number
  cases: BenchmarkCase[]
}
const only = arg('--cases')?.split(',').map(Number)
const cases = only
  ? suite.cases.filter((c) => only.includes(c.id))
  : suite.cases

const { coordinateRecommendations } = (await import(
  join(impl, 'supabase/functions/recommend-movies/orchestrator.ts')
)) as typeof import('../supabase/functions/recommend-movies/orchestrator.ts')

const config = {
  openaiApiKey: env('OPENAI_API_KEY'),
  openaiBaseUrl: env('OPENAI_BASE_URL'),
  openaiModel: env('OPENAI_MODEL'),
  openrouterApiKey: env('OPENROUTER_API_KEY'),
  tmdbAccessToken: env('TMDB_ACCESS_TOKEN', 'VITE_TMDB_ACCESS_TOKEN'),
  omdbApiKey: process.env.OMDB_API_KEY,
}
const judgeModel = process.env.EVAL_JUDGE_MODEL ?? config.openaiModel

const title = (m: CandidateMedia) =>
  m.media_type === 'movie' ? m.title : m.name
const year = (m: CandidateMedia) =>
  (m.media_type === 'movie' ? m.release_date : m.first_air_date).slice(0, 4)

/** Grades each title 0/1/2 against the request in one judge call. */
async function judge(
  request: string,
  items: CandidateMedia[],
): Promise<Grade[]> {
  if (!judgeEnabled || items.length === 0) return []
  const response = await fetch(`${config.openaiBaseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.openaiApiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: judgeModel,
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'system',
          content:
            'You grade movie recommendations. For each item return 2 if its core story or viewing experience clearly fits the request, 1 if it fits partly, 0 if it does not fit or there is no evidence. Use your own knowledge of the title, not only the overview. Reply as JSON: {"grades":[{"id":number,"grade":0|1|2}]}.',
        },
        {
          role: 'user',
          content: JSON.stringify({
            request,
            items: items.map((m) => ({
              id: m.id,
              title: title(m),
              year: year(m),
              overview: m.overview,
            })),
          }),
        },
      ],
    }),
  })
  if (!response.ok) throw new Error(`judge failed: ${response.status}`)
  const data = (await response.json()) as {
    choices: { message: { content: string } }[]
  }
  const parsed = JSON.parse(data.choices[0]!.message.content) as {
    grades: { id: number; grade: Grade }[]
  }
  const byId = new Map(parsed.grades.map((g) => [g.id, g.grade]))
  return items.map((m) => byId.get(m.id) ?? 0)
}

/** Share of titles on a flat-rate streaming service in Taiwan. */
async function streamableRate(items: CandidateMedia[]) {
  const found = await Promise.all(
    items.map(async (m) => {
      const response = await fetch(
        `https://api.themoviedb.org/3/${m.media_type}/${m.id}/watch/providers`,
        { headers: { Authorization: `Bearer ${config.tmdbAccessToken}` } },
      )
      if (!response.ok)
        throw new Error(`watch providers failed: ${response.status}`)
      const data = (await response.json()) as {
        results?: { TW?: { flatrate?: unknown[] } }
      }
      return Boolean(data.results?.TW?.flatrate?.length)
    }),
  )
  return items.length ? found.filter(Boolean).length / items.length : Number.NaN
}

async function runOnce(item: BenchmarkCase) {
  const startedAt = performance.now()
  const result = await coordinateRecommendations(
    {
      request: item.request,
      locale: item.locale,
      media_type: item.media_type,
      ...(item.answers ? { answers: item.answers } : {}),
    },
    config,
    AbortSignal.timeout(60_000),
  )
  const ms = performance.now() - startedAt
  const picked = result.recommendations.map(
    (r) => r.media_snapshot as CandidateMedia,
  )
  // Judging the whole pool gives nDCG an ideal order to compare against.
  const poolGrades = await judge(
    item.description ?? item.request,
    result.candidates,
  )
  const gradeOf = new Map(
    result.candidates.map((m, i) => [m.id, poolGrades[i] ?? 0]),
  )
  const grades = picked.map((m) => gradeOf.get(m.id) ?? 0)
  return {
    ids: picked.map((m) => m.id),
    titles: picked.map((m) => `${title(m)} (${year(m)}, ${m.vote_count} 票)`),
    metrics: {
      ms,
      ...listSignals(picked, {
        exemptFamiliarity: prefersObscure(item.request),
      }),
      streamableRate: await streamableRate(picked),
      violations: picked.filter(
        (m) => constraintViolations(m, result.plan.hard_constraints).length,
      ).length,
      poolSize: result.candidates.length,
      poolEmptyOverviewRate: listSignals(result.candidates).emptyOverviewRate,
      ...(judgeEnabled
        ? { precision: precisionAtK(grades), ndcg: ndcgAtK(grades, poolGrades) }
        : {}),
    },
  }
}

type Metrics = Awaited<ReturnType<typeof runOnce>>['metrics'] & {
  overlap: number
}
type Row = BenchmarkCase & Metrics & { ok: true; titles: string[][] }
type FailedRow = BenchmarkCase & { ok: false; error: string }

async function runCase(item: BenchmarkCase): Promise<Row | FailedRow> {
  try {
    const runs = await Promise.all(
      Array.from({ length: repeat }, () => runOnce(item)),
    )
    console.error(`#${item.id} ok ${runs[0]!.titles.join(' / ')}`)
    return {
      ...item,
      ok: true,
      ...averageBy(runs.map((run) => run.metrics)),
      overlap: repeatOverlap(runs.map((run) => run.ids)),
      titles: runs.map((run) => run.titles),
    }
  } catch (error) {
    console.error(`#${item.id} failed: ${String(error)}`)
    return { ...item, ok: false, error: String(error) }
  }
}

const rows: (Row | FailedRow)[] = []
const queue = [...cases.entries()]
await Promise.all(
  Array.from({ length: CONCURRENCY }, async () => {
    for (let next = queue.shift(); next; next = queue.shift())
      rows[next[0]] = await runCase(next[1])
  }),
)

const ok = rows.filter((r): r is Row => r.ok)
const metricKeys = (r: Row) => ({
  returned: r.returned,
  emptyOverviewRate: r.emptyOverviewRate,
  familiarRate: r.familiarRate,
  poolEmptyOverviewRate: r.poolEmptyOverviewRate,
  recentRate: r.recentRate,
  streamableRate: r.streamableRate,
  violations: r.violations,
  overlap: r.overlap,
  poolSize: r.poolSize,
  meanRating: r.meanRating,
  medianVotes: r.medianVotes,
  ms: r.ms,
  ...(r.precision !== undefined
    ? { precision: r.precision, ndcg: r.ndcg! }
    : {}),
})
const averages: Partial<ReturnType<typeof metricKeys>> = averageBy(
  ok.map(metricKeys),
)
// Missing metrics are NaN ("no data"), which checkGoals reports as n/a.
const summary = {
  ...averages,
  emptyOverviewRate: averages.emptyOverviewRate ?? Number.NaN,
  familiarRate: averages.familiarRate ?? Number.NaN,
  failures: rows.length - ok.length,
}

const baselineFile = arg('--baseline')
const baseline = baselineFile
  ? (
      JSON.parse(readFileSync(baselineFile, 'utf8')) as {
        summary: typeof summary
      }
    ).summary
  : undefined
const goals = checkGoals(summary, baseline)

const outDir = 'evals/results'
mkdirSync(outDir, { recursive: true })
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
const outFile = join(outDir, `${stamp}-live.json`)
writeFileSync(
  outFile,
  JSON.stringify(
    {
      suiteVersion: suite.version,
      impl: arg('--impl') ?? '.',
      repeat,
      judgeModel,
      planningModel: config.openaiModel,
      summary,
      goals,
      rows,
    },
    null,
    2,
  ) + '\n',
)
console.log(JSON.stringify({ summary, goals }, null, 2))
console.error(`wrote ${outFile}`)
if (goals.some((g) => g.status === 'fail')) process.exitCode = 1
