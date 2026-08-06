#!/usr/bin/env node
/**
 * Build a slim Discord data package containing only chats with no activity
 * newer than N years (default: 2). Output is suitable for Discrub / Helium
 * package-based message purge.
 *
 * Usage:
 *   bun scripts/filter-inactive-package.mjs [input.zip] [output.zip] [--years=2]
 *
 * Defaults:
 *   input  = ~/Desktop/package.zip
 *   output = ~/Desktop/package-inactive-2y.zip
 */
import {
  BlobReader,
  BlobWriter,
  TextReader,
  TextWriter,
  ZipReader,
  ZipWriter,
} from '@zip.js/zip.js'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { readFileSync, writeFileSync, statSync } from 'node:fs'

const TWO_YEARS = 2
const MS_PER_DAY = 1000 * 60 * 60 * 24
const SLIM_SKIP_TOP = new Set([
  'activity',
  'activities',
  'activities_e',
  'activities_w',
  'ads',
  'programs',
  'support_tickets',
])

function parseArgs(argv) {
  let years = TWO_YEARS
  const positional = []

  for (const arg of argv) {
    if (arg.startsWith('--years=')) {
      years = Number(arg.slice('--years='.length))
      if (!Number.isFinite(years) || years <= 0) {
        throw new Error(`Invalid --years value: ${arg}`)
      }
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: filter-inactive-package.mjs [input.zip] [output.zip] [--years=2]',
      )
      process.exit(0)
    } else {
      positional.push(arg)
    }
  }

  const input =
    positional[0] ?? join(homedir(), 'Desktop', 'package.zip')
  const output =
    positional[1] ??
    join(homedir(), 'Desktop', `package-inactive-${years}y.zip`)

  return { input: resolve(input), output: resolve(output), years }
}

function normalizePath(path) {
  return path.replaceAll('\\', '/').replace(/^\/+/, '')
}

function cleanPart(part) {
  if (!part) return ''
  return part.startsWith('._') ? part.slice(2) : part
}

function getConversationId(path) {
  const parts = normalizePath(path).split('/').filter(Boolean)
  const messagesIndex = parts.findIndex(
    (part) => cleanPart(part).toLowerCase() === 'messages',
  )
  if (messagesIndex === -1 || parts.length < messagesIndex + 2) return undefined
  const id = cleanPart(parts[messagesIndex + 1])
  if (!id || id.toLowerCase() === 'index.json') return undefined
  return id
}

function isMessagesIndexPath(path) {
  const parts = normalizePath(path).split('/').filter(Boolean)
  const messagesIndex = parts.findIndex(
    (part) => cleanPart(part).toLowerCase() === 'messages',
  )
  return (
    messagesIndex !== -1 &&
    parts.length === messagesIndex + 2 &&
    cleanPart(parts.at(-1)).toLowerCase() === 'index.json'
  )
}

function stripPrefix(id) {
  return /^c\d+$/i.test(id) ? id.slice(1) : id
}

function shouldOmitSlim(path) {
  const parts = normalizePath(path).split('/').filter(Boolean)
  const top = cleanPart(parts[0]).toLowerCase()
  if (SLIM_SKIP_TOP.has(top)) return true

  if (top === 'servers' && parts.length >= 3) {
    const leaf = cleanPart(parts.at(-1)).toLowerCase()
    const parent = cleanPart(parts.at(-2)).toLowerCase()
    if (parent === 'emoji' || parent === 'stickers' || parent === 'sounds') {
      return true
    }
    if (/\.(png|jpe?g|gif|webp|mp3|ogg|wav|mp4|webm|mov)$/i.test(leaf)) {
      return true
    }
  }
  return false
}

function isIgnored(path) {
  return normalizePath(path)
    .split('/')
    .some((part) => cleanPart(part) === '.DS_Store' || part === '__MACOSX')
}

/** Discord timestamps are UTC without a zone suffix. */
function parseDiscordTimestamp(value) {
  if (typeof value !== 'string' || !value.trim()) return undefined
  const match = value
    .trim()
    .match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/)
  if (!match) {
    const parsed = Date.parse(value)
    return Number.isNaN(parsed) ? undefined : parsed
  }
  const [, y, m, d, h, min, s = '0'] = match
  return Date.UTC(+y, +m - 1, +d, +h, +min, +s)
}

