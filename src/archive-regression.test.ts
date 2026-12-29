import { expect, test } from 'bun:test'
import { BlobReader, BlobWriter, TextReader, TextWriter, ZipReader, ZipWriter } from '@zip.js/zip.js'
import { exportDiscordArchive, importDiscordArchive, loadConversationTranscript, quoteNumericSnowflakeIds } from './lib/discordArchive.js'

async function fixture(files: Record<string, string>) {
  const zip = new ZipWriter(new BlobWriter(), {useWebWorkers:false})
  for (const [path, text] of Object.entries(files)) await zip.add(path, new TextReader(text))
  return new File([await zip.close()], 'example.zip')
}

test('snowflake fields tolerate JSON whitespace on both sides of the colon', () => {
  const text = '{"ID" : 557200000000000784, "channel_id" : 557200000000000785}'
  expect(JSON.parse(quoteNumericSnowflakeIds(text))).toEqual({
    ID:'557200000000000784', channel_id:'557200000000000785',
  })
})

test('recipient arrays preserve literal strings and convert only numeric IDs', () => {
  const text = '{"Recipients":["Alice,123,Bob",557200000000000784,{"id":123}]}'
  expect(JSON.parse(quoteNumericSnowflakeIds(text))).toEqual({
    Recipients:['Alice,123,Bob','557200000000000784',{id:'123'}],
  })
})

test('out-of-range timestamps leave messages readable and activity unknown', async () => {
  const file = await fixture({'Messages/c1/messages.json':'[{"id":"7","Contents":"hello","timestamp":1e17}]'})
  const archive = await importDiscordArchive(file)
  expect(archive.conversations[0]!.lastActivityMs).toBeUndefined()
  const rows = await loadConversationTranscript(file, 'c1')
  expect(rows.map(row=>[row.content, row.timestampMs, row.timestamp])).toEqual([['hello', undefined, undefined]])
})

test('files directly inside Messages do not become chat folders', async () => {
  const file = await fixture({'package/Messages/README.txt':'Notes', 'package/Messages/c1/messages.json':'[]'})
  expect((await importDiscordArchive(file)).conversations.map(c=>c.id)).toEqual(['c1'])
})

test('stripping blank messages preserves ID-bearing channel metadata', async () => {
  const channel = {type:1, entries:[{id:'7', name:'example'}]}
  const file = await fixture({
    'Messages/c1/channel.json':JSON.stringify(channel),
    'Messages/c1/messages.json':'[{"ID":"8","Contents":""}]',
  })
  const archive = await importDiscordArchive(file)
  const blob = await exportDiscordArchive(archive, new Set(['c1']), {mode:'selected-only', stripBlankRows:true})
  const reader = new ZipReader(new BlobReader(blob), {useWebWorkers:false})
  try {
    const entries = await reader.getEntries()
    const entry = entries.find(e=>e.filename === 'Messages/c1/channel.json')
    if (!entry || entry.directory) throw new Error('Missing channel metadata')
    expect(JSON.parse(await entry.getData(new TextWriter()))).toEqual(channel)
  } finally { await reader.close() }
  expect(archive.conversations[0]!.messageCount).toBe(1)
  expect((await loadConversationTranscript(file,'c1')).map(row=>row.id)).toEqual(['8'])
})

test('both export modes omit loose messages files and extra unfiltered indexes', async () => {
  const file = await fixture({
    'Messages/index.json':'{"1":"one","2":"private"}',
    'Messages/INDEX.JSON':'{"1":"one","2":"private"}',
    'Messages/notes.txt':'private',
    'Messages/c1/messages.json':'[]',
    'Messages/c2/messages.json':'[]',
  })
  const archive = await importDiscordArchive(file)
  for (const mode of ['selected-only', 'exclude-selected'] as const) {
    const ids = new Set([mode === 'selected-only' ? 'c1' : 'c2'])
    const blob = await exportDiscordArchive(archive, ids, {mode})
    const reader = new ZipReader(new BlobReader(blob), {useWebWorkers:false})
    try {
      const entries = await reader.getEntries()
      expect(entries.map(entry=>entry.filename)).toEqual(['Messages/index.json','Messages/c1/messages.json'])
      const index = entries[0]!
      if (index.directory) throw new Error('Expected index file')
      expect(JSON.parse(await index.getData(new TextWriter()))).toEqual({'1':'one'})
    } finally { await reader.close() }
  }
})

test('an array in channel metadata cannot change inactivity', async () => {
  const file = await fixture({'Messages/c1/channel.json':'[{"id":"7","timestamp":1711848600}]'})
  const archive = await importDiscordArchive(file)
  expect(archive.conversations[0]!.lastActivityMs).toBeUndefined()
  expect(archive.conversations[0]!.messageCount).toBe(0)
})
