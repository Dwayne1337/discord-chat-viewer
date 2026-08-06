import {
  startTransition,
  type KeyboardEvent,
  type UIEvent,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import './App.css'
import {
  buildFilteredExportFilename,
  exportDiscordArchive,
  importDiscordArchive,
  isConversationInactive,
  loadConversationTranscript,
  type ArchiveProgress,
  type ConversationKind,
  type ConversationSummary,
  type DiscordArchive,
  type TranscriptEntry,
} from './lib/discordArchive'

type SortMode =
  | 'recent'
  | 'oldest'
  | 'messages'
  | 'name'
  | 'size'
  | 'blanks'
  | 'participants'
  | 'files'
type SearchScope = 'anywhere' | 'name' | 'participants' | 'server' | 'id' | 'messages'
type SearchMatchMode = 'contains' | 'all-words' | 'exact'
type ActivityFilter =
  | 'any'
  | 'active-30d'
  | 'active-90d'
  | 'active-1y'
  | 'inactive-2y'
  | 'no-timestamp'
type TriState = 'any' | 'yes' | 'no'
type SelectionFilter = 'any' | 'selected' | 'unselected'
type KindFilterValue = Exclude<ConversationKind, 'unknown'> | 'unknown'

interface AdvancedFilters {
  query: string
  searchScope: SearchScope
  matchMode: SearchMatchMode
  kinds: KindFilterValue[]
  activity: ActivityFilter
  lastActivityAfter: string
  lastActivityBefore: string
  minMessages: string
  maxMessages: string
  minParticipants: string
  maxParticipants: string
  minFiles: string
  maxFiles: string
  hasBlankRows: TriState
  hasAttachmentsInPreview: TriState
  server: string
  selection: SelectionFilter
  sortMode: SortMode
}

const EMPTY_CONVERSATIONS: ConversationSummary[] = []
const EMPTY_TRANSCRIPT: TranscriptEntry[] = []
const TWO_YEARS_MS = 1000 * 60 * 60 * 24 * 365 * 2
const ONE_YEAR_MS = 1000 * 60 * 60 * 24 * 365
const NINETY_DAYS_MS = 1000 * 60 * 60 * 24 * 90
const THIRTY_DAYS_MS = 1000 * 60 * 60 * 24 * 30
const TRANSCRIPT_INITIAL_RENDER_COUNT = 250
const TRANSCRIPT_RENDER_BATCH_COUNT = 250
const TRANSCRIPT_SCROLL_THRESHOLD_PX = 320

const DEFAULT_FILTERS: AdvancedFilters = {
  query: '',
  searchScope: 'anywhere',
  matchMode: 'contains',
  kinds: [],
  activity: 'any',
  lastActivityAfter: '',
  lastActivityBefore: '',
  minMessages: '',
  maxMessages: '',
  minParticipants: '',
  maxParticipants: '',
  minFiles: '',
  maxFiles: '',
  hasBlankRows: 'any',
  hasAttachmentsInPreview: 'any',
  server: '',
  selection: 'any',
  sortMode: 'recent',
}

const KIND_FILTER_OPTIONS: Array<{ value: KindFilterValue; label: string }> = [
  { value: 'direct', label: 'DM' },
  { value: 'group', label: 'Group' },
  { value: 'server', label: 'Server' },
  { value: 'unknown', label: 'Other' },
]

const SEARCH_SCOPE_OPTIONS: Array<{ value: SearchScope; label: string }> = [
  { value: 'anywhere', label: 'Anywhere' },
  { value: 'name', label: 'Name' },
  { value: 'participants', label: 'Participants' },
  { value: 'server', label: 'Server' },
  { value: 'id', label: 'Folder id' },
  { value: 'messages', label: 'Message text' },
]

const SEARCH_MATCH_OPTIONS: Array<{ value: SearchMatchMode; label: string }> = [
  { value: 'contains', label: 'Contains' },
  { value: 'all-words', label: 'All words' },
  { value: 'exact', label: 'Exact phrase' },
]

const ACTIVITY_FILTER_OPTIONS: Array<{ value: ActivityFilter; label: string }> = [
  { value: 'any', label: 'Any activity' },
  { value: 'active-30d', label: 'Active in 30 days' },
  { value: 'active-90d', label: 'Active in 90 days' },
  { value: 'active-1y', label: 'Active in 1 year' },
  { value: 'inactive-2y', label: 'Inactive 2y+' },
  { value: 'no-timestamp', label: 'No timestamp' },
]

const TRI_STATE_OPTIONS: Array<{ value: TriState; label: string }> = [
  { value: 'any', label: 'Any' },
  { value: 'yes', label: 'Yes' },
  { value: 'no', label: 'No' },
]

const SELECTION_FILTER_OPTIONS: Array<{ value: SelectionFilter; label: string }> = [
  { value: 'any', label: 'Any selection' },
  { value: 'selected', label: 'Selected only' },
  { value: 'unselected', label: 'Unselected only' },
]

const SORT_MODE_OPTIONS: Array<{ value: SortMode; label: string }> = [
  { value: 'recent', label: 'Recent activity' },
  { value: 'oldest', label: 'Oldest activity' },
  { value: 'messages', label: 'Message count' },
  { value: 'name', label: 'Name' },
  { value: 'size', label: 'Archive size' },
  { value: 'blanks', label: 'Blank rows' },
  { value: 'participants', label: 'Participants' },
  { value: 'files', label: 'File count' },
]

const DISPLAY_GLYPH_FALLBACKS: Record<string, string> = {
  '⸸': '†',
}

function App() {
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const [archive, setArchive] = useState<DiscordArchive | null>(null)
  const [activeConversationId, setActiveConversationId] = useState<string | null>(
    null,
  )
  const [selectedConversationIds, setSelectedConversationIds] = useState<Set<string>>(
    new Set(),
  )
  const [filters, setFilters] = useState<AdvancedFilters>(DEFAULT_FILTERS)
  const [advancedFiltersOpen, setAdvancedFiltersOpen] = useState(false)
  const [busyMessage, setBusyMessage] = useState<string | null>(null)
  const [busyMode, setBusyMode] = useState<'import' | 'export' | null>(null)
  const [progress, setProgress] = useState<ArchiveProgress | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [showUserInfo, setShowUserInfo] = useState(false)
  const [showFiles, setShowFiles] = useState(false)
  const [transcriptsByConversationId, setTranscriptsByConversationId] = useState<
    Record<string, TranscriptEntry[]>
  >({})
  const [transcriptError, setTranscriptError] = useState<string | null>(null)
  const [loadingTranscriptConversationId, setLoadingTranscriptConversationId] =
    useState<string | null>(null)
  const [loadingTranscriptRowCount, setLoadingTranscriptRowCount] = useState(0)
  const [visibleTranscriptCount, setVisibleTranscriptCount] = useState(
    TRANSCRIPT_INITIAL_RENDER_COUNT,
  )
  const [leftSidebarOpen, setLeftSidebarOpen] = useState(false)
  const [rightSidebarOpen, setRightSidebarOpen] = useState(false)
  const [bottomBarOpen, setBottomBarOpen] = useState(false)

  const deferredQuery = useDeferredValue(filters.query.trim().toLowerCase())
  const conversations = archive?.conversations ?? EMPTY_CONVERSATIONS
  const inactiveConversationCount = useMemo(() => {
    const inactiveCutoffMs = Date.now() - TWO_YEARS_MS

    return conversations.reduce(
      (sum, conversation) =>
        sum + (isConversationInactive(conversation, inactiveCutoffMs) ? 1 : 0),
      0,
    )
  }, [conversations])

  const serverOptions = useMemo(() => {
    const names = new Set<string>()

    for (const conversation of conversations) {
      if (conversation.serverName) {
        names.add(conversation.serverName)
      }
    }

    return Array.from(names).sort((left, right) => left.localeCompare(right))
  }, [conversations])

  const activeFilterCount = useMemo(
    () => countActiveFilters(filters),
    [filters],
  )

  const filteredConversations = useMemo(() => {
    const nowMs = Date.now()
    const minMessages = parseOptionalNumber(filters.minMessages)
    const maxMessages = parseOptionalNumber(filters.maxMessages)
    const minParticipants = parseOptionalNumber(filters.minParticipants)
    const maxParticipants = parseOptionalNumber(filters.maxParticipants)
    const minFiles = parseOptionalNumber(filters.minFiles)
    const maxFiles = parseOptionalNumber(filters.maxFiles)
    const afterMs = parseDateInputStartMs(filters.lastActivityAfter)
    const beforeMs = parseDateInputEndMs(filters.lastActivityBefore)
    const kindSet =
      filters.kinds.length > 0 ? new Set<ConversationKind>(filters.kinds) : null
    const queryTokens =
      filters.matchMode === 'all-words'
        ? deferredQuery.split(/\s+/).filter(Boolean)
        : []

    return conversations
      .filter((conversation) => {
        if (kindSet && !kindSet.has(conversation.kind)) {
          return false
        }

        if (filters.server && conversation.serverName !== filters.server) {
          return false
        }

        if (filters.selection === 'selected' && !selectedConversationIds.has(conversation.id)) {
          return false
        }

        if (
          filters.selection === 'unselected' &&
          selectedConversationIds.has(conversation.id)
        ) {
          return false
        }

        if (!matchesActivityFilter(conversation, filters.activity, nowMs)) {
          return false
        }

        if (afterMs !== undefined) {
          if (
            conversation.lastActivityMs === undefined ||
            conversation.lastActivityMs < afterMs
          ) {
            return false
          }
        }

        if (beforeMs !== undefined) {
          if (
            conversation.lastActivityMs === undefined ||
            conversation.lastActivityMs > beforeMs
          ) {
            return false
          }
        }

        if (minMessages !== undefined && conversation.messageCount < minMessages) {
          return false
        }

        if (maxMessages !== undefined && conversation.messageCount > maxMessages) {
          return false
        }

        if (
          minParticipants !== undefined &&
          conversation.participants.length < minParticipants
        ) {
          return false
        }

        if (
          maxParticipants !== undefined &&
          conversation.participants.length > maxParticipants
        ) {
          return false
        }

        if (minFiles !== undefined && conversation.fileCount < minFiles) {
          return false
        }

        if (maxFiles !== undefined && conversation.fileCount > maxFiles) {
          return false
        }

        if (filters.hasBlankRows === 'yes' && conversation.blankMessageCount <= 0) {
          return false
        }

        if (filters.hasBlankRows === 'no' && conversation.blankMessageCount > 0) {
          return false
        }

        if (filters.hasAttachmentsInPreview !== 'any') {
          const hasAttachments = conversation.latestSnippets.some(
            (snippet) => snippet.attachmentCount > 0,
          )

          if (filters.hasAttachmentsInPreview === 'yes' && !hasAttachments) {
            return false
          }

          if (filters.hasAttachmentsInPreview === 'no' && hasAttachments) {
            return false
          }
        }

        return matchesSearchQuery(
          conversation,
          deferredQuery,
          filters.searchScope,
          filters.matchMode,
          queryTokens,
        )
      })
      .sort((left, right) => compareConversations(left, right, filters.sortMode))
  }, [conversations, deferredQuery, filters, selectedConversationIds])

  const activeConversation =
    filteredConversations.find(
      (conversation) => conversation.id === activeConversationId,
    ) ??
    conversations.find((conversation) => conversation.id === activeConversationId) ??
    filteredConversations[0] ??
    null

  const selectedCount = selectedConversationIds.size
  const filteredConversationIds = new Set(
    filteredConversations.map((conversation) => conversation.id),
  )
  const filteredMessages = filteredConversations.reduce(
    (sum, conversation) => sum + conversation.messageCount,
    0,
  )
  const filteredBlankRows = filteredConversations.reduce(
    (sum, conversation) => sum + conversation.blankMessageCount,
    0,
  )
  const totalMessages = conversations.reduce(
    (sum, conversation) => sum + conversation.messageCount,
    0,
  )
  const totalBlankRows = archive?.totalBlankMessageCount ?? 0
  const activeTranscript = activeConversation
    ? transcriptsByConversationId[activeConversation.id]
    : undefined
  const visibleTranscript = activeTranscript
    ? activeTranscript
        .slice(Math.max(activeTranscript.length - visibleTranscriptCount, 0))
        .reverse()
    : EMPTY_TRANSCRIPT
  const hiddenTranscriptCount = Math.max(
    (activeTranscript?.length ?? 0) - visibleTranscript.length,
    0,
  )
  const showWorkspaceDrawers = activeConversation
    ? showUserInfo || showFiles
    : false

  useEffect(() => {
    if (!activeConversationId && filteredConversations[0]) {
      setActiveConversationId(filteredConversations[0].id)
      return
    }

    if (
      activeConversationId &&
      !conversations.some((conversation) => conversation.id === activeConversationId)
    ) {
      setActiveConversationId(filteredConversations[0]?.id ?? null)
    }
  }, [activeConversationId, conversations, filteredConversations])

  useEffect(() => {
    setShowUserInfo(false)
    setShowFiles(false)
    setVisibleTranscriptCount(TRANSCRIPT_INITIAL_RENDER_COUNT)
    setLoadingTranscriptRowCount(0)
  }, [activeConversationId])

  useEffect(() => {
    if (!archive || !activeConversation) {
      setTranscriptError(null)
      setLoadingTranscriptConversationId(null)
      setLoadingTranscriptRowCount(0)
      return
    }

    if (activeTranscript) {
      setTranscriptError(null)
      setLoadingTranscriptRowCount(0)
      return
    }

    let cancelled = false
    const conversationId = activeConversation.id

    setTranscriptError(null)
    setLoadingTranscriptConversationId(conversationId)
    setLoadingTranscriptRowCount(0)

    void loadConversationTranscript(archive.sourceFile, conversationId, {
      onProgress: (loaded) => {
        if (cancelled) {
          return
        }

        setLoadingTranscriptRowCount((current) =>
          loaded > current ? loaded : current,
        )
      },
    })
      .then((entries) => {
        if (cancelled) {
          return
        }

        startTransition(() => {
          setTranscriptsByConversationId((current) => {
            if (current[conversationId]) {
              return current
            }

            return {
              ...current,
              [conversationId]: entries,
            }
          })
        })
      })
      .catch((caught) => {
        if (cancelled) {
          return
        }

        setTranscriptError(
          caught instanceof Error
            ? caught.message
            : 'The full transcript could not be loaded.',
        )
      })
      .finally(() => {
        if (cancelled) {
          return
        }

        setLoadingTranscriptConversationId((current) =>
          current === conversationId ? null : current,
        )
        setLoadingTranscriptRowCount(0)
      })

    return () => {
      cancelled = true
    }
  }, [activeConversation, activeTranscript, archive])

  async function handleFileImport(file: File) {
    if (!file.name.toLowerCase().endsWith('.zip')) {
      setError('Pick a Discord export zip file.')
      return
    }

    setBusyMessage('Importing archive')
    setBusyMode('import')
    setProgress(null)
    setError(null)

    // Let the busy overlay paint before CPU-heavy zip work starts.
    await yieldToBrowser()

    try {
      const parsedArchive = await importDiscordArchive(file, setProgress)

      startTransition(() => {
        setArchive(parsedArchive)
        setSelectedConversationIds(new Set())
        setTranscriptsByConversationId({})
        setFilters(DEFAULT_FILTERS)
        setAdvancedFiltersOpen(false)
        setActiveConversationId(parsedArchive.conversations[0]?.id ?? null)
      })
      setShowUserInfo(false)
      setShowFiles(false)
      setTranscriptError(null)
      setLoadingTranscriptConversationId(null)
    } catch (caught) {
      const message =
        caught instanceof Error ? caught.message : 'The archive could not be read.'
      setError(message)
    } finally {
      setBusyMessage(null)
      setBusyMode(null)
      setProgress(null)
    }
  }

  async function handleFilteredExport() {
    if (!archive || filteredConversations.length === 0) {
      return
    }

    // Slim package: Account + filtered Messages + Servers metadata only.
    // Keeps the archive small enough for Helium/Discrub package purge.
    const exportOptions = {
      mode: 'selected-only' as const,
      slim: true,
    }

    setBusyMessage('Exporting filtered package')
    setBusyMode('export')
    setProgress(null)
    setError(null)

    // Let the busy overlay paint before CPU-heavy zip work starts.
    await yieldToBrowser()

    try {
      const blob = await exportDiscordArchive(
        archive,
        filteredConversationIds,
        exportOptions,
        setProgress,
      )

      downloadBlob(
        blob,
        buildFilteredExportFilename(archive.sourceFile.name),
      )
    } catch (caught) {
      const message =
        caught instanceof Error ? caught.message : 'The export failed to finish.'
      setError(message)
    } finally {
      setBusyMessage(null)
      setBusyMode(null)
      setProgress(null)
    }
  }

  function toggleConversation(id: string) {
    setSelectedConversationIds((current) => {
      const next = new Set(current)

      if (next.has(id)) {
        next.delete(id)
      } else {
        next.add(id)
      }

      return next
    })
  }

  function setVisibleSelection(nextValue: boolean) {
    setSelectedConversationIds((current) => {
      const next = new Set(current)

      for (const conversation of filteredConversations) {
        if (nextValue) {
          next.add(conversation.id)
        } else {
          next.delete(conversation.id)
        }
      }

      return next
    })
  }

  function revealMoreTranscriptRows() {
    if (!activeTranscript || visibleTranscriptCount >= activeTranscript.length) {
      return
    }

    startTransition(() => {
      setVisibleTranscriptCount((current) =>
        Math.min(current + TRANSCRIPT_RENDER_BATCH_COUNT, activeTranscript.length),
      )
    })
  }

  function handleTranscriptScroll(event: UIEvent<HTMLDivElement>) {
    if (!hiddenTranscriptCount) {
      return
    }

    const { scrollHeight, scrollTop, clientHeight } = event.currentTarget

    if (scrollHeight - scrollTop - clientHeight <= TRANSCRIPT_SCROLL_THRESHOLD_PX) {
      revealMoreTranscriptRows()
    }
  }

  const statusSummary = error
    ? 'Error'
    : busyMessage
      ? busyMessage
      : archive
        ? `${formatCount(filteredConversations.length)} chats · ${formatCount(selectedCount)} selected`
        : 'No archive loaded'

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar__title">
          <h1>Discord archive workbench</h1>
          <p>Import · filter · export slim package.zip</p>
        </div>
        <div className="topbar__actions">
          <button
            className="button button--primary"
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={Boolean(busyMessage)}
          >
            Import package.zip
          </button>
          <button
            className="button button--ghost"
            type="button"
            onClick={() => void handleFilteredExport()}
            disabled={!archive || filteredConversations.length === 0 || Boolean(busyMessage)}
          >
            Export filtered
          </button>
        </div>
      </header>

      <input
        ref={fileInputRef}
        className="visually-hidden"
        type="file"
        accept=".zip,application/zip"
        onChange={(event) => {
          const file = event.target.files?.[0]

          if (file) {
            void handleFileImport(file)
          }

          event.currentTarget.value = ''
        }}
      />

      <div className="workspace">
        {/* ── Left: chats / filters ─────────────────────────────────────── */}
        {leftSidebarOpen ? (
          <aside className="sidebar sidebar--left" aria-label="Chats sidebar">
            <div className="sidebar__header">
              <h2>Chats</h2>
              <button
                className="icon-button"
                type="button"
                aria-label="Collapse chats sidebar"
                aria-expanded={true}
                onClick={() => setLeftSidebarOpen(false)}
              >
                <span className="icon-button__glyph" aria-hidden="true">
                  ‹
                </span>
              </button>
            </div>

            <div className="sidebar__body">
              <div className="sidebar__section sidebar__section--filters">
                <div className="sidebar__heading">
                  <div>
                    <p className="panel__label">Filters</p>
                    <h2>Narrow the list</h2>
                  </div>
                  <div className="filter-heading-meta">
                    {activeFilterCount > 0 ? (
                      <span className="meter meter--accent">
                        {activeFilterCount} active
                      </span>
                    ) : null}
                    <span className="meter">{selectedCount} selected</span>
                  </div>
                </div>

                <div className="field">
                  <label htmlFor="conversation-search">Search</label>
                  <input
                    id="conversation-search"
                    type="search"
                    placeholder="Name, participant, server, id, message…"
                    value={filters.query}
                    onChange={(event) =>
                      setFilters((current) => ({
                        ...current,
                        query: event.target.value,
                      }))
                    }
                    disabled={!archive}
                  />
                </div>

                <div className="filter-grid">
                  <FilterDropdown
                    disabled={!archive}
                    label="Search in"
                    options={SEARCH_SCOPE_OPTIONS}
                    value={filters.searchScope}
                    onChange={(searchScope) =>
                      setFilters((current) => ({ ...current, searchScope }))
                    }
                  />
                  <FilterDropdown
                    disabled={!archive}
                    label="Match"
                    options={SEARCH_MATCH_OPTIONS}
                    value={filters.matchMode}
                    onChange={(matchMode) =>
                      setFilters((current) => ({ ...current, matchMode }))
                    }
                  />
                </div>

                <div className="filter-block">
                  <span className="filter-block__label">Type</span>
                  <div className="filter-strip">
                    {KIND_FILTER_OPTIONS.map((option) => {
                      const active = filters.kinds.includes(option.value)

                      return (
                        <button
                          key={option.value}
                          className={`button button--chip button--small ${active ? 'is-active' : ''}`}
                          type="button"
                          disabled={!archive}
                          aria-pressed={active}
                          onClick={() =>
                            setFilters((current) => ({
                              ...current,
                              kinds: toggleKindFilter(current.kinds, option.value),
                            }))
                          }
                        >
                          {option.label}
                        </button>
                      )
                    })}
                  </div>
                  <p className="toolbar-note">Leave empty to include every type.</p>
                </div>

                <div className="filter-grid">
                  <FilterDropdown
                    disabled={!archive}
                    label="Activity"
                    options={ACTIVITY_FILTER_OPTIONS}
                    value={filters.activity}
                    onChange={(activity) =>
                      setFilters((current) => ({ ...current, activity }))
                    }
                  />
                  <FilterDropdown
                    disabled={!archive}
                    label="Sort"
                    options={SORT_MODE_OPTIONS}
                    value={filters.sortMode}
                    onChange={(sortMode) =>
                      setFilters((current) => ({ ...current, sortMode }))
                    }
                  />
                </div>

                {archive ? (
                  <p className="toolbar-note">
                    {formatCount(inactiveConversationCount)} chats inactive 2y+
                  </p>
                ) : null}

                <div className="filter-advanced-toggle">
                  <button
                    className="button button--ghost button--small"
                    type="button"
                    disabled={!archive}
                    aria-expanded={advancedFiltersOpen}
                    onClick={() => setAdvancedFiltersOpen((current) => !current)}
                  >
                    {advancedFiltersOpen ? 'Hide advanced' : 'Show advanced'}
                  </button>
                  <button
                    className="button button--ghost button--small"
                    type="button"
                    disabled={!archive || activeFilterCount === 0}
                    onClick={() => setFilters(DEFAULT_FILTERS)}
                  >
                    Reset filters
                  </button>
                </div>

                {advancedFiltersOpen ? (
                  <div className="filter-advanced">
                    <div className="filter-grid">
                      <div className="field">
                        <label htmlFor="activity-after">Last activity after</label>
                        <input
                          id="activity-after"
                          type="date"
                          value={filters.lastActivityAfter}
                          disabled={!archive}
                          onChange={(event) =>
                            setFilters((current) => ({
                              ...current,
                              lastActivityAfter: event.target.value,
                            }))
                          }
                        />
                      </div>
                      <div className="field">
                        <label htmlFor="activity-before">Last activity before</label>
                        <input
                          id="activity-before"
                          type="date"
                          value={filters.lastActivityBefore}
                          disabled={!archive}
                          onChange={(event) =>
                            setFilters((current) => ({
                              ...current,
                              lastActivityBefore: event.target.value,
                            }))
                          }
                        />
                      </div>
                    </div>

                    <div className="filter-grid">
                      <div className="field">
                        <label htmlFor="min-messages">Min messages</label>
                        <input
                          id="min-messages"
                          type="number"
                          min={0}
                          inputMode="numeric"
                          placeholder="0"
                          value={filters.minMessages}
                          disabled={!archive}
                          onChange={(event) =>
                            setFilters((current) => ({
                              ...current,
                              minMessages: event.target.value,
                            }))
                          }
                        />
                      </div>
                      <div className="field">
                        <label htmlFor="max-messages">Max messages</label>
                        <input
                          id="max-messages"
                          type="number"
                          min={0}
                          inputMode="numeric"
                          placeholder="∞"
                          value={filters.maxMessages}
                          disabled={!archive}
                          onChange={(event) =>
                            setFilters((current) => ({
                              ...current,
                              maxMessages: event.target.value,
                            }))
                          }
                        />
                      </div>
                    </div>

                    <div className="filter-grid">
                      <div className="field">
                        <label htmlFor="min-participants">Min participants</label>
                        <input
                          id="min-participants"
                          type="number"
                          min={0}
                          inputMode="numeric"
                          placeholder="0"
                          value={filters.minParticipants}
                          disabled={!archive}
                          onChange={(event) =>
                            setFilters((current) => ({
                              ...current,
                              minParticipants: event.target.value,
                            }))
                          }
                        />
                      </div>
                      <div className="field">
                        <label htmlFor="max-participants">Max participants</label>
                        <input
                          id="max-participants"
                          type="number"
                          min={0}
                          inputMode="numeric"
                          placeholder="∞"
                          value={filters.maxParticipants}
                          disabled={!archive}
                          onChange={(event) =>
                            setFilters((current) => ({
                              ...current,
                              maxParticipants: event.target.value,
                            }))
                          }
                        />
                      </div>
                    </div>

                    <div className="filter-grid">
                      <div className="field">
                        <label htmlFor="min-files">Min files</label>
                        <input
                          id="min-files"
                          type="number"
                          min={0}
                          inputMode="numeric"
                          placeholder="0"
                          value={filters.minFiles}
                          disabled={!archive}
                          onChange={(event) =>
                            setFilters((current) => ({
                              ...current,
                              minFiles: event.target.value,
                            }))
                          }
                        />
                      </div>
                      <div className="field">
                        <label htmlFor="max-files">Max files</label>
                        <input
                          id="max-files"
                          type="number"
                          min={0}
                          inputMode="numeric"
                          placeholder="∞"
                          value={filters.maxFiles}
                          disabled={!archive}
                          onChange={(event) =>
                            setFilters((current) => ({
                              ...current,
                              maxFiles: event.target.value,
                            }))
                          }
                        />
                      </div>
                    </div>

                    <div className="filter-grid">
                      <FilterDropdown
                        disabled={!archive}
                        label="Blank rows"
                        options={TRI_STATE_OPTIONS}
                        value={filters.hasBlankRows}
                        onChange={(hasBlankRows) =>
                          setFilters((current) => ({ ...current, hasBlankRows }))
                        }
                      />
                      <FilterDropdown
                        disabled={!archive}
                        label="Attachments in preview"
                        options={TRI_STATE_OPTIONS}
                        value={filters.hasAttachmentsInPreview}
                        onChange={(hasAttachmentsInPreview) =>
                          setFilters((current) => ({
                            ...current,
                            hasAttachmentsInPreview,
                          }))
                        }
                      />
                    </div>

                    <div className="filter-grid">
                      <div className="field">
                        <label htmlFor="server-filter">Server</label>
                        <select
                          id="server-filter"
                          value={filters.server}
                          disabled={!archive || serverOptions.length === 0}
                          onChange={(event) =>
                            setFilters((current) => ({
                              ...current,
                              server: event.target.value,
                            }))
                          }
                        >
                          <option value="">All servers</option>
                          {serverOptions.map((serverName) => (
                            <option key={serverName} value={serverName}>
                              {formatDisplayText(serverName)}
                            </option>
                          ))}
                        </select>
                      </div>
                      <FilterDropdown
                        disabled={!archive}
                        label="Selection"
                        options={SELECTION_FILTER_OPTIONS}
                        value={filters.selection}
                        onChange={(selection) =>
                          setFilters((current) => ({ ...current, selection }))
                        }
                      />
                    </div>
                  </div>
                ) : null}

                <div className="action-strip">
                  <span className="action-strip__label">Selection</span>
                  <div className="action-strip__buttons">
                    <button
                      className="button button--chip button--small"
                      type="button"
                      onClick={() => setVisibleSelection(true)}
                      disabled={!filteredConversations.length}
                    >
                      Select shown
                    </button>
                    <button
                      className="button button--chip button--small"
                      type="button"
                      onClick={() => setVisibleSelection(false)}
                      disabled={!selectedCount}
                    >
                      Clear shown
                    </button>
                    <button
                      className="button button--chip button--small"
                      type="button"
                      onClick={() => setSelectedConversationIds(new Set())}
                      disabled={!selectedCount}
                    >
                      Clear all
                    </button>
                  </div>
                </div>
              </div>

              <div className="sidebar__section sidebar__section--fill">
                <div className="sidebar__heading sidebar__heading--tight">
                  <div>
                    <p className="panel__label">List</p>
                    <h2>
                      {archive ? formatCount(filteredConversations.length) : '0'} shown
                    </h2>
                  </div>
                </div>

                {archive ? (
                  <div className="conversation-list" role="list">
                    {filteredConversations.map((conversation) => {
                      const selected = selectedConversationIds.has(conversation.id)
                      const active = activeConversation?.id === conversation.id

                      return (
                        <article
                          className={`conversation-card ${active ? 'is-active' : ''}`}
                          key={conversation.id}
                        >
                          <div className="conversation-card__check">
                            <input
                              aria-label={`Select ${formatDisplayText(conversation.displayName)}`}
                              checked={selected}
                              type="checkbox"
                              onChange={() => toggleConversation(conversation.id)}
                            />
                          </div>
                          <button
                            className="conversation-card__button"
                            type="button"
                            onClick={() => setActiveConversationId(conversation.id)}
                          >
                            <div className="conversation-card__title">
                              <strong title={conversation.displayName}>
                                {formatDisplayText(conversation.displayName)}
                              </strong>
                              <span>{labelForKind(conversation.kind)}</span>
                            </div>
                            <p className="conversation-card__meta">
                              {formatCount(conversation.messageCount)} messages
                              <span className="separator">·</span>
                              {conversation.lastActivityAt
                                ? formatDateTime(conversation.lastActivityAt)
                                : 'No timestamp'}
                            </p>
                            <p className="conversation-card__snippet">
                              {conversation.latestSnippets[0]?.content ??
                                'No text preview found in the exported transcript.'}
                            </p>
                          </button>
                        </article>
                      )
                    })}
                  </div>
                ) : (
                  <div className="empty-list">
                    <p>No archive loaded yet.</p>
                  </div>
                )}
              </div>
            </div>
          </aside>
        ) : (
          <div className="rail" aria-label="Chats sidebar collapsed">
            <button
              className="icon-button"
              type="button"
              aria-label="Expand chats sidebar"
              aria-expanded={false}
              onClick={() => setLeftSidebarOpen(true)}
            >
              <span className="icon-button__glyph" aria-hidden="true">
                ›
              </span>
            </button>
            {archive ? (
              <span className="rail__badge" title="Visible chats">
                {filteredConversations.length > 999
                  ? '999+'
                  : filteredConversations.length}
              </span>
            ) : null}
            <span className="rail__label">Chats</span>
          </div>
        )}

        {/* ── Center: transcript ────────────────────────────────────────── */}
        <main className="main-panel">
          {activeConversation ? (
            <>
              <div className="main-panel__header">
                <div>
                  <p className="panel__label">Transcript</p>
                  <h2 title={activeConversation.displayName}>
                    {formatDisplayText(activeConversation.displayName)}
                  </h2>
                </div>
                <span className="meter">
                  {activeTranscript
                    ? `${formatCount(visibleTranscript.length)} / ${formatCount(activeTranscript.length)} shown`
                    : `${formatCount(activeConversation.messageCount)} rows`}
                </span>
              </div>

              <div className="main-panel__body">
                {loadingTranscriptConversationId === activeConversation.id &&
                !activeTranscript ? (
                  <div className="panel-state">
                    <p className="muted">
                      Loading transcript rows for this chat.
                      {loadingTranscriptRowCount
                        ? ` ${formatCount(loadingTranscriptRowCount)} found so far.`
                        : ''}
                    </p>
                  </div>
                ) : transcriptError ? (
                  <div className="status-box" role="alert">
                    <p>{transcriptError}</p>
                  </div>
                ) : activeTranscript?.length ? (
                  <div className="transcript-box" onScroll={handleTranscriptScroll}>
                    {visibleTranscript.map((entry) => (
                      <article
                        className={`excerpt transcript-entry ${entry.isBlank ? 'is-blank' : ''}`}
                        key={`${entry.id}-${entry.timestamp ?? 'no-time'}`}
                      >
                        <header>
                          <strong title={entry.author}>
                            {formatDisplayText(entry.author)}
                          </strong>
                          <span>
                            {entry.timestamp
                              ? formatDateTime(entry.timestamp)
                              : 'No timestamp'}
                          </span>
                        </header>
                        <p>{entry.content}</p>
                      </article>
                    ))}
                    {hiddenTranscriptCount ? (
                      <div className="transcript-footer">
                        <p className="muted">
                          {formatCount(hiddenTranscriptCount)} older rows still
                          hidden. Scroll down or load the next batch.
                        </p>
                        <button
                          className="button button--ghost button--small"
                          type="button"
                          onClick={revealMoreTranscriptRows}
                        >
                          Show next {formatCount(TRANSCRIPT_RENDER_BATCH_COUNT)}
                        </button>
                      </div>
                    ) : null}
                  </div>
                ) : (
                  <p className="muted">
                    {activeConversation.blankMessageCount > 0
                      ? `This chat has ${formatCount(activeConversation.blankMessageCount)} blank rows but no visible text messages in the export.`
                      : 'The importer found this chat folder, but not a transcript shape it could expand.'}
                  </p>
                )}
              </div>
            </>
          ) : (
            <div className="main-panel__empty">
              <div>
                <h2>No chat selected</h2>
                <p className="muted">
                  Import a package, expand the chats rail, then pick a conversation
                  to read its transcript.
                </p>
              </div>
            </div>
          )}
        </main>

        {/* ── Right: details ────────────────────────────────────────────── */}
        {rightSidebarOpen ? (
          <aside className="sidebar sidebar--right" aria-label="Details sidebar">
            <div className="sidebar__header">
              <h2>Details</h2>
              <button
                className="icon-button"
                type="button"
                aria-label="Collapse details sidebar"
                aria-expanded={true}
                onClick={() => setRightSidebarOpen(false)}
              >
                <span className="icon-button__glyph" aria-hidden="true">
                  ›
                </span>
              </button>
            </div>

            <div className="sidebar__body">
              <div className="sidebar__section sidebar__section--fill sidebar__section--scroll">
                <div className="workspace-summary">
                  <div className="workspace-summary__header">
                    <div>
                      <h2>Workspace</h2>
                      <p>
                        Export includes chats visible after filters. Package is slimmed
                        for Discrub/Helium (Account, Messages, Servers only).
                      </p>
                    </div>
                  </div>

                  <div className="workspace-summary__grid">
                    <section className="summary-card">
                      <div className="summary-card__header">
                        <div>
                          <h3>Export scope</h3>
                          <p className="summary-card__subline">
                            Next export uses the visible chat list.
                          </p>
                        </div>
                      </div>
                      <dl className="summary-list">
                        <div>
                          <dt>Chats in archive</dt>
                          <dd>{formatCount(conversations.length)}</dd>
                        </div>
                        <div>
                          <dt>Total messages</dt>
                          <dd>{formatCount(totalMessages)}</dd>
                        </div>
                        <div>
                          <dt>Visible chats</dt>
                          <dd>{formatCount(filteredConversations.length)}</dd>
                        </div>
                        <div>
                          <dt>Visible messages</dt>
                          <dd>{formatCount(filteredMessages)}</dd>
                        </div>
                        <div>
                          <dt>Blank rows</dt>
                          <dd>{formatCount(totalBlankRows)}</dd>
                        </div>
                        <div>
                          <dt>Visible blank rows</dt>
                          <dd>{formatCount(filteredBlankRows)}</dd>
                        </div>
                      </dl>
                    </section>

                    {activeConversation ? (
                      <section className="summary-card">
                        <div className="summary-card__header">
                          <div className="summary-card__title">
                            <h3 title={activeConversation.displayName}>
                              {formatDisplayText(activeConversation.displayName)}
                            </h3>
                            <p className="summary-card__subline">
                              {labelForKind(activeConversation.kind)}
                            </p>
                          </div>
                          <span className="meter">
                            {selectedConversationIds.has(activeConversation.id)
                              ? 'Selected'
                              : 'Not selected'}
                          </span>
                        </div>

                        <dl className="summary-list">
                          <div>
                            <dt>Messages</dt>
                            <dd>{formatCount(activeConversation.messageCount)}</dd>
                          </div>
                          <div>
                            <dt>Blank rows</dt>
                            <dd>{formatCount(activeConversation.blankMessageCount)}</dd>
                          </div>
                          <div>
                            <dt>Last activity</dt>
                            <dd title={activeConversation.lastActivityAt ?? 'Unknown'}>
                              {activeConversation.lastActivityAt
                                ? formatDateTime(activeConversation.lastActivityAt)
                                : 'Unknown'}
                            </dd>
                          </div>
                        </dl>

                        <div className="summary-card__footer">
                          <button
                            className="button button--ghost button--small"
                            type="button"
                            onClick={() => setShowUserInfo((current) => !current)}
                          >
                            {showUserInfo ? 'Hide user info' : 'Show user info'}
                          </button>
                        </div>
                      </section>
                    ) : null}

                    {activeConversation ? (
                      <section className="summary-card">
                        <div className="summary-card__header">
                          <div>
                            <h3>Package contents</h3>
                            <p className="summary-card__subline">
                              {activeConversation.fileCount
                                ? `${formatCount(activeConversation.fileCount)} files packaged with this chat.`
                                : 'No files packaged with this chat.'}
                            </p>
                          </div>
                        </div>

                        <dl className="summary-list">
                          <div>
                            <dt>Folder id</dt>
                            <dd title={activeConversation.id}>{activeConversation.id}</dd>
                          </div>
                          <div>
                            <dt>Archive size</dt>
                            <dd>{formatBytes(activeConversation.totalBytes)}</dd>
                          </div>
                          <div>
                            <dt>Participants</dt>
                            <dd>{formatCount(activeConversation.participants.length)}</dd>
                          </div>
                          <div>
                            <dt>Server</dt>
                            <dd title={activeConversation.serverName ?? 'None'}>
                              {activeConversation.serverName
                                ? formatDisplayText(activeConversation.serverName)
                                : 'None'}
                            </dd>
                          </div>
                        </dl>

                        <div className="summary-card__footer">
                          <button
                            className="button button--ghost button--small"
                            type="button"
                            onClick={() => setShowFiles((current) => !current)}
                          >
                            {showFiles ? 'Hide files' : 'Show files'}
                          </button>
                        </div>
                      </section>
                    ) : null}
                  </div>

                  {showWorkspaceDrawers && activeConversation ? (
                    <div className="workspace-summary__drawers">
                      {showUserInfo ? (
                        <section className="summary-drawer">
                          <h3>User info</h3>
                          <dl className="detail-grid">
                            <div>
                              <dt>Folder id</dt>
                              <dd>{activeConversation.id}</dd>
                            </div>
                            <div>
                              <dt>Type</dt>
                              <dd>{labelForKind(activeConversation.kind)}</dd>
                            </div>
                            <div>
                              <dt>Messages</dt>
                              <dd>{formatCount(activeConversation.messageCount)}</dd>
                            </div>
                            <div>
                              <dt>Blank rows</dt>
                              <dd>{formatCount(activeConversation.blankMessageCount)}</dd>
                            </div>
                            <div>
                              <dt>Files</dt>
                              <dd>{formatCount(activeConversation.fileCount)}</dd>
                            </div>
                            <div>
                              <dt>Archive size</dt>
                              <dd>{formatBytes(activeConversation.totalBytes)}</dd>
                            </div>
                            <div>
                              <dt>Last activity</dt>
                              <dd>
                                {activeConversation.lastActivityAt
                                  ? formatDateTime(activeConversation.lastActivityAt)
                                  : 'Unknown'}
                              </dd>
                            </div>
                          </dl>

                          {activeConversation.serverName ||
                          activeConversation.participants.length ? (
                            <div className="stack">
                              {activeConversation.serverName ? (
                                <div>
                                  <h3>Server</h3>
                                  <p title={activeConversation.serverName}>
                                    {formatDisplayText(activeConversation.serverName)}
                                  </p>
                                </div>
                              ) : null}

                              {activeConversation.participants.length ? (
                                <div>
                                  <h3>Participants</h3>
                                  <p title={activeConversation.participants.join(', ')}>
                                    {activeConversation.participants
                                      .map((participant) => formatDisplayText(participant))
                                      .join(', ')}
                                  </p>
                                </div>
                              ) : null}
                            </div>
                          ) : null}
                        </section>
                      ) : null}

                      {showFiles ? (
                        <section className="summary-drawer">
                          <div className="summary-drawer__header">
                            <h3>Package files</h3>
                            <span className="meter">
                              {formatCount(activeConversation.fileCount)}
                            </span>
                          </div>
                          {activeConversation.files.length ? (
                            <div className="file-list">
                              {activeConversation.files.map((path) => (
                                <code key={path}>{path}</code>
                              ))}
                            </div>
                          ) : (
                            <p className="muted">No files are packaged with this chat.</p>
                          )}
                        </section>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </div>
            </div>
          </aside>
        ) : (
          <div className="rail rail--right" aria-label="Details sidebar collapsed">
            <button
              className="icon-button"
              type="button"
              aria-label="Expand details sidebar"
              aria-expanded={false}
              onClick={() => setRightSidebarOpen(true)}
            >
              <span className="icon-button__glyph" aria-hidden="true">
                ‹
              </span>
            </button>
            <span className="rail__label">Details</span>
          </div>
        )}
      </div>

      {/* ── Bottom bar: status / tools ──────────────────────────────────── */}
      <footer
        className={`bottombar ${bottomBarOpen ? 'is-open' : 'is-collapsed'}`}
        aria-label="Status bar"
      >
        <div className="bottombar__rail">
          <div className="bottombar__rail-left">
            <button
              className="icon-button"
              type="button"
              aria-label={bottomBarOpen ? 'Collapse bottom bar' : 'Expand bottom bar'}
              aria-expanded={bottomBarOpen}
              onClick={() => setBottomBarOpen((current) => !current)}
            >
              <span className="icon-button__glyph" aria-hidden="true">
                {bottomBarOpen ? '▾' : '▴'}
              </span>
            </button>
            <span className="bottombar__rail-label">Status</span>
            <span className="bottombar__rail-meta">
              <strong>{statusSummary}</strong>
            </span>
          </div>
          <div className="bottombar__rail-right">
            {archive ? (
              <span className="meter">
                {formatCount(filteredMessages)} visible msgs
              </span>
            ) : null}
          </div>
        </div>

        {bottomBarOpen ? (
          <div className="bottombar__body">
            <div className="bottombar__column">
              <span className="bottombar__column-title">Activity</span>
              {busyMessage || progress || error ? (
                <div className="status-box" role={error ? 'alert' : 'status'}>
                  {busyMessage ? <strong>{busyMessage}</strong> : null}
                  {progress ? (
                    <p>
                      {progress.phase}
                      {progress.total > 0
                        ? ` ${formatCount(progress.current)} / ${formatCount(progress.total)}`
                        : ''}
                      {progress.totalBytes !== undefined &&
                      progress.currentBytes !== undefined
                        ? ` (${formatBytes(progress.currentBytes)} / ${formatBytes(progress.totalBytes)})`
                        : ''}
                      {progress.label ? ` - ${progress.label}` : ''}
                    </p>
                  ) : null}
                  {error ? <p>{error}</p> : null}
                </div>
              ) : (
                <p className="muted">
                  {archive
                    ? 'Idle. Import, filter, or export when ready.'
                    : 'Import a Discord package.zip to begin.'}
                </p>
              )}
            </div>

            <div className="bottombar__column">
              <span className="bottombar__column-title">Export notes</span>
              <p className="muted">
                Filtered export writes a slim package (Account, Messages, Servers
                metadata). Activity bulk data is dropped so Helium can import it
                reliably.
              </p>
            </div>

            <div className="bottombar__column">
              <span className="bottombar__column-title">Layout</span>
              <div className="action-strip__buttons">
                <button
                  className={`button button--chip button--small ${leftSidebarOpen ? 'is-active' : ''}`}
                  type="button"
                  onClick={() => setLeftSidebarOpen((current) => !current)}
                >
                  {leftSidebarOpen ? 'Hide chats' : 'Show chats'}
                </button>
                <button
                  className={`button button--chip button--small ${rightSidebarOpen ? 'is-active' : ''}`}
                  type="button"
                  onClick={() => setRightSidebarOpen((current) => !current)}
                >
                  {rightSidebarOpen ? 'Hide details' : 'Show details'}
                </button>
              </div>
              <p className="toolbar-note">
                Sidebars and this bar start collapsed so the transcript stays
                front and center.
              </p>
            </div>
          </div>
        ) : null}
      </footer>

      {busyMessage && busyMode ? (
        <BusyOverlay mode={busyMode} message={busyMessage} progress={progress} />
      ) : null}
    </div>
  )
}

function BusyOverlay({
  mode,
  message,
  progress,
}: {
  mode: 'import' | 'export'
  message: string
  progress: ArchiveProgress | null
}) {
  const ratio = getProgressRatio(progress)
  const hasDeterminateProgress = ratio !== null
  const percentLabel = hasDeterminateProgress ? Math.round(ratio * 100) : null
  const idleDetail =
    mode === 'export' ? 'Preparing filtered package…' : 'Preparing archive reader…'
  const glyph = mode === 'export' ? 'out' : 'zip'

  return (
    <div
      className={`busy-overlay busy-overlay--${mode}`}
      role="alertdialog"
      aria-busy="true"
      aria-live="polite"
      aria-modal="true"
      aria-labelledby="busy-overlay-title"
      aria-describedby="busy-overlay-detail"
    >
      <div className="busy-overlay__scrim" />

      <div className="busy-overlay__panel">
        <div className="busy-loader" aria-hidden="true">
          <div className="busy-loader__orbit busy-loader__orbit--outer" />
          <div className="busy-loader__orbit busy-loader__orbit--mid" />
          <div className="busy-loader__orbit busy-loader__orbit--inner" />
          <div className="busy-loader__sweep" />
          <div className="busy-loader__core">
            <span className="busy-loader__glyph">{glyph}</span>
            <span className="busy-loader__pulse" />
          </div>
          <span className="busy-loader__dot busy-loader__dot--a" />
          <span className="busy-loader__dot busy-loader__dot--b" />
          <span className="busy-loader__dot busy-loader__dot--c" />
        </div>

        <div className="busy-overlay__copy" id="busy-overlay-detail">
          <p id="busy-overlay-title" className="busy-overlay__title">
            <span className="busy-overlay__title-text">{message}</span>
            <span className="busy-overlay__ellipsis" aria-hidden="true">
              <span>.</span>
              <span>.</span>
              <span>.</span>
            </span>
          </p>

          <p className="busy-overlay__meta">
            {progress ? (
              <>
                <span className="busy-overlay__phase" title={progress.phase}>
                  {progress.phase}
                </span>
                {progress.total > 0 ? (
                  <span className="busy-overlay__counts">
                    {formatCount(progress.current)} / {formatCount(progress.total)}
                  </span>
                ) : null}
                {progress.totalBytes !== undefined &&
                progress.currentBytes !== undefined ? (
                  <span className="busy-overlay__counts">
                    {formatBytes(progress.currentBytes)} /{' '}
                    {formatBytes(progress.totalBytes)}
                  </span>
                ) : null}
              </>
            ) : (
              <span className="busy-overlay__phase">{idleDetail}</span>
            )}
          </p>

          <p
            className="busy-overlay__label"
            title={progress?.label || undefined}
          >
            {progress?.label || '\u00A0'}
          </p>
        </div>

        <div className="busy-overlay__footer">
          <div
            className={`busy-overlay__track ${hasDeterminateProgress ? '' : 'is-indeterminate'}`}
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percentLabel ?? undefined}
            aria-valuetext={
              percentLabel !== null
                ? `${percentLabel} percent`
                : progress?.phase ?? message
            }
          >
            <div
              className="busy-overlay__fill"
              style={
                hasDeterminateProgress
                  ? { width: `${Math.max(ratio * 100, 2)}%` }
                  : undefined
              }
            />
          </div>

          <p
            className={`busy-overlay__percent ${percentLabel === null ? 'busy-overlay__percent--muted' : ''}`}
          >
            {percentLabel !== null ? `${percentLabel}%` : 'working'}
          </p>
        </div>
      </div>
    </div>
  )
}

function getProgressRatio(progress: ArchiveProgress | null): number | null {
  if (!progress) {
    return null
  }

  if (progress.total > 0) {
    return Math.min(Math.max(progress.current / progress.total, 0), 1)
  }

  if (
    progress.totalBytes !== undefined &&
    progress.currentBytes !== undefined &&
    progress.totalBytes > 0
  ) {
    return Math.min(Math.max(progress.currentBytes / progress.totalBytes, 0), 1)
  }

  return null
}

function yieldToBrowser(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => resolve())
    })
  })
}

