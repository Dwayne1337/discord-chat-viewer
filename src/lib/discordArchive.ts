import {
  configure,
  BlobReader,
  BlobWriter,
  TextReader,
  TextWriter,
  Uint8ArrayReader,
  Uint8ArrayWriter,
  ZipReader,
  ZipWriter,
  type Entry,
  type FileEntry,
  type ZipWriterAddDataOptions,
} from '@zip.js/zip.js'

// Pass-through export runs a reader and writer codec together. A single-slot
// pool deadlocks their stream bridge; two slots also bound high-core hosts.
configure({ maxWorkers: 2 })

export type ConversationKind = 'direct' | 'group' | 'server' | 'unknown'
export type ExportMode = 'selected-only' | 'exclude-selected'

export interface ArchiveExportOptions {
  mode: ExportMode
  stripBlankRows?: boolean
  /**
   * Drop bulk folders tools like Discrub never need for message purge
   * (Activity analytics, ads, emoji binaries, etc.). Keeps Account,
   * Messages, Servers metadata, and README so the package stays valid.
   * Defaults to true — the full Activity tree is often multi-GB and
   * breaks browser/plugin imports of otherwise small message subsets.
   */
  slim?: boolean
}

export interface ArchiveProgress {
  phase: string
  current: number
  total: number
  label?: string
  currentBytes?: number
  totalBytes?: number
}

export interface MessageSnippet {
  id: string
  author: string
  content: string
  attachmentCount: number
  timestamp?: string
  timestampMs?: number
}

export interface TranscriptEntry {
  id: string
  author: string
  content: string
  attachmentCount: number
  timestamp?: string
  timestampMs?: number
  isBlank: boolean
}

export interface TranscriptLoadOptions {
  onProgress?: (loaded: number) => void
}

export interface ConversationSummary {
  id: string
  folderPath: string
  displayName: string
  shortName: string
  kind: ConversationKind
  serverName?: string
  participants: string[]
  messageCount: number
  messageContents?: string[]
  blankMessageCount: number
  fileCount: number
  totalBytes: number
  files: string[]
  latestSnippets: MessageSnippet[]
  firstActivityAt?: string
  lastActivityAt?: string
  lastActivityMs?: number
  searchText: string
}

export interface DiscordArchive {
  sourceFile: File
  importedAt: string
  conversations: ConversationSummary[]
  totalBlankMessageCount: number
  totalEntries: number
  totalFiles: number
  totalBytes: number
  indexMap: Record<string, string>
  indexEntryPath?: string
}

type JsonRecord = Record<string, unknown>

interface ServerChannelInfo {
  name?: string
  guildId?: string
  guildName?: string
}

interface ImportLookups {
  selfUserId?: string
  relationshipNames: Record<string, string>
  serverNames: Record<string, string>
  serverChannels: Map<string, ServerChannelInfo>
}

const TRANSCRIPT_ARRAY_KEYS = [
  'messages',
  'Messages',
  'messageData',
  'message_data',
  'chat_messages',
  'entries',
  'data',
]

const MESSAGE_CONTENT_KEYS = [
  'content',
  'contents',
  'Content',
  'Contents',
  'message',
  'Message',
  'body',
  'Body',
]

const MESSAGE_AUTHOR_KEYS = [
  'author',
  'Author',
  'sender',
  'Sender',
  'user',
  'User',
  'username',
  'Username',
]

const MESSAGE_TIMESTAMP_KEYS = [
  'timestamp',
  'Timestamp',
  'created_at',
  'createdAt',
  'CreatedAt',
  'date',
  'Date',
]

const MESSAGE_ATTACHMENT_KEYS = ['attachments', 'Attachments', 'files', 'Files']

const PARTICIPANT_KEYS = [
  'recipients',
  'Recipients',
  'participants',
  'Participants',
  'members',
  'Members',
  'users',
  'Users',
]

const DISPLAY_NAME_KEYS = [
  'global_name',
  'globalName',
  'display_name',
  'displayName',
  'username',
  'Username',
  'name',
  'Name',
  'tag',
  'Tag',
]

const NAME_KEYS = [
  'name',
  'Name',
  'channel_name',
  'channelName',
  'title',
  'Title',
]

const SERVER_KEYS = [
  'guild_name',
  'guildName',
  'server_name',
  'serverName',
]

const ID_KEYS = ['id', 'ID']
const PREVIEW_LIMIT = 4
const TRANSCRIPT_SEARCH_TEXT_LIMIT = 30_000

/** Top-level dirs that are safe to omit from cleanup-oriented exports. */
const SLIM_EXPORT_SKIP_TOP_DIRS = new Set([
  'activity',
  'activities',
  'activities_e',
  'activities_w',
  'ads',
  'programs',
  'support_tickets',
])

/**
 * Files at or under this uncompressed size are inflated in parallel and
 * re-added. Sequential passThrough of thousands of tiny JSON files from a
 * multi-hundred-MB source zip is dominated by stream setup overhead in the
 * browser; buffering small files is both faster and still snowflake-safe.
 */
const BUFFERED_COPY_MAX_BYTES = 4 * 1024 * 1024
/** Parallel getData workers when buffering small zip entries. */
const EXPORT_READ_CONCURRENCY = 12
/** Fast deflate when re-encoding buffered entries. */
const EXPORT_RECOMPRESS_LEVEL = 1

export async function importDiscordArchive(
  file: File,
  onProgress?: (progress: ArchiveProgress) => void,
): Promise<DiscordArchive> {
  const reader = new ZipReader(new BlobReader(file), { useWebWorkers: false })

  try {
    onProgress?.({ phase: 'Reading archive directory', current: 0, total: 1 })

    const entries = await reader.getEntries()
    const fileEntries = entries.filter(isFileEntry)
    const relevantEntries = fileEntries.filter(
      (entry) => !isIgnoredEntry(entry.filename),
    )
    const totalBytes = relevantEntries.reduce(
      (sum, entry) => sum + entry.uncompressedSize,
      0,
    )
    const lookups = await buildImportLookups(relevantEntries)
    const messagesIndexEntry = relevantEntries.find((entry) =>
      isMessagesIndexPath(entry.filename),
    )
    const indexMap = messagesIndexEntry
      ? await readConversationIndex(messagesIndexEntry)
      : {}

    const conversationsById = new Map<string, FileEntry[]>()

    for (const entry of relevantEntries) {
      const conversationId = getConversationId(entry.filename)

      if (!conversationId) {
        continue
      }

      const existing = conversationsById.get(conversationId) ?? []
      existing.push(entry)
      conversationsById.set(conversationId, existing)
    }

    if (conversationsById.size === 0) {
      throw new Error(
        'No chat folders were found inside the messages directory of this zip.',
      )
    }

    const ids = Array.from(conversationsById.keys()).sort((left, right) =>
      left.localeCompare(right),
    )

    onProgress?.({
      phase: 'Parsing conversations',
      current: 0,
      total: ids.length,
    })

    let completed = 0

    const conversations = await mapLimit(ids, 4, async (id) => {
      const summary = await summarizeConversation(
        id,
        conversationsById.get(id) ?? [],
        resolveIndexName(indexMap, id),
        lookups,
      )

      completed += 1
      onProgress?.({
        phase: 'Parsing conversations',
        current: completed,
        total: ids.length,
        label: summary.displayName,
      })

      return summary
    })

    conversations.sort((left, right) => {
      const activityDelta =
        (right.lastActivityMs ?? 0) - (left.lastActivityMs ?? 0)

      if (activityDelta !== 0) {
        return activityDelta
      }

      return left.displayName.localeCompare(right.displayName)
    })

    const totalBlankMessageCount = conversations.reduce(
      (sum, conversation) => sum + conversation.blankMessageCount,
      0,
    )

    return {
      sourceFile: file,
      importedAt: new Date().toISOString(),
      conversations,
      totalBlankMessageCount,
      totalEntries: entries.length,
      totalFiles: relevantEntries.length,
      totalBytes,
      indexMap,
      indexEntryPath: messagesIndexEntry
        ? normalizePath(messagesIndexEntry.filename)
        : undefined,
    }
  } finally {
    await reader.close()
  }
}

