import { test, expect } from 'bun:test'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BlobWriter, TextReader, TextWriter, ZipReader, ZipWriter, BlobReader } from '@zip.js/zip.js'
import { readArchive, saveArchive, localPath } from './archive.js'
import { loadConversationTranscript } from './lib/discordArchive.js'
import { Dashboard } from './ui/dashboard.js'
import { textWidth } from './ui/canvas.js'

async function fixture(path: string) {
  const writer = new ZipWriter(new BlobWriter(), {useWebWorkers:false})
  const files: Record<string,string> = {
    'Messages/index.json': '{"123":"Old friend","456":"New friend","789":"Unknown date"}',
    'Messages/c123/channel.json': '{"id":123,"type":1,"name":"Old friend"}',
    'Messages/c123/messages.json': '[{"ID":557200000000000784,"Timestamp":"2020-01-01 12:00:00","Contents":"hello"},{"ID":557200000000000785,"Timestamp":"2020-01-01 13:00:00","Contents":""}]',
    'Messages/c456/channel.json': '{"id":456,"type":1,"name":"New friend"}',
    'Messages/c456/messages.json': `[{"ID":557200000000000786,"Timestamp":"${new Date().toISOString()}","Contents":"recent"}]`,
    'Messages/c789/messages.json': '[{"ID":557200000000000787,"Contents":"no date"}]',
    'Account/user.json': '{"id":999}',
    'Activity/analytics.json': '{"bulk":"omit"}',
    'README.txt': 'Discord data package'
  }
  for (const [name,text] of Object.entries(files)) await writer.add(name,new TextReader(text))
  await Bun.write(path,await writer.close())
}

test('archive import, exact IDs, slim selection, blank stripping and safe exclusive output', async () => {
  const dir = await mkdtemp(join(tmpdir(),'discord-archive-test-'))
  try {
    const input = join(dir,'package.zip'), output = join(dir,'selected.zip')
    await fixture(input)
    const archive = await readArchive(input)
    expect(archive.conversations.length).toBe(3)
    const old = archive.conversations.find(c=>c.id==='c123')!
    expect(old.messageCount).toBe(2)
    expect(old.blankMessageCount).toBe(1)
    const transcript = await loadConversationTranscript(archive.sourceFile,'c123')
    expect(old.messageContents).toEqual(transcript.map(m=>m.content.toLowerCase()))
    expect(transcript[0]!.id).toBe('557200000000000784')
    await saveArchive(archive,new Set(['c123']),{mode:'selected-only',stripBlankRows:true},output)
    const reader = new ZipReader(new BlobReader(Bun.file(output)), {useWebWorkers:false})
    const entries = await reader.getEntries()
    expect(entries.some(e=>e.filename.startsWith('Activity/'))).toBe(false)
    expect(entries.some(e=>e.filename.startsWith('Messages/c456/'))).toBe(false)
    expect(entries.some(e=>e.filename==='Account/user.json')).toBe(true)
    const index = entries.find(e=>e.filename==='Messages/index.json')!
    if (index.directory) throw new Error('Expected file')
    expect(JSON.parse(await index.getData!(new TextWriter()) as string)).toEqual({'123':'Old friend'})
    const messages = entries.find(e=>e.filename==='Messages/c123/messages.json')!
    if (messages.directory) throw new Error('Expected file')
    const rows = JSON.parse(await messages.getData!(new TextWriter()) as string)
    expect(rows.length).toBe(1)
    expect(rows[0].ID).toBe('557200000000000784')
    await reader.close()
    const before = await readFile(output)
    // oxlint-disable-next-line typescript/await-thenable -- Bun async assertion typings return void, but the runtime matcher must be awaited.
    await expect(saveArchive(archive,new Set(['c123']),{mode:'selected-only'},output)).rejects.toThrow()
    expect(await readFile(output)).toEqual(before)
    // oxlint-disable-next-line typescript/await-thenable -- Bun async assertion typings return void, but the runtime matcher must be awaited.
    await expect(saveArchive(archive,new Set(['c123']),{mode:'selected-only'},input)).rejects.toThrow()
    const broken = join(dir,'broken.zip')
    const invalid = {...archive, sourceFile:new File(['invalid zip'],'invalid.zip')}
    // oxlint-disable-next-line typescript/await-thenable -- Bun async assertion typings return void, but the runtime matcher must be awaited.
    await expect(saveArchive(invalid,new Set(['c123']),{mode:'selected-only'},broken)).rejects.toThrow()
    expect(await Bun.file(broken).exists()).toBe(false)
    const excluded = join(dir,'excluded.zip')
    await saveArchive(archive,new Set(['c123']),{mode:'exclude-selected'},excluded)
    expect((await readArchive(excluded)).conversations.map(c=>c.id).sort()).toEqual(['c456','c789'])
    const result = Bun.spawn(['bun','src/cli.ts','inactive',input,join(dir,'inactive.zip'),'--years=2'])
    expect(await result.exited).toBe(0)
    expect((await readArchive(join(dir,'inactive.zip'))).conversations.map(c=>c.id)).toEqual(['c123'])
  } finally { await rm(dir,{recursive:true}) }
})


