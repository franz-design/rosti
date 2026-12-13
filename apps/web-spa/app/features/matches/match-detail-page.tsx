import { Tabs, TabsContent } from '@rosti/ui/components/primitives/tabs'
import { toast } from '@rosti/ui/components/primitives/sonner'
import { cn } from '@rosti/ui/lib/utils'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate, useParams } from 'react-router'
import { useTabSearchParam } from '@/common/hooks/use-tab-search-param'
import { useClub } from '@/features/clubs/hooks/club-context'
import { useFullBleedShell } from '@/common/hooks/app-shell-context'
import { authClient } from '@/lib/auth-client'
import { rostiApi, type MatchMessage } from '@/lib/rosti-api'
import { DeleteMatchesDialog } from './components/delete-matches-dialog'
import { ChatTab } from './components/match-detail/chat/chat-tab'
import { PaymentsTab } from './components/match-detail/payments/payments-tab'
import { LineupDialog } from './components/match-detail/lineup/lineup-dialog'
import { MatchDetailHeader } from './components/match-detail/match-detail-header'
import { RenameMatchDialog } from './components/match-detail/rename-match-dialog'
import {
  DEFAULT_MATCH_DETAIL_TAB,
  MATCH_DETAIL_TABS,
  MatchDetailTabsList,
} from './components/match-detail/match-detail-tabs-list'
import type { PlayerStatDraft } from './components/match-detail/player-stat-draft'
import { StatsTab } from './components/match-detail/stats/stats-tab'
import { SummaryTab } from './components/match-detail/summary-tab'
import { PostponeMatchDialog } from './components/postpone-match-dialog'
import { extractMentionIds, toPlainMentionBody } from './utils/chat-mentions'
import {
  isUpcomingMatch,
  shouldPromptEnterScore,
  shouldShowMatchResult,
} from './utils/match-filters'
import {
  appendMessageIfMissing,
  buildOptimisticMessage,
  confirmOutgoingMessage,
  mergeOutgoingMessages,
  messagesQueryKey,
  pruneOutgoingMessages,
  restoreDraftOnSendFailure,
  type OutgoingChatMessage,
} from './utils/optimistic-chat'
import type { RenameMatchFormValues } from './utils/rename-match-form'
import { lineupsOfPresentPlayers } from './utils/lineups-of-present-players'
import {
  attendancesQueryKey,
  rollbackOptimisticAttendance,
  setOptimisticAttendance,
} from './utils/optimistic-attendance'

function playerStatsMatch(
  left: Record<string, PlayerStatDraft>,
  right: Record<string, PlayerStatDraft>,
  userIds: string[],
) {
  return userIds.every(
    (id) =>
      (left[id]?.goals ?? 0) === (right[id]?.goals ?? 0) &&
      (left[id]?.assists ?? 0) === (right[id]?.assists ?? 0),
  )
}