function toggleKindFilter(
  kinds: KindFilterValue[],
  value: KindFilterValue,
): KindFilterValue[] {
  return kinds.includes(value)
    ? kinds.filter((kind) => kind !== value)
    : [...kinds, value]
}

function countActiveFilters(filters: AdvancedFilters): number {
  let count = 0

  if (filters.query.trim()) count += 1
  if (filters.searchScope !== DEFAULT_FILTERS.searchScope) count += 1
  if (filters.matchMode !== DEFAULT_FILTERS.matchMode) count += 1
  if (filters.kinds.length > 0) count += 1
  if (filters.activity !== DEFAULT_FILTERS.activity) count += 1
  if (filters.lastActivityAfter) count += 1
  if (filters.lastActivityBefore) count += 1
  if (filters.minMessages.trim()) count += 1
  if (filters.maxMessages.trim()) count += 1
  if (filters.minParticipants.trim()) count += 1
  if (filters.maxParticipants.trim()) count += 1
  if (filters.minFiles.trim()) count += 1
  if (filters.maxFiles.trim()) count += 1
  if (filters.hasBlankRows !== DEFAULT_FILTERS.hasBlankRows) count += 1
  if (filters.hasAttachmentsInPreview !== DEFAULT_FILTERS.hasAttachmentsInPreview) {
    count += 1
  }
  if (filters.server) count += 1
  if (filters.selection !== DEFAULT_FILTERS.selection) count += 1
  if (filters.sortMode !== DEFAULT_FILTERS.sortMode) count += 1

  return count
}