test('pasted paths accept shell-escaped spaces, quotes and file URLs without shell execution',()=>{
  expect(localPath(String.raw`/Users/dwayne/Desktop/Discord\ Data\ Export.zip`)).toBe('/Users/dwayne/Desktop/Discord Data Export.zip')
  expect(localPath('"/tmp/Discord Data Export.zip"')).toBe('/tmp/Discord Data Export.zip')
  expect(localPath("'/tmp/Discord Data Export.zip'")).toBe('/tmp/Discord Data Export.zip')
  expect(localPath('file:///tmp/Discord%20Data%20Export.zip')).toBe('/tmp/Discord Data Export.zip')
  expect(localPath(String.raw`/tmp/archive\ \(copy\).zip`)).toBe('/tmp/archive (copy).zip')
  expect(localPath('/tmp/$(touch pwned).zip')).toBe('/tmp/$(touch pwned).zip')
  expect(()=>localPath('""')).toThrow('Enter a file path.')
})


test('generated archive drives dashboard filters and the bundled noninteractive CLI', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'discord-workbench-ci-'))
  try {
    const input = join(dir, 'fictional archive.zip')
    await fixture(input)
    const archive = await readArchive(input)
    const dashboard = new Dashboard()
    dashboard.load(archive)
    dashboard.input({type:'key', key:'ctrl-f'})
    dashboard.input({type:'paste', text:'hello'})
    dashboard.input({type:'key', key:'enter'})
    expect(dashboard.filtered.map(chat => chat.id)).toEqual(['c123'])
    dashboard.input({type:'key', key:'a'})
    expect([...dashboard.selected]).toEqual(['c123'])
    dashboard.transcriptId = 'c123'
    dashboard.transcript = await loadConversationTranscript(archive.sourceFile, 'c123')
    const frame = dashboard.render(100, 30, false)
    expect(frame).toContain('hello')
    expect(frame).toContain('1 matching messages / 2')
    expect(frame.split('\n')).toHaveLength(30)
    for (const row of frame.split('\n')) expect(textWidth(row)).toBe(100)
    dashboard.input({type:'key', key:'escape'})
    expect(dashboard.filtered).toHaveLength(3)
    dashboard.input({type:'key', key:'5'})
    expect(dashboard.filtered.map(chat => chat.id)).toEqual(['c123'])

    const build = await Bun.build({entrypoints:['src/cli.ts'], target:'bun', outdir:join(dir, 'build')})
    expect(build.success).toBe(true)
    if (!build.success) throw new Error(build.logs.map(log => log.message).join('\n'))
    const cli = build.outputs[0]!.path
    const inspect = Bun.spawnSync([process.execPath, cli, 'inspect', input])
    expect(inspect.stderr.toString()).toBe('')
    expect(inspect.exitCode).toBe(0)
    expect(JSON.parse(inspect.stdout.toString())).toMatchObject({conversations:3, messages:4, blankRows:1})
    const output = join(dir, 'inactive.zip')
    const inactive = Bun.spawnSync([process.execPath, cli, 'inactive', input, output, '--years=2'])
    expect(inactive.stderr.toString()).toBe('')
    expect(inactive.exitCode).toBe(0)
    expect((await readArchive(output)).conversations.map(chat => chat.id)).toEqual(['c123'])
    const invalid = Bun.spawnSync([process.execPath, cli, 'inactive', input, join(dir, 'invalid.zip'), '--years=0'])
    expect(invalid.exitCode).toBe(1)
    expect(invalid.stderr.toString()).toContain('--years must be a positive number.')
    expect(await Bun.file(join(dir, 'invalid.zip')).exists()).toBe(false)
  } finally {
    await rm(dir, {recursive:true, force:true})
  }
})
