import { describe, expect, it } from 'vitest'
import type { Match } from '../../../lib/rosti-api'
import { getMatchesListHref, isPastMatch, isUpcomingMatch, shouldShowMatchResult } from './match-filters'

function buildMatch(overrides: Partial<Match> = {}): Match {
  return {
    id: 'match-1',
    organizationId: 'club-1',
    seasonId: 'season-1',
    title: 'Wednesday match',
    startsAt: '2026-09-20T18:00:00.000Z',
    maxCapacity: 10,
    status: 'played',
    createdAt: '2026-09-01T10:00:00.000Z',
    ...overrides,
  }
}

describe('shouldShowMatchResult', () => {
  const now = Date.parse('2026-09-21T18:00:00.000Z')

  it('shows the result on a played match', () => {
    const inputMatch = buildMatch({ status: 'played' })
    expect(shouldShowMatchResult(inputMatch, now)).toBe(true)
  })

  it('shows the result on a scheduled match that already started', () => {
    const inputMatch = buildMatch({
      status: 'scheduled',
      startsAt: '2026-09-21T17:00:00.000Z',
    })
    expect(shouldShowMatchResult(inputMatch, now)).toBe(true)
  })

  it('hides the result on an upcoming match', () => {
    const inputMatch = buildMatch({
      status: 'scheduled',
      startsAt: '2026-09-22T18:00:00.000Z',
    })
    expect(shouldShowMatchResult(inputMatch, now)).toBe(false)
  })

  it('hides the result on a cancelled match', () => {
    const inputMatch = buildMatch({ status: 'cancelled' })
    expect(shouldShowMatchResult(inputMatch, now)).toBe(false)
  })
})

describe('getMatchesListHref', () => {
  const now = Date.parse('2026-09-21T18:00:00.000Z')

  it('opens the upcoming tab for a scheduled match that has not started', () => {
    const inputMatch = buildMatch({
      status: 'scheduled',
      startsAt: '2026-09-22T18:00:00.000Z',
    })
    expect(getMatchesListHref(inputMatch, now)).toBe('/matches?tab=upcoming')
  })

  it('opens the past tab for a match that already started', () => {
    const inputMatch = buildMatch({
      status: 'scheduled',
      startsAt: '2026-09-21T17:00:00.000Z',
    })
    expect(getMatchesListHref(inputMatch, now)).toBe('/matches?tab=past')
  })

  it('opens the past tab for a played match', () => {
    expect(getMatchesListHref(buildMatch({ status: 'played' }), now)).toBe('/matches?tab=past')
  })

  it('keeps a cancelled match that has not started in the upcoming list', () => {
    const inputMatch = buildMatch({
      status: 'cancelled',
      startsAt: '2026-09-22T18:00:00.000Z',
    })
    expect(isUpcomingMatch(inputMatch, now)).toBe(true)
    expect(isPastMatch(inputMatch, now)).toBe(false)
    expect(getMatchesListHref(inputMatch, now)).toBe('/matches?tab=upcoming')
  })

  it('keeps a cancelled match that already started in the past list', () => {
    const inputMatch = buildMatch({
      status: 'cancelled',
      startsAt: '2026-09-21T17:00:00.000Z',
    })
    expect(isUpcomingMatch(inputMatch, now)).toBe(false)
    expect(isPastMatch(inputMatch, now)).toBe(true)
    expect(getMatchesListHref(inputMatch, now)).toBe('/matches?tab=past')
  })
})