function parseOptionalNumber(value: string): number | undefined {
  const trimmed = value.trim()

  if (!trimmed) {
    return undefined
  }

  const parsed = Number(trimmed)

  if (!Number.isFinite(parsed) || parsed < 0) {
    return undefined
  }

  return parsed
}

function parseDateInputStartMs(value: string): number | undefined {
  if (!value) {
    return undefined
  }

  const parsed = new Date(`${value}T00:00:00`).getTime()
  return Number.isFinite(parsed) ? parsed : undefined
}

function parseDateInputEndMs(value: string): number | undefined {
  if (!value) {
    return undefined
  }

  const parsed = new Date(`${value}T23:59:59.999`).getTime()
  return Number.isFinite(parsed) ? parsed : undefined
}

function matchesActivityFilter(
  conversation: ConversationSummary,
  activity: ActivityFilter,
  nowMs: number,
): boolean {
  const lastActivityMs = conversation.lastActivityMs

  switch (activity) {
    case 'any':
      return true
    case 'active-30d':
      return lastActivityMs !== undefined && lastActivityMs >= nowMs - THIRTY_DAYS_MS
    case 'active-90d':
      return lastActivityMs !== undefined && lastActivityMs >= nowMs - NINETY_DAYS_MS
    case 'active-1y':
      return lastActivityMs !== undefined && lastActivityMs >= nowMs - ONE_YEAR_MS
    case 'inactive-2y':
      return isConversationInactive(conversation, nowMs - TWO_YEARS_MS)
    case 'no-timestamp':
      return lastActivityMs === undefined
    default:
      return true
  }
}