type PreparedExportEntry =
  | {
      kind: 'text'
      path: string
      text: string
      entry: FileEntry
      byteWeight: number
    }
  | {
      kind: 'bytes'
      path: string
      bytes: Uint8Array
      entry: FileEntry
      byteWeight: number
    }
  | {
      kind: 'stream'
      path: string
      entry: FileEntry
      byteWeight: number
    }

export async function exportDiscordArchive(
  archive: DiscordArchive,
  selectedConversationIds: Set<string>,
  options: ArchiveExportOptions,
  onProgress?: (progress: ArchiveProgress) => void,
): Promise<Blob> {
  const keptConversationIds = getKeptConversationIds(
    archive.conversations,
    selectedConversationIds,
    options.mode,
  )
  const slim = options.slim !== false
  const reader = new ZipReader(new BlobReader(archive.sourceFile), { useWebWorkers: false })
  const writer = new ZipWriter(new BlobWriter('application/zip'), {
    // ZIP64 so large Discord packages and many channel folders stay valid.
    zip64: true,
    level: EXPORT_RECOMPRESS_LEVEL,
    useWebWorkers: false,
  })

  try {
    onProgress?.({ phase: 'Scanning archive', current: 0, total: 1 })

    const entries = await reader.getEntries()
    const fileEntries = entries
      .filter(isFileEntry)
      .filter((entry) => !isIgnoredEntry(entry.filename))
    const rootParts = (archive.indexEntryPath ?? archive.conversations[0]?.folderPath ?? '').split('/')
    const messagesRoot = rootParts.findIndex(part => part.toLowerCase() === 'messages')
    const packageRoot = messagesRoot > 0 ? rootParts.slice(0,messagesRoot).join('/') + '/' : ''
    const keptEntries = fileEntries.filter((entry) => {
      const normalizedPath = normalizePath(entry.filename)

      if (slim && shouldOmitFromSlimExport(packageRoot && normalizedPath.startsWith(packageRoot) ? normalizedPath.slice(packageRoot.length) : normalizedPath)) {
        return false
      }

      const conversationId = getConversationId(normalizedPath)

      if (!conversationId) {
        return true
      }

      return keptConversationIds.has(conversationId)
    })

    const exportedIndex = buildIndexPayload(archive, keptConversationIds)
    const exportedIndexText = JSON.stringify(exportedIndex)
    const totalBytes = keptEntries.reduce(
      (sum, entry) => sum + Math.max(entry.compressedSize, entry.uncompressedSize, 1),
      0,
    )

    onProgress?.({
      phase: 'Reading selected files',
      current: 0,
      total: keptEntries.length,
      currentBytes: 0,
      totalBytes,
    })

    // Phase 1: prepare entry payloads. Small files are inflated in parallel
    // (BlobReader supports random access). Large files stay as stream copies
    // so multi-GB Activity exports do not blow memory when slim is off.
    let preparedCount = 0
    let preparedBytes = 0
    let lastProgressAt = 0

    const reportPrepareProgress = (label: string) => {
      const now = Date.now()
      if (now - lastProgressAt < 100 && preparedCount < keptEntries.length) {
        return
      }
      lastProgressAt = now
      onProgress?.({
        phase: 'Reading selected files',
        current: preparedCount,
        total: keptEntries.length,
        label,
        currentBytes: preparedBytes,
        totalBytes,
      })
    }

    const prepared = await mapLimit(
      keptEntries,
      EXPORT_READ_CONCURRENCY,
      async (entry): Promise<PreparedExportEntry> => {
        const path = normalizePath(entry.filename)
        const byteWeight = Math.max(
          entry.compressedSize,
          entry.uncompressedSize,
          1,
        )

        let result: PreparedExportEntry

        if (archive.indexEntryPath && path === archive.indexEntryPath) {
          result = {
            kind: 'text',
            path,
            text: exportedIndexText,
            entry,
            byteWeight,
          }
        } else if (isConversationJsonPath(path)) {
          // Always rewrite conversation JSON so 64-bit snowflake IDs are
          // quoted strings. Discord ships `"ID": 5572…784` unquoted; any
          // tool that does JSON.parse (Undiscord package importers, many
          // userscripts) rounds those to …800 and every DELETE 404s.
          const text = await entry.getData(new TextWriter(), {
            useWebWorkers: false,
          })
          const rewritten = options.stripBlankRows
            ? rewriteConversationTranscriptText(text, path)
            : undefined
          result = {
            kind: 'text',
            path,
            text: rewritten ?? quoteNumericSnowflakeIds(text),
            entry,
            byteWeight,
          }
        } else if (shouldBufferEntry(entry)) {
          const bytes = await entry.getData(new Uint8ArrayWriter(), {
            useWebWorkers: false,
          })
          result = { kind: 'bytes', path, bytes, entry, byteWeight }
        } else {
          result = { kind: 'stream', path, entry, byteWeight }
        }

        preparedCount += 1
        preparedBytes += byteWeight
        reportPrepareProgress(path)
        return result
      },
    )

    // Keep original zip order (mapLimit preserves index order).
    onProgress?.({
      phase: 'Writing filtered archive',
      current: 0,
      total: prepared.length,
      currentBytes: 0,
      totalBytes,
    })

    let completed = 0
    let completedBytes = 0
    lastProgressAt = 0

    for (const item of prepared) {
      if (item.kind === 'text') {
        await writer.add(
          item.path,
          new TextReader(item.text),
          {
            ...getWriteOptions(item.entry),
            level: EXPORT_RECOMPRESS_LEVEL,
          },
        )
      } else if (item.kind === 'bytes') {
        await writer.add(
          item.path,
          new Uint8ArrayReader(item.bytes),
          {
            ...getWriteOptions(item.entry),
            level: EXPORT_RECOMPRESS_LEVEL,
          },
        )
      } else {
        await copyOriginalEntry(writer, item.entry, item.path)
      }

      completed += 1
      completedBytes += item.byteWeight

      const now = Date.now()
      if (
        now - lastProgressAt >= 100 ||
        completed === prepared.length ||
        completed % 25 === 0
      ) {
        lastProgressAt = now
        onProgress?.({
          phase: 'Writing filtered archive',
          current: completed,
          total: prepared.length,
          label: item.path,
          currentBytes: completedBytes,
          totalBytes,
        })
        // Let React paint progress without stalling the whole export.
        if (completed % 50 === 0) {
          await yieldToBrowser()
        }
      }
    }

    onProgress?.({
      phase: 'Finalizing archive',
      current: prepared.length,
      total: prepared.length,
      currentBytes: totalBytes,
      totalBytes,
    })

    return writer.close()
  } finally {
    await reader.close()
  }
}

