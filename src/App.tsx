import {
  startTransition,
  type KeyboardEvent,
  type UIEvent,
  useDeferredValue,
  useEffect,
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
  type ConversationSummary,
  type DiscordArchive,
  type TranscriptEntry,
} from './lib/discordArchive'

type FilterMode = 'all' | 'direct' | 'group' | 'server'
type SortMode = 'recent' | 'messages' | 'name'
const EMPTY_CONVERSATIONS: ConversationSummary[] = []
const EMPTY_TRANSCRIPT: TranscriptEntry[] = []
const TWO_YEARS_MS = 1000 * 60 * 60 * 24 * 365 * 2
const TRANSCRIPT_INITIAL_RENDER_COUNT = 250
const TRANSCRIPT_RENDER_BATCH_COUNT = 250
const TRANSCRIPT_SCROLL_THRESHOLD_PX = 320
const FILTER_MODE_OPTIONS: Array<{ value: FilterMode; label: string }> = [
  { value: 'all', label: 'All chats' },
  { value: 'direct', label: 'Direct messages' },
  { value: 'group', label: 'Group chats' },
  { value: 'server', label: 'Server channels' },
]
const SORT_MODE_OPTIONS: Array<{ value: SortMode; label: string }> = [
  { value: 'recent', label: 'Recent activity' },
  { value: 'messages', label: 'Message count' },
  { value: 'name', label: 'Name' },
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
  const [query, setQuery] = useState('')
  const [filterMode, setFilterMode] = useState<FilterMode>('all')
  const [sortMode, setSortMode] = useState<SortMode>('recent')
  const [showInactiveOnly, setShowInactiveOnly] = useState(false)
  const [busyMessage, setBusyMessage] = useState<string | null>(null)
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

  const deferredQuery = useDeferredValue(query.trim().toLowerCase())
  const conversations = archive?.conversations ?? EMPTY_CONVERSATIONS
  const inactiveCutoffMs = Date.now() - TWO_YEARS_MS
  const inactiveConversationCount = conversations.reduce(
    (sum, conversation) =>
      sum + (isConversationInactive(conversation, inactiveCutoffMs) ? 1 : 0),
    0,
  )

  const filteredConversations = conversations
    .filter((conversation) => {
      if (filterMode !== 'all' && conversation.kind !== filterMode) {
        return false
      }

      if (showInactiveOnly && !isConversationInactive(conversation, inactiveCutoffMs)) {
        return false
      }

      if (!deferredQuery) {
        return true
      }

      return conversation.searchText.includes(deferredQuery)
    })
    .sort((left, right) => {
      if (sortMode === 'messages') {
        const delta = right.messageCount - left.messageCount
        return delta !== 0 ? delta : left.displayName.localeCompare(right.displayName)
      }

      if (sortMode === 'name') {
        return left.displayName.localeCompare(right.displayName)
      }

      return (
        (right.lastActivityMs ?? 0) - (left.lastActivityMs ?? 0) ||
        left.displayName.localeCompare(right.displayName)
      )
    })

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
    setProgress(null)
    setError(null)

    try {
      const parsedArchive = await importDiscordArchive(file, setProgress)

      startTransition(() => {
        setArchive(parsedArchive)
        setSelectedConversationIds(new Set())
        setTranscriptsByConversationId({})
        setQuery('')
        setFilterMode('all')
        setSortMode('recent')
        setShowInactiveOnly(false)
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

    setBusyMessage('Building filtered package.zip')
    setError(null)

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

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar__title">
          <h1>Discord archive workbench</h1>
          <p>
            Import your Discord data export, review every chat folder, then write
            back a narrower <code>package.zip</code> for downstream cleanup tools.
          </p>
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
            Export filtered package.zip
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
        <aside className="sidebar">
          <div className="sidebar__controls">
            <div className="sidebar__heading">
              <div>
                <p className="panel__label">Filters</p>
                <h2>Narrow the chat list</h2>
              </div>
              <span className="meter">
                {selectedCount} selected
              </span>
            </div>

            <div className="field">
              <label htmlFor="conversation-search">Search chats and messages</label>
              <input
                id="conversation-search"
                type="search"
                placeholder="Name, participant, server, id, message text"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                disabled={!archive}
              />
            </div>

            <div className="filter-grid">
              <FilterDropdown
                disabled={!archive}
                label="Type"
                options={FILTER_MODE_OPTIONS}
                value={filterMode}
                onChange={setFilterMode}
              />

              <FilterDropdown
                disabled={!archive}
                label="Sort"
                options={SORT_MODE_OPTIONS}
                value={sortMode}
                onChange={setSortMode}
              />
            </div>

            <div className="filter-strip">
              <button
                className={`button button--chip ${showInactiveOnly ? 'is-active' : ''}`}
                type="button"
                onClick={() => setShowInactiveOnly((current) => !current)}
                disabled={!archive}
              >
                {showInactiveOnly ? 'Inactive 2y+ on' : 'Inactive 2y+'}
              </button>
            </div>

            {archive ? (
              <p className="toolbar-note">
                {formatCount(inactiveConversationCount)} chats have no exported
                activity from your side in the last two years.
              </p>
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

          <div className="sidebar__list">
            <div className="sidebar__heading sidebar__heading--tight">
              <div>
                <p className="panel__label">Chats</p>
                <h2>{archive ? formatCount(filteredConversations.length) : '0'} shown</h2>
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
                            : 'No timestamp found'}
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
        </aside>

        <main className="main-panel">
          <section className="panel panel--compact">
            <div className="workspace-summary">
              <div className="workspace-summary__header">
                <div>
                  <h2>Current workspace</h2>
                  <p className="muted">
                    Export uses the chats that remain visible after your current
                    search and filters. The package is slimmed for tools like
                    Discrub (Account, Messages, Servers metadata only — Activity
                    bulk data is dropped so Helium can import it reliably).
                  </p>
                </div>
              </div>

              <div
                className={`workspace-summary__grid${activeConversation ? '' : ' is-export-only'}`}
              >
                <section className="summary-card">
                  <div className="summary-card__header">
                    <div>
                      <h3>Export scope</h3>
                      <p className="summary-card__subline">
                        The next export only includes the chats visible in the left
                        column.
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
              ) : null}

              {showWorkspaceDrawers ? (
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
                        <p className="muted">
                          No files are packaged with this chat.
                        </p>
                      )}
                    </section>
                  ) : null}
                </div>
              ) : null}
            </div>
          </section>

          {activeConversation ? (
            <>
              <section className="panel panel--fill">
                <div className="panel__heading">
                  <div>
                    <p className="panel__label">Transcript</p>
                    <h2>All transcript rows</h2>
                  </div>
                  <span className="meter">
                    {activeTranscript
                      ? `${formatCount(visibleTranscript.length)} / ${formatCount(activeTranscript.length)} shown`
                      : `${formatCount(activeConversation.messageCount)} rows`}
                  </span>
                </div>

                {loadingTranscriptConversationId === activeConversation.id && !activeTranscript ? (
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
              </section>

            </>
          ) : (
            <section className="panel panel--empty">
              <h2>No chat selected</h2>
              <p className="muted">
                Import a package, then pick a chat from the left column to inspect
                its files and preview text.
              </p>
            </section>
          )}
        </main>
      </div>
    </div>
  )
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