function getSearchFields(
  conversation: ConversationSummary,
  scope: SearchScope,
): string[] {
  switch (scope) {
    case 'name':
      return [
        normalizeFilterText(conversation.displayName),
        normalizeFilterText(conversation.shortName),
      ]
    case 'participants':
      return conversation.participants.map((participant) =>
        normalizeFilterText(participant),
      )
    case 'server':
      return conversation.serverName
        ? [normalizeFilterText(conversation.serverName)]
        : []
    case 'id':
      return [
        normalizeFilterText(conversation.id),
        normalizeFilterText(conversation.folderPath),
      ]
    case 'messages': {
      // searchText includes metadata + capped transcript; strip known metadata
      // by using the full searchText as the best available message index.
      return [normalizeFilterText(conversation.searchText)]
    }
    case 'anywhere':
    default:
      return [normalizeFilterText(conversation.searchText)]
  }
}

function matchesSearchQuery(
  conversation: ConversationSummary,
  query: string,
  scope: SearchScope,
  matchMode: SearchMatchMode,
  queryTokens: string[],
): boolean {
  if (!query) {
    return true
  }

  const fields = getSearchFields(conversation, scope).filter(Boolean)

  if (fields.length === 0) {
    return false
  }

  if (matchMode === 'exact') {
    return fields.some((field) => field === query)
  }

  const haystack = fields.join(' ')

  if (matchMode === 'all-words') {
    return queryTokens.every((token) => haystack.includes(token))
  }

  return haystack.includes(query)
}