function shouldBufferEntry(entry: FileEntry): boolean {
  if (entry.encrypted) {
    return true
  }

  // Prefer uncompressed size; fall back to compressed when unknown.
  const size =
    entry.uncompressedSize > 0 ? entry.uncompressedSize : entry.compressedSize

  return size > 0 && size <= BUFFERED_COPY_MAX_BYTES
}

function isConversationJsonPath(path: string): boolean {
  if (!path.toLowerCase().endsWith('.json')) {
    return false
  }

  if (!getConversationId(path) || isMessagesIndexPath(path)) {
    return false
  }

  return true
}

export async function loadConversationTranscript(
  sourceFile: File,
  conversationId: string,
  options?: TranscriptLoadOptions,
): Promise<TranscriptEntry[]> {
  const reader = new ZipReader(new BlobReader(sourceFile), { useWebWorkers: false })
  let lastReportedCount = 0

  try {
    const entries = (await reader.getEntries())
      .filter(isFileEntry)
      .filter((entry) => !isIgnoredEntry(entry.filename))
      .filter((entry) => getConversationId(entry.filename) === conversationId)
      .sort((left, right) =>
        normalizePath(left.filename).localeCompare(normalizePath(right.filename)),
      )

    const collected: Array<TranscriptEntry & { order: number }> = []
    let order = 0

    for (const entry of entries) {
      if (
        !entry.filename.toLowerCase().endsWith('.json') ||
        isMessagesIndexPath(entry.filename)
      ) {
        continue
      }

      const json = await readJsonEntry(entry)

      if (json === undefined) {
        continue
      }

      const transcriptMessages = extractTranscriptMessages(json)

      if (!transcriptMessages) {
        continue
      }

      for (let index = 0; index < transcriptMessages.length; index += 1) {
        const record = asRecord(transcriptMessages[index])

        if (!record) {
          continue
        }

        const transcriptEntry = createTranscriptEntry(record, index)

        if (!transcriptEntry) {
          continue
        }

        order += 1
        collected.push({ ...transcriptEntry, order })

        if (collected.length - lastReportedCount >= 500) {
          lastReportedCount = collected.length
          options?.onProgress?.(collected.length)
          await yieldToBrowser()
        }
      }
    }

    if (collected.length !== lastReportedCount) {
      options?.onProgress?.(collected.length)
    }

    return collected
      .sort((left, right) => {
        if (
          left.timestampMs !== undefined &&
          right.timestampMs !== undefined &&
          left.timestampMs !== right.timestampMs
        ) {
          return left.timestampMs - right.timestampMs
        }

        if (left.timestampMs !== undefined && right.timestampMs === undefined) {
          return -1
        }

        if (left.timestampMs === undefined && right.timestampMs !== undefined) {
          return 1
        }

        return left.order - right.order
      })
      .map((entry) => {
        const { order: _order, ...transcriptEntry } = entry
        return transcriptEntry
      })
  } finally {
    await reader.close()
  }
}

export function buildExportFilename(
  sourceFileName: string,
  options: ArchiveExportOptions,
): string {
  const stripped = sourceFileName.replace(/\.zip$/i, '')
  const suffix =
    options.mode === 'selected-only'
      ? 'selected-chats'
      : 'without-selected-chats'
  const refinement = options.stripBlankRows ? '-refined' : ''
  const slimSuffix = options.slim === false ? '' : '-slim'

  return `${stripped}-${suffix}${refinement}${slimSuffix}.zip`
}

export function buildFilteredExportFilename(sourceFileName: string): string {
  const stripped = sourceFileName.replace(/\.zip$/i, '')
  return `${stripped}-filtered-chats.zip`
}

/**
 * Discord folder names are often `c{channelId}` while `Messages/index.json`
 * keys are bare snowflakes without the `c` prefix. Compare on the numeric id.
 */
export function conversationIdsEqual(
  left: string | undefined,
  right: string | undefined,
): boolean {
  if (!left || !right) {
    return false
  }

  return stripConversationPrefix(left) === stripConversationPrefix(right)
}

export function isConversationInactive(
  conversation: Pick<ConversationSummary, 'lastActivityMs'>,
  cutoffMs: number,
): boolean {
  const lastActivityMs = conversation.lastActivityMs
  return lastActivityMs !== undefined && lastActivityMs < cutoffMs
}

function buildIndexPayload(
  archive: DiscordArchive,
  keptConversationIds: Set<string>,
): Record<string, string> {
  const keptSnowflakes = new Set(
    Array.from(keptConversationIds, (id) => stripConversationPrefix(id)),
  )

  const baseIndex =
    Object.keys(archive.indexMap).length > 0
      ? archive.indexMap
      : Object.fromEntries(
          archive.conversations.map((conversation) => [
            // Index keys must be bare channel snowflakes, matching Discord.
            stripConversationPrefix(conversation.id),
            conversation.shortName,
          ]),
        )

  return Object.fromEntries(
    Object.entries(baseIndex).filter(([id]) =>
      keptSnowflakes.has(stripConversationPrefix(id)),
    ),
  )
}

function resolveIndexName(
  indexMap: Record<string, string>,
  conversationId: string,
): string | undefined {
  return (
    indexMap[conversationId] ??
    indexMap[stripConversationPrefix(conversationId)]
  )
}

