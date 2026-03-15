import { startTransition, useDeferredValue, useEffect, useRef, useState } from 'react'
import './App.css'
import {
  buildExportFilename,
  exportDiscordArchive,
  importDiscordArchive,
  type ArchiveProgress,
  type ConversationSummary,
  type DiscordArchive,
  type ExportMode,
} from './lib/discordArchive'

type FilterMode = 'all' | 'direct' | 'group' | 'server'
type SortMode = 'recent' | 'messages' | 'name'
const EMPTY_CONVERSATIONS: ConversationSummary[] = []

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
  const [dragging, setDragging] = useState(false)
  const [busyMessage, setBusyMessage] = useState<string | null>(null)
  const [progress, setProgress] = useState<ArchiveProgress | null>(null)
  const [error, setError] = useState<string | null>(null)

  const deferredQuery = useDeferredValue(query.trim().toLowerCase())
  const conversations = archive?.conversations ?? EMPTY_CONVERSATIONS

  const filteredConversations = conversations
    .filter((conversation) => {
      if (filterMode !== 'all' && conversation.kind !== filterMode) {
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
  const selectedMessages = sumMessages(conversations, selectedConversationIds)
  const totalMessages = conversations.reduce(
    (sum, conversation) => sum + conversation.messageCount,
    0,
  )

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
        setQuery('')
        setFilterMode('all')
        setSortMode('recent')
        setActiveConversationId(parsedArchive.conversations[0]?.id ?? null)
      })
    } catch (caught) {
      const message =
        caught instanceof Error ? caught.message : 'The archive could not be read.'
      setError(message)
    } finally {
      setBusyMessage(null)
      setProgress(null)
    }
  }

  async function handleExport(mode: ExportMode) {
    if (!archive) {
      return
    }

    const requiresSelection =
      mode === 'selected-only'
        ? selectedConversationIds.size === 0
        : selectedConversationIds.size >= archive.conversations.length

    if (requiresSelection) {
      return
    }

    setBusyMessage('Building filtered package.zip')
    setError(null)

    try {
      const blob = await exportDiscordArchive(
        archive,
        selectedConversationIds,
        mode,
        setProgress,
      )

      downloadBlob(blob, buildExportFilename(archive.sourceFile.name, mode))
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
          <a
            className="button button--ghost"
            href="https://support.discord.com/hc/en-us/articles/360004957991-Your-Discord-Data-Package"
            target="_blank"
            rel="noreferrer"
          >
            Discord package reference
          </a>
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
          <section
            className={`panel dropzone ${dragging ? 'is-dragging' : ''}`}
            onDragEnter={(event) => {
              event.preventDefault()
              setDragging(true)
            }}
            onDragOver={(event) => {
              event.preventDefault()
              setDragging(true)
            }}
            onDragLeave={(event) => {
              event.preventDefault()

              if (event.currentTarget.contains(event.relatedTarget as Node | null)) {
                return
              }

              setDragging(false)
            }}
            onDrop={(event) => {
              event.preventDefault()
              setDragging(false)
              const file = event.dataTransfer.files[0]

              if (file) {
                void handleFileImport(file)
              }
            }}
          >
            <p className="panel__label">Import</p>
            <h2>Load a Discord export</h2>
            <p className="muted">
              Drag in the zip or use the import button. Processing happens locally
              in your browser.
            </p>
            {archive ? (
              <dl className="compact-grid">
                <div>
                  <dt>File</dt>
                  <dd>{archive.sourceFile.name}</dd>
                </div>
                <div>
                  <dt>Imported</dt>
                  <dd>{formatDateTime(archive.importedAt)}</dd>
                </div>
                <div>
                  <dt>Chats</dt>
                  <dd>{formatCount(archive.conversations.length)}</dd>
                </div>
                <div>
                  <dt>Files</dt>
                  <dd>{formatCount(archive.totalFiles)}</dd>
                </div>
              </dl>
            ) : null}
          </section>

          <section className="panel">
            <div className="panel__heading">
              <div>
                <p className="panel__label">Selection</p>
                <h2>Build your working set</h2>
              </div>
              <span className="meter">
                {selectedCount} selected
              </span>
            </div>

            <div className="field">
              <label htmlFor="conversation-search">Search chats</label>
              <input
                id="conversation-search"
                type="search"
                placeholder="Name, participant, server, id"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                disabled={!archive}
              />
            </div>

            <div className="toolbar-row">
              <div className="field">
                <label htmlFor="kind-filter">Type</label>
                <select
                  id="kind-filter"
                  value={filterMode}
                  onChange={(event) =>
                    setFilterMode(event.target.value as FilterMode)
                  }
                  disabled={!archive}
                >
                  <option value="all">All chats</option>
                  <option value="direct">Direct messages</option>
                  <option value="group">Group chats</option>
                  <option value="server">Server channels</option>
                </select>
              </div>

              <div className="field">
                <label htmlFor="sort-mode">Sort</label>
                <select
                  id="sort-mode"
                  value={sortMode}
                  onChange={(event) => setSortMode(event.target.value as SortMode)}
                  disabled={!archive}
                >
                  <option value="recent">Recent activity</option>
                  <option value="messages">Message count</option>
                  <option value="name">Name</option>
                </select>
              </div>
            </div>

            <div className="button-row">
              <button
                className="button button--ghost"
                type="button"
                onClick={() => setVisibleSelection(true)}
                disabled={!filteredConversations.length}
              >
                Select visible
              </button>
              <button
                className="button button--ghost"
                type="button"
                onClick={() => setVisibleSelection(false)}
                disabled={!selectedCount}
              >
                Clear visible
              </button>
              <button
                className="button button--ghost"
                type="button"
                onClick={() => setSelectedConversationIds(new Set())}
                disabled={!selectedCount}
              >
                Clear all
              </button>
            </div>
          </section>

          <section className="panel panel--fill">
            <div className="panel__heading">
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
                          aria-label={`Select ${conversation.displayName}`}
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
                          <strong>{conversation.displayName}</strong>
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
          </section>
        </aside>

        <main className="main-panel">
          <section className="panel">
            <div className="panel__heading">
              <div>
                <p className="panel__label">Export</p>
                <h2>Write back a filtered package</h2>
              </div>
            </div>
            <p className="muted">
              Checked chats become your working selection. Keep only those with the
              first button, or strip those out with the second.
            </p>

            <div className="stats-row">
              <div className="stat">
                <span>Chats in archive</span>
                <strong>{formatCount(conversations.length)}</strong>
              </div>
              <div className="stat">
                <span>Total messages</span>
                <strong>{formatCount(totalMessages)}</strong>
              </div>
              <div className="stat">
                <span>Selected chats</span>
                <strong>{formatCount(selectedCount)}</strong>
              </div>
              <div className="stat">
                <span>Selected messages</span>
                <strong>{formatCount(selectedMessages)}</strong>
              </div>
            </div>

            <div className="button-row">
              <button
                className="button button--primary"
                type="button"
                onClick={() => void handleExport('selected-only')}
                disabled={!archive || !selectedCount || Boolean(busyMessage)}
              >
                Export selected chats only
              </button>
              <button
                className="button button--ghost"
                type="button"
                onClick={() => void handleExport('exclude-selected')}
                disabled={
                  !archive ||
                  !selectedCount ||
                  selectedCount >= conversations.length ||
                  Boolean(busyMessage)
                }
              >
                Export everything except selected
              </button>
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
                    {progress.label ? ` - ${progress.label}` : ''}
                  </p>
                ) : null}
                {error ? <p>{error}</p> : null}
              </div>
            ) : null}
          </section>

          {activeConversation ? (
            <>
              <section className="panel">
                <div className="panel__heading">
                  <div>
                    <p className="panel__label">Active chat</p>
                    <h2>{activeConversation.displayName}</h2>
                  </div>
                  <span className="meter">
                    {selectedConversationIds.has(activeConversation.id)
                      ? 'Selected'
                      : 'Not selected'}
                  </span>
                </div>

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

                {activeConversation.serverName || activeConversation.participants.length ? (
                  <div className="stack">
                    {activeConversation.serverName ? (
                      <div>
                        <h3>Server</h3>
                        <p>{activeConversation.serverName}</p>
                      </div>
                    ) : null}

                    {activeConversation.participants.length ? (
                      <div>
                        <h3>Participants</h3>
                        <p>{activeConversation.participants.join(', ')}</p>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </section>

              <section className="panel">
                <div className="panel__heading">
                  <div>
                    <p className="panel__label">Preview</p>
                    <h2>Recent transcript excerpts</h2>
                  </div>
                </div>

                {activeConversation.latestSnippets.length ? (
                  <div className="excerpt-list">
                    {activeConversation.latestSnippets.map((snippet) => (
                      <article className="excerpt" key={`${snippet.id}-${snippet.timestamp ?? 'no-time'}`}>
                        <header>
                          <strong>{snippet.author}</strong>
                          <span>
                            {snippet.timestamp
                              ? formatDateTime(snippet.timestamp)
                              : 'No timestamp'}
                          </span>
                        </header>
                        <p>{snippet.content}</p>
                      </article>
                    ))}
                  </div>
                ) : (
                  <p className="muted">
                    The importer found this chat folder, but not a transcript shape it
                    could preview.
                  </p>
                )}
              </section>

              <section className="panel">
                <div className="panel__heading">
                  <div>
                    <p className="panel__label">Files</p>
                    <h2>Package contents for this chat</h2>
                  </div>
                </div>
                <div className="file-list">
                  {activeConversation.files.map((path) => (
                    <code key={path}>{path}</code>
                  ))}
                </div>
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

function sumMessages(
  conversations: ConversationSummary[],
  selectedConversationIds: Set<string>,
) {
  return conversations.reduce((sum, conversation) => {
    if (!selectedConversationIds.has(conversation.id)) {
      return sum
    }

    return sum + conversation.messageCount
  }, 0)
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