export default function MatchDetailPage() {
  const { matchId } = useParams()
  const navigate = useNavigate()
  const { t, i18n } = useTranslation()
  const { activeClub, isClubAdmin } = useClub()
  const orgId = activeClub?.id
  const queryClient = useQueryClient()
  const { data: session } = authClient.useSession()
  const [tab, setTab] = useTabSearchParam(MATCH_DETAIL_TABS, DEFAULT_MATCH_DETAIL_TAB)
  const [message, setMessage] = useState('')
  const [outgoingMessages, setOutgoingMessages] = useState<OutgoingChatMessage[]>([])
  const messageRef = useRef(message)
  const [statDrafts, setStatDrafts] = useState<Record<string, PlayerStatDraft>>({})
  const [scoreDraft, setScoreDraft] = useState({ blue: 0, red: 0 })
  const savingScore = useRef<{ blue: number; red: number } | null>(null)
  const scoreSyncedForMatch = useRef<string | null>(null)
  const pendingStatSave = useRef<Record<string, PlayerStatDraft> | null>(null)
  const [isLineupOpen, setIsLineupOpen] = useState(false)
  const [isReopenOpen, setIsReopenOpen] = useState(false)
  const [isRenameOpen, setIsRenameOpen] = useState(false)
  const [isDeleteOpen, setIsDeleteOpen] = useState(false)
  const [unreadMessageCount, setUnreadMessageCount] = useState(0)
  const chatScrollRef = useRef<HTMLDivElement>(null)
  const knownMessageIds = useRef<Set<string> | null>(null)
  const trackedMessageMatchId = useRef<string | undefined>(matchId)
  const dateLocale = i18n.language?.startsWith('en') ? 'en-GB' : 'fr-FR'
  const isChat = tab === 'chat'

  useFullBleedShell(isChat)

  const enabled = !!orgId && !!matchId

  const { data: match, isLoading } = useQuery({
    queryKey: ['match', orgId, matchId],
    queryFn: () => rostiApi.getMatch(orgId!, matchId!),
    enabled,
  })

  const { data: attendances = [], isSuccess: attendancesLoaded } = useQuery({
    queryKey: attendancesQueryKey(orgId, matchId),
    queryFn: () => rostiApi.listAttendances(orgId!, matchId!),
    enabled,
  })

  const { data: lineups = [] } = useQuery({
    queryKey: ['lineups', orgId, matchId],
    queryFn: () => rostiApi.listLineups(orgId!, matchId!),
    enabled,
  })

  const composition = useMemo(
    () => (attendancesLoaded ? lineupsOfPresentPlayers(lineups, attendances) : lineups),
    [attendances, attendancesLoaded, lineups],
  )

  const { data: messagesData } = useQuery({
    queryKey: messagesQueryKey(orgId, matchId),
    queryFn: () => rostiApi.listMessages(orgId!, matchId!),
    enabled,
    refetchInterval: 2000,
    refetchIntervalInBackground: false,
  })
  const messages = messagesData ?? []
  const visibleMessages = useMemo(
    () => mergeOutgoingMessages(messages, outgoingMessages, matchId),
    [messages, outgoingMessages, matchId],
  )

  const { data: stats = [] } = useQuery({
    queryKey: ['match-stats', orgId, matchId],
    queryFn: () => rostiApi.listMatchStats(orgId!, matchId!),
    enabled,
  })

  const myAttendance = useMemo(
    () => attendances.find((a) => a.userId === session?.user?.id),
    [attendances, session?.user?.id],
  )

  const presentPlayers = useMemo(
    () => attendances.filter((a) => a.status === 'present'),
    [attendances],
  )

  const attendanceGroups = useMemo(() => {
    const byName = (left: (typeof attendances)[number], right: (typeof attendances)[number]) =>
      left.userName.localeCompare(right.userName, dateLocale, { sensitivity: 'base' })

    return {
      present: attendances.filter((attendance) => attendance.status === 'present').sort(byName),
      pending: attendances.filter((attendance) => attendance.status === 'pending').sort(byName),
      absent: attendances.filter((attendance) => attendance.status === 'absent').sort(byName),
    }
  }, [attendances, dateLocale])

  useEffect(() => {
    const next: Record<string, PlayerStatDraft> = {}
    for (const player of presentPlayers) {
      const existing = stats.find((s) => s.userId === player.userId)
      next[player.userId] = {
        goals: existing?.goals ?? 0,
        assists: existing?.assists ?? 0,
      }
    }
    const userIds = presentPlayers.map((player) => player.userId)
    setStatDrafts((current) => {
      const pending = pendingStatSave.current
      if (!pending) return next
      if (playerStatsMatch(current, pending, userIds) && playerStatsMatch(next, pending, userIds)) {
        pendingStatSave.current = null
        return next
      }
      const merged = { ...next }
      for (const id of userIds) {
        if (current[id]) merged[id] = current[id]
      }
      return merged
    })
  }, [presentPlayers, stats])

  const loadedMatchId = match?.id
  const matchBlueScore = match?.blueScore
  const matchRedScore = match?.redScore

  useEffect(() => {
    if (!loadedMatchId) return
    const server = { blue: matchBlueScore ?? 0, red: matchRedScore ?? 0 }
    if (scoreSyncedForMatch.current !== loadedMatchId) {
      scoreSyncedForMatch.current = loadedMatchId
      savingScore.current = null
      setScoreDraft(server)
      return
    }
    setScoreDraft((current) => {
      if (current.blue === server.blue && current.red === server.red) {
        savingScore.current = null
        return current
      }
      const saving = savingScore.current
      if (
        saving &&
        saving.blue === server.blue &&
        saving.red === server.red &&
        current.blue === saving.blue &&
        current.red === saving.red
      ) {
        savingScore.current = null
        return server
      }
      return current
    })
  }, [loadedMatchId, matchBlueScore, matchRedScore])

  useEffect(() => {
    if (!isChat) return
    const conversation = chatScrollRef.current
    if (!conversation) return
    conversation.scrollTop = conversation.scrollHeight
  }, [visibleMessages, isChat])

  useEffect(() => {
    setOutgoingMessages((current) => {
      const next = pruneOutgoingMessages(current, messages, matchId)
      return next.length === current.length ? current : next
    })
  }, [matchId, messages])

  useEffect(() => {
    if (!messagesData) return

    const messageIds = new Set(messagesData.map(({ id }) => id))
    if (trackedMessageMatchId.current !== matchId || knownMessageIds.current === null) {
      trackedMessageMatchId.current = matchId
      knownMessageIds.current = messageIds
      setUnreadMessageCount(0)
      return
    }

    const previousMessageIds = knownMessageIds.current
    knownMessageIds.current = messageIds

    if (isChat) {
      setUnreadMessageCount(0)
      return
    }

    const newMessageCount = messagesData.filter(
      ({ id, authorId }) => !previousMessageIds.has(id) && authorId !== session?.user?.id,
    ).length
    if (newMessageCount > 0) {
      setUnreadMessageCount((count) => count + newMessageCount)
    }
  }, [isChat, matchId, messagesData, session?.user?.id])

  const invalidate = () => {
    void queryClient.invalidateQueries({
      queryKey: attendancesQueryKey(orgId, matchId),
    })
    void queryClient.invalidateQueries({ queryKey: ['match', orgId, matchId] })
    void queryClient.invalidateQueries({ queryKey: ['matches', orgId] })
    void queryClient.invalidateQueries({ queryKey: ['lineups', orgId, matchId] })
    void queryClient.invalidateQueries({ queryKey: messagesQueryKey(orgId, matchId) })
    void queryClient.invalidateQueries({ queryKey: ['match-stats', orgId, matchId] })
    void queryClient.invalidateQueries({ queryKey: ['player-vote', orgId, matchId] })
  }

  const rsvp = useMutation({
    mutationFn: (status: 'present' | 'absent') =>
      rostiApi.respondAttendance(orgId!, matchId!, status),
    onMutate: (status) => {
      const userId = session?.user?.id
      if (!orgId || !matchId || !userId) return
      return setOptimisticAttendance({ queryClient, orgId, matchId, userId, status })
    },
    onSuccess: invalidate,
    onError: (error: Error, _status, context) => {
      if (orgId && matchId) rollbackOptimisticAttendance(queryClient, orgId, matchId, context)
      toast.error(error.message)
    },
  })

  const cancel = useMutation({
    mutationFn: () => rostiApi.cancelMatch(orgId!, matchId!),
    onSuccess: () => {
      toast.success(t('matches.cancelSuccess'))
      invalidate()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const uncancel = useMutation({
    mutationFn: () => rostiApi.setMatchStatus(orgId!, matchId!, { status: 'scheduled' }),
    onSuccess: () => {
      toast.success(t('matches.uncancelSuccess'))
      invalidate()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const removeMatch = useMutation({
    mutationFn: () => rostiApi.deleteMatch(orgId!, matchId!),
    onSuccess: () => {
      toast.success(t('matches.deleteSuccess'))
      setIsDeleteOpen(false)
      void queryClient.invalidateQueries({ queryKey: ['matches', orgId] })
      void queryClient.removeQueries({ queryKey: ['match', orgId, matchId] })
      navigate('/matches?tab=upcoming')
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const rename = useMutation({
    mutationFn: (values: RenameMatchFormValues) => rostiApi.renameMatches(orgId!, matchId!, values),
    onSuccess: (result) => {
      toast.success(
        result.updatedCount > 1
          ? t('matches.renameSuccessFollowing', { count: result.updatedCount })
          : t('matches.renameSuccess'),
      )
      setIsRenameOpen(false)
      invalidate()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const setStatus = useMutation({
    mutationFn: (body: { status: 'scheduled' | 'played'; startsAt?: string }) =>
      rostiApi.setMatchStatus(orgId!, matchId!, body),
    onSuccess: (_match, body) => {
      toast.success(
        t(body.status === 'played' ? 'matches.markPlayedSuccess' : 'matches.reopenSuccess'),
      )
      setIsReopenOpen(false)
      invalidate()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const saveLineup = useMutation({
    mutationFn: (assignments: Array<{ userId: string; team: 'blue' | 'red' }>) =>
      rostiApi.setLineup(orgId!, matchId!, assignments),
    onSuccess: () => {
      toast.success(t('matches.detail.lineupEditor.saved'))
      setIsLineupOpen(false)
      invalidate()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const setAttendance = useMutation({
    mutationFn: ({
      userId,
      status,
    }: {
      userId: string
      status: 'present' | 'absent' | 'pending'
    }) => rostiApi.setAttendance(orgId!, matchId!, userId, status),
    onMutate: ({ userId, status }) => {
      if (!orgId || !matchId) return
      return setOptimisticAttendance({ queryClient, orgId, matchId, userId, status })
    },
    onSuccess: invalidate,
    onError: (error: Error, _variables, context) => {
      if (orgId && matchId) rollbackOptimisticAttendance(queryClient, orgId, matchId, context)
      toast.error(error.message)
    },
  })

  const sortedAttendances = useMemo(
    () => [...attendanceGroups.present, ...attendanceGroups.pending, ...attendanceGroups.absent],
    [attendanceGroups],
  )

  const postMsg = useMutation({
    mutationFn: ({ markup }: { clientId: string; markup: string }) =>
      rostiApi.postMessage(orgId!, matchId!, toPlainMentionBody(markup), extractMentionIds(markup)),
    onSuccess: (saved, { clientId }) => {
      void queryClient.cancelQueries({ queryKey: messagesQueryKey(orgId, matchId) })
      queryClient.setQueryData<MatchMessage[]>(messagesQueryKey(orgId, matchId), (current) =>
        appendMessageIfMissing(current, saved),
      )
      setOutgoingMessages((current) => confirmOutgoingMessage(current, clientId, saved.id))
      invalidate()
    },
    onError: (error: Error, { clientId, markup }) => {
      setOutgoingMessages((current) => current.filter((item) => item.clientId !== clientId))
      const restored = restoreDraftOnSendFailure(messageRef.current, markup)
      messageRef.current = restored
      setMessage(restored)
      toast.error(error.message)
    },
  })

  const handleSendMessage = () => {
    const markup = messageRef.current.trim()
    const author = session?.user
    if (!markup || !orgId || !matchId || !author) return

    const clientId = `pending-${crypto.randomUUID()}`
    messageRef.current = ''
    setMessage('')
    setOutgoingMessages((current) => [
      ...current,
      {
        clientId,
        matchId,
        markup,
        message: buildOptimisticMessage({
          clientId,
          matchId,
          authorId: author.id,
          authorName: author.name || author.email,
          authorImage: author.image,
          markup,
          createdAt: new Date().toISOString(),
        }),
      },
    ])
    postMsg.mutate({ clientId, markup })
  }

  const handleDraftChange = (value: string) => {
    messageRef.current = value
    setMessage(value)
  }

  const saveStats = useMutation({
    mutationFn: (entries: Array<{ userId: string; goals: number; assists: number }>) =>
      rostiApi.upsertMatchStats(orgId!, matchId!, entries),
    onSuccess: () => {
      toast.success(t('matches.detail.stats.saved'))
      invalidate()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const saveScore = useMutation({
    mutationFn: (score: { blue: number; red: number }) => {
      savingScore.current = score
      return rostiApi.updateMatch(orgId!, matchId!, {
        blueScore: score.blue,
        redScore: score.red,
      })
    },
    onSuccess: () => {
      toast.success(t('matches.detail.stats.scoreSaved'))
      invalidate()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  if (isLoading || !match) {
    return <div className="text-muted-foreground">{t('matches.detail.loading')}</div>
  }

  const canManageComposition = isClubAdmin && match.status !== 'cancelled'
  const canEditMatchStats = match.status !== 'cancelled'
  const showMatchResult = shouldShowMatchResult(match)

  return (
    <div className={cn('flex flex-col', isChat && 'min-h-0 flex-1')}>
      <Tabs
        value={tab}
        onValueChange={setTab}
        className={cn('w-full min-h-0 flex-col gap-0', isChat && 'flex-1')}
      >
        <div
          className={cn('shrink-0 space-y-4', isChat && 'border-b px-3 sm:px-6 pt-3 sm:pt-6 pb-3')}
        >
          <MatchDetailHeader
            match={match}
            presentCount={
              attendancesLoaded ? presentPlayers.length : (match.presentCount ?? 0)
            }
            canManage={isClubAdmin}
            isStatusPending={
              cancel.isPending || uncancel.isPending || setStatus.isPending || removeMatch.isPending
            }
            onRename={() => setIsRenameOpen(true)}
            onUncancel={() => uncancel.mutate()}
            onReopen={() => setIsReopenOpen(true)}
            onMarkPlayed={() => setStatus.mutate({ status: 'played' })}
            onCancel={() => cancel.mutate()}
            onDelete={
              isClubAdmin && isUpcomingMatch(match) && match.status === 'scheduled'
                ? () => setIsDeleteOpen(true)
                : undefined
            }
          />
          <MatchDetailTabsList unreadMessageCount={unreadMessageCount} />
        </div>

        <TabsContent
          value="summary"
          className={cn('mt-6 space-y-6 outline-none', isChat && 'px-6')}
        >
          <SummaryTab
            match={match}
            showMatchResult={showMatchResult}
            canEnterScore={shouldPromptEnterScore(match, isClubAdmin)}
            onEnterScore={() => setTab('stats')}
            myAttendance={myAttendance}
            onPresent={() => {
              if (myAttendance?.status === 'present') return
              rsvp.mutate('present')
            }}
            onAbsent={() => {
              if (myAttendance?.status === 'absent') return
              rsvp.mutate('absent')
            }}
            attendanceGroups={attendanceGroups}
            sortedAttendances={sortedAttendances}
            onSetStatus={(userId, status) => {
              const current = attendances.find((attendance) => attendance.userId === userId)
              if (current?.status === status) return
              setAttendance.mutate({ userId, status })
            }}
            statDrafts={statDrafts}
            lineups={composition}
            canManageComposition={canManageComposition}
            onEditLineup={() => setIsLineupOpen(true)}
          />
        </TabsContent>

        <TabsContent value="chat" className="flex min-h-0 flex-1 flex-col outline-none">
          <ChatTab
            messages={visibleMessages}
            currentUserId={session?.user?.id}
            scrollRef={chatScrollRef}
            draft={message}
            onDraftChange={handleDraftChange}
            onSubmit={handleSendMessage}
          />
        </TabsContent>

        <TabsContent value="stats" className={cn('mt-6 space-y-6 outline-none', isChat && 'px-6')}>
          <StatsTab
            score={scoreDraft}
            onScoreChange={setScoreDraft}
            onSaveScore={(next) => {
              if (next.blue === (match.blueScore ?? 0) && next.red === (match.redScore ?? 0)) return
              saveScore.mutate(next)
            }}
            players={presentPlayers}
            drafts={statDrafts}
            onStatChange={(userId, draft) =>
              setStatDrafts((prev) => ({ ...prev, [userId]: draft }))
            }
            onSaveStats={(next, changedUserId) => {
              const userIds = presentPlayers.map((player) => player.userId)
              const server: Record<string, PlayerStatDraft> = {}
              for (const player of presentPlayers) {
                const existing = stats.find((item) => item.userId === player.userId)
                server[player.userId] = {
                  goals: existing?.goals ?? 0,
                  assists: existing?.assists ?? 0,
                }
              }
              if (playerStatsMatch(next, server, userIds)) {
                pendingStatSave.current = null
                return
              }
              pendingStatSave.current = next
              const entries = canManageComposition
                ? presentPlayers.map((player) => ({
                    userId: player.userId,
                    goals: next[player.userId]?.goals ?? 0,
                    assists: next[player.userId]?.assists ?? 0,
                  }))
                : [
                    {
                      userId: changedUserId,
                      goals: next[changedUserId]?.goals ?? 0,
                      assists: next[changedUserId]?.assists ?? 0,
                    },
                  ]
              saveStats.mutate(entries)
            }}
            canEditScore={canManageComposition}
            canEditAllStats={canManageComposition}
            currentUserId={canEditMatchStats ? session?.user?.id : undefined}
          />
        </TabsContent>

        <TabsContent
          value="payments"
          className={cn('mt-6 space-y-6 outline-none', isChat && 'px-6')}
        >
          <PaymentsTab
            orgId={orgId ?? ''}
            matchId={matchId ?? ''}
            currentUserId={session?.user?.id}
            isClubAdmin={isClubAdmin}
          />
        </TabsContent>
      </Tabs>
      <DeleteMatchesDialog
        open={isDeleteOpen}
        scope="match"
        matchTitle={match.title}
        count={1}
        isPending={removeMatch.isPending}
        onOpenChange={setIsDeleteOpen}
        onConfirm={() => removeMatch.mutate()}
      />
      <RenameMatchDialog
        open={isRenameOpen}
        onOpenChange={setIsRenameOpen}
        currentTitle={match.title}
        isPending={rename.isPending}
        onSubmit={(values) => rename.mutate(values)}
      />
      <PostponeMatchDialog
        open={isReopenOpen}
        onOpenChange={setIsReopenOpen}
        currentStartsAt={match.startsAt}
        isPending={setStatus.isPending}
        title={t('matches.reopenTitle')}
        description={t('matches.reopenDescription')}
        confirmLabel={t('matches.reopenConfirm')}
        onConfirm={(startsAt) =>
          setStatus.mutate({ status: 'scheduled', startsAt: startsAt.toISOString() })
        }
      />
      <LineupDialog
        open={isLineupOpen}
        onOpenChange={setIsLineupOpen}
        presentPlayers={presentPlayers}
        lineups={composition}
        sportType={activeClub?.sportType}
        isPending={saveLineup.isPending}
        onSave={(assignments) => saveLineup.mutate(assignments)}
      />
    </div>
  )
}