function getKeptConversationIds(
  conversations: ConversationSummary[],
  selectedConversationIds: Set<string>,
  mode: ExportMode,
): Set<string> {
  const selectedSnowflakes = new Set(
    Array.from(selectedConversationIds, (id) => stripConversationPrefix(id)),
  )

  return new Set(
    conversations
      .filter((conversation) => {
        const selected = selectedSnowflakes.has(
          stripConversationPrefix(conversation.id),
        )

        return mode === 'selected-only' ? selected : !selected
      })
      .map((conversation) => conversation.id),
  )
}

function shouldOmitFromSlimExport(path: string): boolean {
  const parts = normalizePath(path).split('/').filter(Boolean)
  const top = cleanPathPart(parts[0]).toLowerCase()

  if (SLIM_EXPORT_SKIP_TOP_DIRS.has(top)) {
    return true
  }

  // Server emoji / media binaries are unused by package-based purge tools.
  if (top === 'servers' && parts.length >= 3) {
    const leaf = cleanPathPart(parts.at(-1)).toLowerCase()
    const parent = cleanPathPart(parts.at(-2)).toLowerCase()

    if (parent === 'emoji' || parent === 'stickers' || parent === 'sounds') {
      return true
    }

    if (/\.(png|jpe?g|gif|webp|mp3|ogg|wav|mp4|webm|mov)$/i.test(leaf)) {
      return true
    }
  }

  return false
}

async function readConversationIndex(
  entry: FileEntry,
): Promise<Record<string, string>> {
  const parsed = await readJsonEntry(entry)
  const record = asRecord(parsed)

  if (!record) {
    return {}
  }

  return Object.fromEntries(
    Object.entries(record).flatMap(([key, value]) =>
      typeof value === 'string' ? [[key, value]] : [],
    ),
  )
}

async function summarizeConversation(
  id: string,
  entries: FileEntry[],
  fallbackName?: string,
  lookups?: ImportLookups,
): Promise<ConversationSummary> {
  const files = entries
    .map((entry) => normalizePath(entry.filename))
    .sort((left, right) => left.localeCompare(right))
  const folderPath = files[0] ? getConversationFolderPath(files[0]) : `messages/${id}/`
  const totalBytes = entries.reduce((sum, entry) => sum + entry.uncompressedSize, 0)
  const metadataRecords: JsonRecord[] = []
  let channelRecord: JsonRecord | undefined
  let messageCount = 0
  let blankMessageCount = 0
  let firstActivityMs: number | undefined
  let lastActivityMs: number | undefined
  let latestSnippets: MessageSnippet[] = []
  let transcriptSearchText = ''
  const messageContents: string[] = []

  for (const entry of entries) {
    if (!entry.filename.toLowerCase().endsWith('.json')) {
      continue
    }

    const json = await readJsonEntry(entry)

    if (!json) {
      continue
    }

    const record = asRecord(json)

    if (record && isNamedPath(entry.filename, 'channel.json')) {
      channelRecord = record
      metadataRecords.push(record)
    } else if (record && looksLikeMetadata(record)) {
      metadataRecords.push(record)
    }

    const transcriptMessages = extractTranscriptMessages(json)

    if (!transcriptMessages) {
      continue
    }

    const transcriptSummary = summarizeTranscriptMessages(transcriptMessages)
    for (const content of transcriptSummary.messageContents) messageContents.push(content)
    messageCount += transcriptSummary.count
    blankMessageCount += transcriptSummary.blankMessageCount
    transcriptSearchText = appendSearchText(
      transcriptSearchText,
      transcriptSummary.searchText,
      TRANSCRIPT_SEARCH_TEXT_LIMIT,
    )

    if (
      transcriptSummary.firstActivityMs !== undefined &&
      (firstActivityMs === undefined ||
        transcriptSummary.firstActivityMs < firstActivityMs)
    ) {
      firstActivityMs = transcriptSummary.firstActivityMs
    }

    if (
      transcriptSummary.lastActivityMs !== undefined &&
      (lastActivityMs === undefined ||
        transcriptSummary.lastActivityMs > lastActivityMs)
    ) {
      lastActivityMs = transcriptSummary.lastActivityMs
    }

    latestSnippets = mergeLatestSnippets(
      latestSnippets,
      transcriptSummary.latestSnippets,
    )
  }

  const metadata = extractConversationMetadata(
    channelRecord ? [channelRecord, ...metadataRecords] : metadataRecords,
    fallbackName,
    id,
    lookups,
  )

  return {
    id,
    folderPath,
    displayName: metadata.displayName,
    shortName: metadata.shortName,
    kind: metadata.kind,
    serverName: metadata.serverName,
    participants: metadata.participants,
    messageCount,
    messageContents,
    blankMessageCount,
    fileCount: entries.length,
    totalBytes,
    files,
    latestSnippets,
    firstActivityAt:
      firstActivityMs !== undefined ? new Date(firstActivityMs).toISOString() : undefined,
    lastActivityAt:
      lastActivityMs !== undefined ? new Date(lastActivityMs).toISOString() : undefined,
    lastActivityMs,
    searchText: [
      normalizeSearchText(metadata.displayName),
      normalizeSearchText(metadata.shortName),
      normalizeSearchText(metadata.serverName),
      normalizeSearchText(metadata.participants.join(' ')),
      normalizeSearchText(id),
      transcriptSearchText,
    ]
      .filter((value): value is string => Boolean(value))
      .join(' '),
  }
}

function summarizeTranscriptMessages(messages: unknown[]) {
  let count = 0
  let blankMessageCount = 0
  let firstActivityMs: number | undefined
  let lastActivityMs: number | undefined
  let latestSnippets: MessageSnippet[] = []
  let searchText = ''
  const messageContents: string[] = []

  for (let index = 0; index < messages.length; index += 1) {
    const candidate = asRecord(messages[index])

    if (!candidate) {
      continue
    }

    count += 1
    const transcriptEntry = createTranscriptEntry(candidate, index)
    if (transcriptEntry) messageContents.push(transcriptEntry.content.toLowerCase())

    const messageContent = normalizeSearchText(
      firstString(candidate, MESSAGE_CONTENT_KEYS),
    )

    searchText = appendSearchText(
      searchText,
      messageContent,
      TRANSCRIPT_SEARCH_TEXT_LIMIT,
    )

    // Blank rows (empty Contents, no attachments) still carry real
    // snowflake IDs and timestamps. Count them for inactivity so a chat
    // with only recent empty rows is not mis-classified as stale.
    const timestampMs = toEpochMilliseconds(
      firstDefined(candidate, MESSAGE_TIMESTAMP_KEYS),
    )

    if (
      timestampMs !== undefined &&
      (firstActivityMs === undefined || timestampMs < firstActivityMs)
    ) {
      firstActivityMs = timestampMs
    }

    if (
      timestampMs !== undefined &&
      (lastActivityMs === undefined || timestampMs > lastActivityMs)
    ) {
      lastActivityMs = timestampMs
    }

    if (isBlankMessageRow(candidate)) {
      blankMessageCount += 1
      continue
    }

    const snippet = createSnippet(candidate, index)
    if (!snippet) {
      continue
    }

    latestSnippets = mergeLatestSnippets(latestSnippets, [snippet])
  }

  return {
    count,
    blankMessageCount,
    firstActivityMs,
    lastActivityMs,
    latestSnippets,
    searchText,
    messageContents,
  }
}

