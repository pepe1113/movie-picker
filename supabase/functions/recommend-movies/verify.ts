import type { HardConstraints } from './domain.ts'
import type { CandidateMedia } from './tmdb.ts'

export type Violation = 'excluded_genre' | 'release_year' | 'original_language'

/**
 * Explicit conditions a title breaks, judged only from fields TMDB Discover
 * returns. Runtime, country and keywords are not in that response, so the
 * Discover query alone enforces them.
 */
export function constraintViolations(
  media: CandidateMedia,
  hard: HardConstraints,
): Violation[] {
  const violations: Violation[] = []
  if (media.genre_ids.some((id) => hard.exclude_genre_ids.includes(id)))
    violations.push('excluded_genre')

  const date =
    media.media_type === 'movie' ? media.release_date : media.first_air_date
  const year = Number(date.slice(0, 4))
  if (
    (hard.release_year_min && !(year >= hard.release_year_min)) ||
    (hard.release_year_max && !(year && year <= hard.release_year_max))
  )
    violations.push('release_year')

  if (
    hard.original_language &&
    media.original_language !== hard.original_language
  )
    violations.push('original_language')
  return violations
}

/** Drops titles that break an explicit condition and logs why. */
export function verifyCandidates(
  candidates: CandidateMedia[],
  hard: HardConstraints,
) {
  return candidates.filter((media) => {
    const violations = constraintViolations(media, hard)
    if (violations.length)
      console.warn('candidate failed verification', {
        id: media.id,
        violations,
      })
    return violations.length === 0
  })
}