function normalizeFilterText(value: string | undefined): string {
  return (value ?? '').trim().toLowerCase()
}

function compareConversations(
  left: ConversationSummary,
  right: ConversationSummary,
  sortMode: SortMode,
): number {
  switch (sortMode) {
    case 'messages': {
      const delta = right.messageCount - left.messageCount
      return delta !== 0 ? delta : left.displayName.localeCompare(right.displayName)
    }
    case 'name':
      return left.displayName.localeCompare(right.displayName)
    case 'oldest': {
      const leftMs = left.lastActivityMs ?? Number.POSITIVE_INFINITY
      const rightMs = right.lastActivityMs ?? Number.POSITIVE_INFINITY
      return leftMs - rightMs || left.displayName.localeCompare(right.displayName)
    }
    case 'size': {
      const delta = right.totalBytes - left.totalBytes
      return delta !== 0 ? delta : left.displayName.localeCompare(right.displayName)
    }
    case 'blanks': {
      const delta = right.blankMessageCount - left.blankMessageCount
      return delta !== 0 ? delta : left.displayName.localeCompare(right.displayName)
    }
    case 'participants': {
      const delta = right.participants.length - left.participants.length
      return delta !== 0 ? delta : left.displayName.localeCompare(right.displayName)
    }
    case 'files': {
      const delta = right.fileCount - left.fileCount
      return delta !== 0 ? delta : left.displayName.localeCompare(right.displayName)
    }
    case 'recent':
    default:
      return (
        (right.lastActivityMs ?? 0) - (left.lastActivityMs ?? 0) ||
        left.displayName.localeCompare(right.displayName)
      )
  }
}