function appendSearchText(
  existing: string,
  value: string | undefined,
  limit: number,
): string {
  if (!value || existing.length >= limit) {
    return existing
  }

  const separatorLength = existing ? 1 : 0
  const available = limit - existing.length - separatorLength

  if (available <= 0) {
    return existing
  }

  const nextChunk = value.slice(0, available)

  if (!nextChunk) {
    return existing
  }

  return existing ? `${existing} ${nextChunk}` : nextChunk
}

function normalizeSearchText(value: string | undefined): string | undefined {
  if (!value) {
    return undefined
  }

  const condensed = value.replace(/\s+/g, ' ').trim().toLowerCase()

  return condensed || undefined
}

function createSnippet(record: JsonRecord, index: number): MessageSnippet | undefined {
  const transcriptEntry = createTranscriptEntry(record, index)

  if (!transcriptEntry || transcriptEntry.isBlank) {
    return undefined
  }

  return {
    id: transcriptEntry.id,
    author: transcriptEntry.author,
    content: summarizeText(transcriptEntry.content) ?? transcriptEntry.content,
    attachmentCount: transcriptEntry.attachmentCount,
    timestamp: transcriptEntry.timestamp,
    timestampMs: transcriptEntry.timestampMs,
  }
}

function createTranscriptEntry(
  record: JsonRecord,
  index: number,
): TranscriptEntry | undefined {
  const attachmentCount = getAttachmentCount(record)
  const normalizedContent = normalizeMessageContent(
    firstString(record, MESSAGE_CONTENT_KEYS),
  )
  const isBlank = !normalizedContent && attachmentCount === 0

  if (!normalizedContent && attachmentCount === 0 && !hasAnyMessageSignals(record)) {
    return undefined
  }

  const timestampMs = toEpochMilliseconds(
    firstDefined(record, MESSAGE_TIMESTAMP_KEYS),
  )

  return {
    // oxlint-disable-next-line typescript/no-base-to-string -- Coerce archive fields before normalization; malformed values remain searchable.
    id: String(firstDefined(record, ['id', 'ID']) ?? index),
    author: extractAuthor(record, isBlank ? 'Blank row' : 'You'),
    content:
      normalizedContent ||
      (attachmentCount > 0
        ? `${attachmentCount} attachment${attachmentCount === 1 ? '' : 's'}`
        : 'Blank transcript row'),
    attachmentCount,
    timestamp: timestampMs !== undefined ? new Date(timestampMs).toISOString() : undefined,
    timestampMs,
    isBlank,
  }
}