function quoteSnowflakeIds(text) {
  let out = text
    .replace(/([{,]\s*)"ID":\s*(\d+)/g, '$1"ID":"$2"')
    .replace(
      /([{,]\s*)"(id|channel_id|guild_id|user_id|message_id|owner_id|recipient_id)":\s*(\d+)/gi,
      '$1"$2":"$3"',
    )
  out = out.replace(
    /"recipients"\s*:\s*\[([^\]]*)\]/gi,
    (_match, inner) =>
      `"recipients":[${inner.replace(
        /(^|,)(\s*)(\d+)(\s*)(?=,|$)/g,
        '$1$2"$3"$4',
      )}]`,
  )
  return out
}

function isConversationJson(path) {
  if (!path.toLowerCase().endsWith('.json')) return false
  if (isMessagesIndexPath(path)) return false
  return Boolean(getConversationId(path))
}

async function main() {
  const { input, output, years } = parseArgs(process.argv.slice(2))
  const cutoffMs = Date.now() - years * 365 * MS_PER_DAY

  console.log(`Input:  ${input}`)
  console.log(`Output: ${output}`)
  console.log(
    `Cutoff: ${new Date(cutoffMs).toISOString()} (${years} years, no newer messages)`,
  )

  const sourceBytes = readFileSync(input)
  const sourceBlob = new Blob([sourceBytes])
  const reader = new ZipReader(new BlobReader(sourceBlob))
  const entries = (await reader.getEntries()).filter((e) => !e.directory)
  const files = entries.filter((e) => !isIgnored(e.filename))

  // Group conversation files
  const byConversation = new Map()
  let indexEntry
  let indexMap = {}

  for (const entry of files) {
    const path = normalizePath(entry.filename)
    if (isMessagesIndexPath(path)) {
      indexEntry = entry
      continue
    }
    const id = getConversationId(path)
    if (!id) continue
    const list = byConversation.get(id) ?? []
    list.push(entry)
    byConversation.set(id, list)
  }

  if (indexEntry) {
    const text = await indexEntry.getData(new TextWriter())
    try {
      const parsed = JSON.parse(text)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        indexMap = Object.fromEntries(
          Object.entries(parsed).filter(([, v]) => typeof v === 'string'),
        )
      }
    } catch {
      indexMap = {}
    }
  }

  console.log(`Found ${byConversation.size} chat folders`)

  const inactiveIds = new Set()
  let scanned = 0
  let totalInactiveMessages = 0

  for (const [id, convEntries] of byConversation) {
    let lastActivityMs
    let messageCount = 0

    for (const entry of convEntries) {
      const path = normalizePath(entry.filename)
      if (!path.toLowerCase().endsWith('.json') || isMessagesIndexPath(path)) {
        continue
      }
      if (!/messages\.json$/i.test(path) && !/messages\.csv$/i.test(path)) {
        // channel.json etc. — skip for activity
        if (!/messages\.(json|csv)$/i.test(path)) continue
      }

      let text
      try {
        text = await entry.getData(new TextWriter())
      } catch {
        continue
      }

      if (path.toLowerCase().endsWith('.csv')) {
        // Legacy CSV: Timestamp column
        const lines = text.split(/\r?\n/).filter(Boolean)
        if (lines.length <= 1) continue
        const header = lines[0].split(',')
        const tsIdx = header.findIndex((h) =>
          /timestamp/i.test(h.replace(/"/g, '')),
        )
        messageCount += lines.length - 1
        for (let i = 1; i < lines.length; i += 1) {
          if (tsIdx < 0) break
          // crude CSV field — good enough for Discord's simple rows
          const cols = lines[i].match(/("([^"]|"")*"|[^,]*)/g) ?? []
          const ts = (cols[tsIdx] ?? '').replace(/^"|"$/g, '').replace(/""/g, '"')
          const ms = parseDiscordTimestamp(ts)
          if (ms !== undefined && (lastActivityMs === undefined || ms > lastActivityMs)) {
            lastActivityMs = ms
          }
        }
        continue
      }

      let rows
      try {
        rows = JSON.parse(quoteSnowflakeIds(text))
      } catch {
        continue
      }
      if (!Array.isArray(rows)) continue

      for (const row of rows) {
        if (!row || typeof row !== 'object') continue
        messageCount += 1
        const ts = row.Timestamp ?? row.timestamp
        const ms = parseDiscordTimestamp(ts)
        if (ms !== undefined && (lastActivityMs === undefined || ms > lastActivityMs)) {
          lastActivityMs = ms
        }
      }
    }

    scanned += 1
    if (scanned % 200 === 0) {
      console.log(`  scanned ${scanned}/${byConversation.size}…`)
    }

    if (lastActivityMs !== undefined && lastActivityMs < cutoffMs) {
      inactiveIds.add(id)
      totalInactiveMessages += messageCount
    }
  }

  console.log(
    `Inactive chats: ${inactiveIds.size} (${totalInactiveMessages} message rows)`,
  )

  if (inactiveIds.size === 0) {
    console.error('No inactive chats found — nothing to export.')
    await reader.close()
    process.exit(1)
  }

  const keptSnowflakes = new Set(
    Array.from(inactiveIds, (id) => stripPrefix(id)),
  )
  const exportedIndex = Object.fromEntries(
    Object.entries(indexMap).filter(([id]) =>
      keptSnowflakes.has(stripPrefix(id)),
    ),
  )

  // Fallback names if index empty for some reason
  if (Object.keys(exportedIndex).length === 0) {
    for (const id of inactiveIds) {
      exportedIndex[stripPrefix(id)] = indexMap[stripPrefix(id)] ?? stripPrefix(id)
    }
  }

  console.log(`Index entries kept: ${Object.keys(exportedIndex).length}`)

  const writer = new ZipWriter(new BlobWriter('application/zip'), {
    zip64: true,
  })

  const toWrite = files.filter((entry) => {
    const path = normalizePath(entry.filename)
    if (shouldOmitSlim(path)) return false
    const conversationId = getConversationId(path)
    if (!conversationId) return true
    return inactiveIds.has(conversationId)
  })

  console.log(`Writing ${toWrite.length} zip entries…`)
  let done = 0

  for (const entry of toWrite) {
    const path = normalizePath(entry.filename)

    if (indexEntry && path === normalizePath(indexEntry.filename)) {
      await writer.add(path, new TextReader(JSON.stringify(exportedIndex)))
    } else if (isConversationJson(path)) {
      // Quote snowflake IDs so JSON.parse in Undiscord/userscripts keeps
      // the full 64-bit message id (unquoted numbers round and 404 on delete).
      const text = await entry.getData(new TextWriter())
      await writer.add(path, new TextReader(quoteSnowflakeIds(text)), {
        level: 1,
      })
    } else if (entry.encrypted) {
      const blob = await entry.getData(new BlobWriter())
      await writer.add(path, new BlobReader(blob))
    } else {
      const stream = new TransformStream()
      await Promise.all([
        entry.getData(stream.writable, {
          passThrough: true,
          transferStreams: false,
          useWebWorkers: false,
        }),
        writer.add(path, stream.readable, {
          compressionMethod: entry.compressionMethod,
          passThrough: true,
          signature: entry.signature,
          transferStreams: false,
          uncompressedSize: entry.uncompressedSize,
          useWebWorkers: false,
        }),
      ])
    }

    done += 1
    if (done % 100 === 0 || done === toWrite.length) {
      console.log(`  wrote ${done}/${toWrite.length}`)
    }
  }

  const outBlob = await writer.close()
  await reader.close()

  const outBuf = Buffer.from(await outBlob.arrayBuffer())
  writeFileSync(output, outBuf)

  const outStat = statSync(output)
  console.log(
    `Done. ${inactiveIds.size} chats → ${output} (${(outStat.size / 1e6).toFixed(2)} MB)`,
  )
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