function FilterDropdown<TValue extends string>({
  disabled,
  label,
  onChange,
  options,
  value,
}: {
  disabled: boolean
  label: string
  onChange: (value: TValue) => void
  options: Array<{ value: TValue; label: string }>
  value: TValue
}) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const selectedOption =
    options.find((option) => option.value === value) ?? options[0]

  useEffect(() => {
    if (!open) {
      return
    }

    function handlePointerDown(event: PointerEvent) {
      if (rootRef.current?.contains(event.target as Node)) {
        return
      }

      setOpen(false)
    }

    function handleEscape(event: globalThis.KeyboardEvent) {
      if (event.key === 'Escape') {
        setOpen(false)
      }
    }

    document.addEventListener('pointerdown', handlePointerDown)
    document.addEventListener('keydown', handleEscape)

    return () => {
      document.removeEventListener('pointerdown', handlePointerDown)
      document.removeEventListener('keydown', handleEscape)
    }
  }, [open])

  function handleTriggerKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      setOpen(true)
    }
  }

  return (
    <div className="filter-dropdown" ref={rootRef}>
      <span className="filter-dropdown__label">{label}</span>
      <button
        aria-expanded={open}
        aria-haspopup="listbox"
        className="filter-dropdown__trigger"
        type="button"
        disabled={disabled}
        onClick={() => setOpen((current) => !current)}
        onKeyDown={handleTriggerKeyDown}
      >
        <span className="filter-dropdown__value">{selectedOption.label}</span>
        <span className="filter-dropdown__caret" aria-hidden="true">
          v
        </span>
      </button>
      {open ? (
        <div className="filter-dropdown__menu" role="listbox" aria-label={label}>
          {options.map((option) => (
            <button
              key={option.value}
              className={`filter-dropdown__item ${value === option.value ? 'is-active' : ''}`}
              role="option"
              aria-selected={value === option.value}
              type="button"
              onClick={() => {
                onChange(option.value)
                setOpen(false)
              }}
            >
              <span>{option.label}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  )
}

function labelForKind(kind: ConversationSummary['kind']) {
  switch (kind) {
    case 'direct':
      return 'Direct message'
    case 'group':
      return 'Group chat'
    case 'server':
      return 'Server channel'
    default:
      return 'Unclassified'
  }
}

function formatDisplayText(value: string) {
  let formatted = ''

  for (const character of value) {
    formatted += DISPLAY_GLYPH_FALLBACKS[character] ?? character
  }

  return formatted
}

function formatCount(value: number) {
  return new Intl.NumberFormat('en-US').format(value)
}

function formatBytes(value: number) {
  if (value === 0) {
    return '0 B'
  }

  const units = ['B', 'KB', 'MB', 'GB']
  const exponent = Math.min(
    Math.floor(Math.log(value) / Math.log(1024)),
    units.length - 1,
  )
  const amount = value / 1024 ** exponent

  return `${amount.toFixed(amount >= 10 || exponent === 0 ? 0 : 1)} ${units[exponent]}`
}

function formatDateTime(value: string) {
  return new Intl.DateTimeFormat('en-US', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value))
}

function downloadBlob(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')

  anchor.href = url
  anchor.download = fileName
  anchor.style.display = 'none'
  document.body.append(anchor)
  anchor.click()
  anchor.remove()

  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export default App