function getAttachmentCount(record: JsonRecord): number {
  const value = firstDefined(record, MESSAGE_ATTACHMENT_KEYS)

  if (Array.isArray(value)) {
    return value.length
  }

  if (typeof value === 'string' && value.trim()) {
    const matches = value.match(/https?:\/\//g)
    return matches?.length ?? 1
  }

  if (typeof value === 'number' && Number.isFinite(value)) {
    return value
  }

  return 0
}

function extractAuthor(record: JsonRecord, fallback = 'You'): string {
  const direct = firstDefined(record, MESSAGE_AUTHOR_KEYS)

  if (typeof direct === 'string' && direct.trim()) {
    return direct.trim()
  }

  const nested = asRecord(direct)

  if (nested) {
    const nestedName = firstString(nested, DISPLAY_NAME_KEYS)

    if (nestedName) {
      return nestedName
    }
  }

  return fallback
}

function extractConversationMetadata(
  metadataRecords: JsonRecord[],
  fallbackName: string | undefined,
  id: string,
  lookups?: ImportLookups,
) {
  const lookupId = getLookupChannelId(id, metadataRecords)
  let shortName = fallbackName?.trim() || resolveLookupChannelName(lookupId, lookups)
  let serverName = resolveLookupServerName(lookupId, lookups)
  let participants: string[] = []
  let kind: ConversationKind = 'unknown'

  for (const record of metadataRecords) {
    shortName ||= resolveConversationName(record, lookupId, lookups)
    serverName ||= resolveServerName(record, lookupId, lookups)

    if (participants.length === 0) {
      participants = resolveParticipants(record, lookups)
    }

    kind = resolveConversationKind(record, participants, serverName, kind)
  }

  participants = Array.from(new Set(participants))

  if (!shortName) {
    if (kind === 'direct' && participants[0]) {
      shortName = participants[0]
    } else if (kind === 'group' && participants.length > 0) {
      shortName = participants.join(', ')
    } else {
      shortName = lookupId ?? id
    }
  }

  // Prefer Messages/index.json labels (e.g. "Direct Message with alice#0")
  // over raw recipient snowflakes. Only fall back to participants when the
  // current name is missing or is itself just an id.
  const nameIsBareId =
    !shortName ||
    shortName === id ||
    shortName === lookupId ||
    /^\d+$/.test(shortName) ||
    /^c\d+$/i.test(shortName)

  if (nameIsBareId) {
    if (kind === 'server') shortName = resolveLookupChannelName(lookupId, lookups) ?? shortName
    if (kind === 'direct' && participants[0]) {
      shortName = participants[0]
    } else if (kind === 'group' && participants.length > 0) {
      shortName = participants.join(', ')
    }
  }

  const displayName =
    kind === 'server' && serverName
      ? `${serverName} / #${shortName}`
      : shortName

  return {
    displayName,
    shortName,
    participants,
    serverName,
    kind,
  }
}

function resolveConversationName(
  record: JsonRecord,
  lookupId: string | undefined,
  lookups?: ImportLookups,
): string | undefined {
  const direct = firstString(record, NAME_KEYS)

  if (direct) {
    return direct
  }

  const channelRecord = asRecord(firstDefined(record, ['channel', 'Channel']))

  if (channelRecord) {
    const channelName = firstString(channelRecord, NAME_KEYS)

    if (channelName) {
      return channelName
    }
  }

  return resolveLookupChannelName(lookupId, lookups)
}

function resolveServerName(
  record: JsonRecord,
  lookupId: string | undefined,
  lookups?: ImportLookups,
): string | undefined {
  const direct = firstString(record, SERVER_KEYS)

  if (direct) {
    return direct
  }

  const guildRecord = asRecord(firstDefined(record, ['guild', 'Guild']))

  if (guildRecord) {
    return firstString(guildRecord, NAME_KEYS)
  }

  const guildId = firstString(record, ['guild_id', 'guildId'])

  if (guildId && lookups?.serverNames[guildId]) {
    return lookups.serverNames[guildId]
  }

  return resolveLookupServerName(lookupId, lookups)
}

function resolveParticipants(
  record: JsonRecord,
  lookups?: ImportLookups,
): string[] {
  const rawParticipants = firstDefined(record, PARTICIPANT_KEYS)

  if (!Array.isArray(rawParticipants)) {
    return []
  }

  return rawParticipants
    .map((item) => resolveParticipantLabel(item, lookups))
    .filter((item): item is string => Boolean(item))
}

function resolveConversationKind(
  record: JsonRecord,
  participants: string[],
  serverName: string | undefined,
  current: ConversationKind,
): ConversationKind {
  if (serverName || 'guild_id' in record || 'guildId' in record) {
    return 'server'
  }

  // oxlint-disable-next-line typescript/no-base-to-string -- Coerce archive fields before normalization; malformed values remain searchable.
  const explicitType = String(firstDefined(record, ['type', 'Type']) ?? '').toLowerCase()

  if (
    explicitType.includes('guild') ||
    explicitType.includes('thread') ||
    explicitType.includes('voice')
  ) {
    return 'server'
  }

  if (explicitType === '3' || explicitType.includes('group')) {
    return 'group'
  }

  if (explicitType === '1' || explicitType.includes('dm')) {
    return participants.length > 1 ? 'group' : 'direct'
  }

  if (participants.length > 1) {
    return 'group'
  }

  if (participants.length === 1) {
    return 'direct'
  }

  return current
}

function extractTranscriptMessages(json: unknown): unknown[] | undefined {
  if (Array.isArray(json)) {
    if (json.length === 0 || looksLikeTranscriptArray(json)) {
      return json
    }

    return undefined
  }

  const record = asRecord(json)

  if (!record) {
    return undefined
  }

  for (const key of TRANSCRIPT_ARRAY_KEYS) {
    const value = record[key]

    if (
      Array.isArray(value) &&
      (value.length === 0 || looksLikeTranscriptArray(value))
    ) {
      return value
    }
  }

  return undefined
}

function isFileEntry(entry: Entry): entry is FileEntry {
  return !entry.directory
}

function looksLikeMetadata(record: JsonRecord): boolean {
  return (
    NAME_KEYS.some((key) => typeof record[key] === 'string') ||
    SERVER_KEYS.some((key) => typeof record[key] === 'string') ||
    PARTICIPANT_KEYS.some((key) => Array.isArray(record[key])) ||
    record.type !== undefined ||
    record.guild_id !== undefined ||
    record.guildId !== undefined ||
    record.channel !== undefined
  )
}

function mergeLatestSnippets(
  existing: MessageSnippet[],
  additions: MessageSnippet[],
): MessageSnippet[] {
  return [...existing, ...additions]
    .sort((left, right) => {
      const leftRank = left.timestampMs ?? -1
      const rightRank = right.timestampMs ?? -1

      if (leftRank !== rightRank) {
        return rightRank - leftRank
      }

      return left.id.localeCompare(right.id)
    })
    .slice(0, PREVIEW_LIMIT)
}

function getWriteOptions(entry: FileEntry): ZipWriterAddDataOptions {
  return {
    comment: entry.comment,
    creationDate: entry.creationDate,
    executable: entry.executable,
    externalFileAttributes: entry.externalFileAttributes,
    internalFileAttributes: entry.internalFileAttributes,
    lastAccessDate: entry.lastAccessDate,
    lastModDate: entry.lastModDate,
    version: entry.version,
    versionMadeBy: entry.versionMadeBy,
  }
}

async function copyOriginalEntry(
  writer: ZipWriter<Blob>,
  entry: FileEntry,
  normalizedPath: string,
  onProgress?: (loadedBytes: number) => void,
): Promise<void> {
  if (entry.encrypted) {
    await copyInflatedEntry(writer, entry, normalizedPath)
    onProgress?.(entry.compressedSize)
    return
  }

  const stream = new TransformStream<Uint8Array>()

  await Promise.all([
    entry.getData(stream.writable, {
      onprogress: (loadedBytes) => {
        onProgress?.(loadedBytes)
        return undefined
      },
      passThrough: true,
      transferStreams: false,
      useWebWorkers: false,
    }),
    writer.add(normalizedPath, stream.readable, getPassThroughWriteOptions(entry)),
  ])
}

async function copyInflatedEntry(
  writer: ZipWriter<Blob>,
  entry: FileEntry,
  normalizedPath: string,
): Promise<void> {
  const blob = await entry.getData(new BlobWriter())
  await writer.add(normalizedPath, new BlobReader(blob), getWriteOptions(entry))
}

function getPassThroughWriteOptions(entry: FileEntry): ZipWriterAddDataOptions {
  return {
    ...getWriteOptions(entry),
    compressionMethod: entry.compressionMethod,
    passThrough: true,
    signature: entry.signature,
    transferStreams: false,
    uncompressedSize: entry.uncompressedSize,
    useWebWorkers: false,
  }
}

/**
 * Strip blank transcript rows and re-serialize with snowflake IDs kept as
 * JSON strings (safe for Undiscord / any JSON.parse consumer).
 */
function rewriteConversationTranscriptText(
  text: string,
  normalizedPath: string,
): string | undefined {
  if (
    !normalizedPath.toLowerCase().endsWith('.json') ||
    !getConversationId(normalizedPath) ||
    isMessagesIndexPath(normalizedPath)
  ) {
    return undefined
  }

  let json: unknown

  try {
    json = JSON.parse(quoteNumericSnowflakeIds(text))
  } catch {
    return undefined
  }

  const rewritten = stripBlankRowsFromJson(json)

  if (rewritten.removed === 0) {
    // Still return quoted-ID form so callers always get a safe payload.
    return quoteNumericSnowflakeIds(text)
  }

  // Keep IDs as strings — do NOT unquote back to numbers.
  return JSON.stringify(rewritten.value)
}

/**
 * Quote unquoted numeric snowflake fields so 64-bit Discord IDs survive
 * as strings under JSON.parse (same approach Discrub uses).
 *
 * Official Discord packages use `"ID": 557277432315510784`. In JavaScript
 * that rounds to `557277432315510800`, and DELETE /channels/.../messages/{id}
 * then returns 10008 Unknown Message for every row.
 */
export function quoteNumericSnowflakeIds(text: string): string {
  let out = text
    .replace(/([{,]\s*)"ID":\s*(\d+)/g, '$1"ID":"$2"')
    .replace(
      /([{,]\s*)"(id|channel_id|guild_id|user_id|message_id|owner_id|recipient_id)":\s*(\d+)/gi,
      '$1"$2":"$3"',
    )

  // Older channel.json DMs ship recipients as bare numbers in an array.
  out = out.replace(
    /"recipients"\s*:\s*\[([^\]]*)\]/gi,
    (_match, inner: string) =>
      `"recipients":[${inner.replace(
        /(^|,)(\s*)(\d+)(\s*)(?=,|$)/g,
        '$1$2"$3"$4',
      )}]`,
  )

  return out
}

function stripBlankRowsFromJson(json: unknown): { value: unknown; removed: number } {
  if (Array.isArray(json)) {
    return stripBlankRowsFromTranscriptArray(json)
  }

  const record = asRecord(json)

  if (!record) {
    return { value: json, removed: 0 }
  }

  for (const key of TRANSCRIPT_ARRAY_KEYS) {
    const value = record[key]

    if (!Array.isArray(value)) {
      continue
    }

    const rewritten = stripBlankRowsFromTranscriptArray(value)

    if (rewritten.removed === 0) {
      continue
    }

    return {
      value: {
        ...record,
        [key]: rewritten.value,
      },
      removed: rewritten.removed,
    }
  }

  return { value: json, removed: 0 }
}

function stripBlankRowsFromTranscriptArray(
  messages: unknown[],
): { value: unknown[]; removed: number } {
  if (!looksLikeTranscriptArray(messages)) {
    return { value: messages, removed: 0 }
  }

  let removed = 0

  const value = messages.filter((item) => {
    const record = asRecord(item)

    if (!record || !isLikelyMessageRecord(record)) {
      return true
    }

    if (!isBlankMessageRow(record)) {
      return true
    }

    removed += 1
    return false
  })

  return { value, removed }
}

function looksLikeTranscriptArray(items: unknown[]): boolean {
  return items.some((item) => {
    const record = asRecord(item)
    return record ? isLikelyMessageRecord(record) : false
  })
}

function isLikelyMessageRecord(record: JsonRecord): boolean {
  return [
    ...ID_KEYS,
    ...MESSAGE_CONTENT_KEYS,
    ...MESSAGE_AUTHOR_KEYS,
    ...MESSAGE_TIMESTAMP_KEYS,
    ...MESSAGE_ATTACHMENT_KEYS,
  ].some((key) => key in record)
}

function hasAnyMessageSignals(record: JsonRecord): boolean {
  return (
    firstDefined(record, ID_KEYS) !== undefined ||
    firstDefined(record, MESSAGE_TIMESTAMP_KEYS) !== undefined ||
    firstDefined(record, MESSAGE_AUTHOR_KEYS) !== undefined ||
    firstDefined(record, MESSAGE_CONTENT_KEYS) !== undefined ||
    firstDefined(record, MESSAGE_ATTACHMENT_KEYS) !== undefined
  )
}

function isBlankMessageRow(record: JsonRecord): boolean {
  return !summarizeText(firstString(record, MESSAGE_CONTENT_KEYS)) &&
    getAttachmentCount(record) === 0
}

async function readJsonEntry(entry: FileEntry): Promise<unknown> {
  try {
    const text = await entry.getData(new TextWriter())
    // Quote unquoted snowflake fields so transcript / summary IDs stay exact.
    return JSON.parse(quoteNumericSnowflakeIds(text))
  } catch {
    return undefined
  }
}

function getConversationFolderPath(path: string): string {
  const parts = normalizePath(path).split('/').filter(Boolean)
  const messagesIndex = findSegmentIndex(parts, 'messages')
  const conversationId = getConversationId(path)

  if (messagesIndex === -1 || !conversationId) {
    return 'messages/'
  }

  return `${parts.slice(0, messagesIndex + 1).join('/')}/${conversationId}/`
}

function isMessagesIndexPath(path: string): boolean {
  const parts = normalizePath(path).split('/').filter(Boolean)
  const messagesIndex = findSegmentIndex(parts, 'messages')

  return (
    messagesIndex !== -1 &&
    parts.length === messagesIndex + 2 &&
    cleanPathPart(parts.at(-1)).toLowerCase() === 'index.json'
  )
}

function getConversationId(path: string): string | undefined {
  const parts = normalizePath(path).split('/').filter(Boolean)
  const messagesIndex = findSegmentIndex(parts, 'messages')

  if (messagesIndex === -1 || parts.length < messagesIndex + 2) {
    return undefined
  }

  const conversationId = cleanPathPart(parts[messagesIndex + 1])

  if (!conversationId || conversationId.toLowerCase() === 'index.json') {
    return undefined
  }

  return conversationId
}

function normalizePath(path: string): string {
  return path.replaceAll('\\', '/').replace(/^\/+/, '')
}

function asRecord(value: unknown): JsonRecord | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined
  }

  return value as JsonRecord
}

function firstDefined(record: JsonRecord, keys: string[]): unknown {
  for (const key of keys) {
    if (record[key] !== undefined) {
      return record[key]
    }
  }

  return undefined
}

function firstString(record: JsonRecord, keys: string[]): string | undefined {
  const value = firstDefined(record, keys)

  if (typeof value === 'string' && value.trim()) {
    return value.trim()
  }

  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value)
  }

  return undefined
}

function summarizeText(value: string | undefined): string | undefined {
  if (!value) {
    return undefined
  }

  const condensed = value.replace(/\s+/g, ' ').trim()

  if (!condensed) {
    return undefined
  }

  return condensed.length > 160 ? `${condensed.slice(0, 157)}...` : condensed
}

function normalizeMessageContent(value: string | undefined): string | undefined {
  if (!value) {
    return undefined
  }

  const normalized = value.replace(/\r\n/g, '\n').trim()

  return normalized || undefined
}

async function yieldToBrowser() {
  if (typeof requestAnimationFrame === 'function') {
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => resolve())
    })
    return
  }

  await new Promise<void>((resolve) => {
    setTimeout(resolve, 0)
  })
}

function toEpochMilliseconds(value: unknown): number | undefined {
  if (value instanceof Date) {
    return value.getTime()
  }

  if (typeof value === 'number' && Number.isFinite(value)) {
    return value > 1_000_000_000_000 ? value : value * 1000
  }

  if (typeof value === 'string' && value.trim()) {
    // Discord package timestamps are UTC without a zone suffix, e.g.
    // "2022-07-24 12:34:05". Parse as UTC so inactivity cutoffs don't
    // shift with the browser's local timezone.
    const plainTimestamp = value.match(
      /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/,
    )

    if (plainTimestamp) {
      const [, year, month, day, hour, minute, second = '0'] = plainTimestamp

      return Date.UTC(
        Number(year),
        Number(month) - 1,
        Number(day),
        Number(hour),
        Number(minute),
        Number(second),
      )
    }

    const parsed = Date.parse(value)

    if (!Number.isNaN(parsed)) {
      return parsed
    }

    const numeric = Number(value)

    if (!Number.isNaN(numeric)) {
      return toEpochMilliseconds(numeric)
    }
  }

  return undefined
}

async function buildImportLookups(
  entries: FileEntry[],
): Promise<ImportLookups> {
  const lookups: ImportLookups = {
    relationshipNames: {},
    serverNames: {},
    serverChannels: new Map(),
  }

  const serversIndexEntry = entries.find((entry) =>
    isServersIndexPath(entry.filename),
  )

  if (serversIndexEntry) {
    const index = await readConversationIndex(serversIndexEntry)
    lookups.serverNames = index
  }

  const accountEntry = entries.find((entry) => isAccountUserPath(entry.filename))

  if (accountEntry) {
    const account = asRecord(await readJsonEntry(accountEntry))

    if (account) {
      lookups.selfUserId =
        firstString(account, ID_KEYS) ??
        firstString(
          asRecord(account.user_profile_metadata) ?? {},
          ['user_id'],
        )

      const relationships = Array.isArray(account.relationships)
        ? account.relationships
        : []

      for (const relationship of relationships) {
        const relationshipRecord = asRecord(relationship)

        if (!relationshipRecord) {
          continue
        }

        const nestedUser = asRecord(relationshipRecord.user)
        const userId =
          firstString(nestedUser ?? relationshipRecord, ID_KEYS) ??
          firstString(relationshipRecord, ID_KEYS)

        const userName =
          firstString(relationshipRecord, ['nickname']) ??
          firstString(nestedUser ?? relationshipRecord, DISPLAY_NAME_KEYS)

        if (userId && userName) {
          lookups.relationshipNames[userId] = userName
        }
      }
    }
  }

  const channelEntries = entries.filter((entry) => isServerChannelsPath(entry.filename))

  for (const entry of channelEntries) {
    const guildId = getServerFolderId(entry.filename)
    const guildName = guildId ? lookups.serverNames[guildId] : undefined
    const parsed = await readJsonEntry(entry)

    if (!Array.isArray(parsed)) {
      continue
    }

    for (const item of parsed) {
      const record = asRecord(item)

      if (!record) {
        continue
      }

      const channelId = firstString(record, ID_KEYS)
      const channelName = firstString(record, ['name', 'Name'])

      if (!channelId) {
        continue
      }

      lookups.serverChannels.set(channelId, {
        name: channelName,
        guildId,
        guildName,
      })
    }
  }

  return lookups
}

function resolveParticipantLabel(
  value: unknown,
  lookups?: ImportLookups,
): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) value = String(value)

  if (typeof value === 'string' && value.trim()) {
    if (lookups?.selfUserId && value === lookups.selfUserId) {
      return undefined
    }

    if (value === 'Deleted User') {
      return value
    }

    return lookups?.relationshipNames[value] ?? value
  }

  const record = asRecord(value)

  if (!record) {
    return undefined
  }

  const participantId = firstString(record, ID_KEYS)

  if (participantId && lookups?.selfUserId && participantId === lookups.selfUserId) {
    return undefined
  }

  return (
    firstString(record, DISPLAY_NAME_KEYS) ??
    (participantId ? lookups?.relationshipNames[participantId] : undefined) ??
    participantId
  )
}

function getLookupChannelId(
  id: string,
  metadataRecords: JsonRecord[],
): string | undefined {
  for (const record of metadataRecords) {
    const direct = firstString(record, ID_KEYS)

    if (direct) {
      return direct
    }
  }

  return stripConversationPrefix(id)
}

function resolveLookupChannelName(
  lookupId: string | undefined,
  lookups?: ImportLookups,
): string | undefined {
  return lookupId ? lookups?.serverChannels.get(lookupId)?.name : undefined
}

function resolveLookupServerName(
  lookupId: string | undefined,
  lookups?: ImportLookups,
): string | undefined {
  if (!lookupId) {
    return undefined
  }

  const channel = lookups?.serverChannels.get(lookupId)

  if (channel?.guildName) {
    return channel.guildName
  }

  return channel?.guildId ? lookups?.serverNames[channel.guildId] : undefined
}

function isAccountUserPath(path: string): boolean {
  return matchesSegmentPath(path, ['account', 'user.json'])
}

function isServersIndexPath(path: string): boolean {
  return matchesSegmentPath(path, ['servers', 'index.json'])
}

function isServerChannelsPath(path: string): boolean {
  const parts = normalizePath(path).split('/').filter(Boolean)
  const serversIndex = findSegmentIndex(parts, 'servers')

  return (
    serversIndex !== -1 &&
    parts.length === serversIndex + 3 &&
    cleanPathPart(parts.at(-1)).toLowerCase() === 'channels.json'
  )
}

function getServerFolderId(path: string): string | undefined {
  const parts = normalizePath(path).split('/').filter(Boolean)
  const serversIndex = findSegmentIndex(parts, 'servers')

  if (serversIndex === -1 || parts.length < serversIndex + 2) {
    return undefined
  }

  return cleanPathPart(parts[serversIndex + 1])
}

function matchesSegmentPath(path: string, tail: string[]): boolean {
  const parts = normalizePath(path).split('/').filter(Boolean)

  if (parts.length < tail.length) {
    return false
  }

  const ending = parts.slice(-tail.length).map((part) => cleanPathPart(part).toLowerCase())

  return tail.every((segment, index) => ending[index] === segment.toLowerCase())
}

function isNamedPath(path: string, fileName: string): boolean {
  const parts = normalizePath(path).split('/').filter(Boolean)
  return cleanPathPart(parts.at(-1)).toLowerCase() === fileName.toLowerCase()
}

function isIgnoredEntry(path: string): boolean {
  const parts = normalizePath(path).split('/').filter(Boolean)

  return parts.some((part) => {
    const cleaned = cleanPathPart(part)
    return cleaned === '.DS_Store' || part === '__MACOSX'
  })
}

function findSegmentIndex(parts: string[], target: string): number {
  return parts.findIndex((part) => cleanPathPart(part).toLowerCase() === target.toLowerCase())
}

function cleanPathPart(part: string | undefined): string {
  if (!part) {
    return ''
  }

  return part.startsWith('._') ? part.slice(2) : part
}

function stripConversationPrefix(value: string): string {
  return /^c\d+$/.test(value) ? value.slice(1) : value
}

async function mapLimit<Input, Output>(
  items: Input[],
  limit: number,
  mapper: (item: Input, index: number) => Promise<Output>,
): Promise<Output[]> {
  const results: Output[] = []
  let nextIndex = 0

  async function worker() {
    while (nextIndex < items.length) {
      const currentIndex = nextIndex
      nextIndex += 1
      results[currentIndex] = await mapper(items[currentIndex], currentIndex)
    }
  }

  const workers = Array.from(
    { length: Math.min(limit, items.length) },
    () => worker(),
  )

  await Promise.all(workers)
  return results
}
