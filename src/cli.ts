#!/usr/bin/env bun
import { resolve } from 'node:path'
import { Dashboard } from './ui/dashboard.js'
import { frameUpdate } from './ui/render.js'
import { InputParser } from './ui/input.js'
import { readArchive, saveArchive, defaultOutput, localPath } from './archive.js'
import { loadConversationTranscript, type DiscordArchive, type ConversationSummary } from './lib/discordArchive.js'

const HELP = `Discord Archive Workbench

  bun start [package.zip]          Open the terminal dashboard
  bun run demo                    Explore with fictional conversations
  bun start inspect <package.zip> Print archive statistics
  bun start inactive <input.zip> [output.zip] [--years=2]
                                  Export chats with no newer activity

Dashboard: / commands · f filters · Ctrl+F search · o open · Space select · a select visible · e export
           Tab switch panel · 1–6 filters · t theme · ? help · q quit
Exports never overwrite an existing file. All processing stays local.`

function demoArchive(): DiscordArchive {
  const names = ['Maya Chen', 'Weekend plans', 'design-feedback', 'Alex Morgan', 'Old gaming crew', 'general', 'Sam Rivera', 'Book club', 'project-notes', 'Jordan Lee', 'Late night lobby', 'photography']
  const conversations: ConversationSummary[] = names.map((name, i) => ({
    id: `c${1000+i}`, folderPath: `Messages/c${1000+i}`, displayName: name, shortName: name,
    kind: i%3 === 0 ? 'direct' : i%3 === 1 ? 'group' : 'server', serverName: i%3 === 2 ? 'Community' : undefined,
    participants: ['You', name], messageCount: 24+i*173, blankMessageCount: i*2, fileCount: 2, totalBytes: 1024*(i+1), files: [],
    latestSnippets: [], lastActivityAt: i%2 ? '2022-04-16T18:00:00Z' : '2026-09-28T10:00:00Z',
    lastActivityMs: Date.parse(i%2 ? '2022-04-16T18:00:00Z' : '2026-09-28T10:00:00Z'), searchText: `${name} Community You hello planning`
  }))
  return { sourceFile: new File([], 'demo-package.zip'), importedAt: new Date().toISOString(), conversations, totalBlankMessageCount: 132, totalEntries: 26, totalFiles: 26, totalBytes: 79872, indexMap: {} }
}

async function runUI(input?: string, demo = false): Promise<void> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('The dashboard needs an interactive terminal. Use inspect or inactive for scripts.')
  const model = new Dashboard()
  let sourcePath = input ? localPath(input) : ''
  let stopped = false, transcriptToken = 0
  let previousFrame: string | undefined
  let renderTimer: ReturnType<typeof setTimeout> | undefined
  const render = () => {
    if (stopped || renderTimer) return
    renderTimer = setTimeout(() => {
      renderTimer = undefined
      if (stopped) return
      const frame = model.render(process.stdout.columns || 100, process.stdout.rows || 30, !('NO_COLOR' in process.env))
      const update = frameUpdate(previousFrame,frame)
      if (update) process.stdout.write(update)
      previousFrame = frame
    },16)
  }
  const resize = () => { previousFrame = undefined; render() }
  const error = (e: unknown) => { model.status = e instanceof Error ? e.message : String(e); model.error = true }
  const progress = (p: import('./lib/discordArchive.js').ArchiveProgress) => { model.progress = p; render() }
  const transcript = async () => {
    const item = model.current
    if (!item || model.transcriptId === item.id) return
    const token = ++transcriptToken
    model.transcriptId = undefined; model.transcriptScroll = 0
    try {
      const rows = demo ? Array.from({length:18}, (_,i) => ({ id: String(i), author: i%2 ? item.displayName : 'You', content: ['Hey! Great to catch up. How has your week been?', 'Pretty good. Shall we make a plan for Saturday?', 'Yes! I have a few ideas to share.', 'That sounds good — see you then.'][i%4]!, timestamp:'2026-09-28 10:'+String(i).padStart(2,'0'), attachmentCount:0, isBlank:false })) : await loadConversationTranscript(model.archive!.sourceFile,item.id)
      if (token === transcriptToken && !stopped) { model.transcript = rows; model.transcriptId = item.id }
    } catch(e) { if (token === transcriptToken) error(e) }
    render()
  }
  const load = async (path: string) => {
    model.busy = true; model.error = false; render()
    try { const archive = await readArchive(path,progress); model.load(archive); sourcePath = path }
    catch(e) { error(e) }
    finally { model.busy = false; model.progress = undefined; render() }
    await transcript()
  }
  let escapeTimer: ReturnType<typeof setTimeout> | undefined
  let resolveExit: () => void
  const exited = new Promise<void>(r => { resolveExit = r })
  const wasRaw = process.stdin.isRaw
  const cleanup = () => {
    if (stopped) return
    stopped = true; ++transcriptToken
    clearTimeout(escapeTimer); clearTimeout(renderTimer)
    process.stdin.off('data',onData); process.stdout.off('resize',resize)
    process.off('SIGTERM',cleanup); process.off('SIGINT',cleanup); process.off('exit',cleanup)
    process.stdin.setRawMode(wasRaw); process.stdin.pause()
    process.stdout.write('\x1b[?1000l\x1b[?1006l\x1b[?2004l\x1b[?25h\x1b[0m\x1b[?7h\x1b[?1049l')
    resolveExit!()
  }
  const parser = new InputParser(event => {
    const command = model.input(event)
    if (command === 'quit') {
      if (model.busy) { model.status = 'Finish the current operation before exiting.'; return }
      cleanup(); return
    }
    if (command === 'open') {
      demo = false
      try { void load(localPath(model.submitted)) } catch(e) { error(e) }
    }
    if (command === 'transcript') void transcript()
    if (command === 'export' && model.archive) {
      if (demo) { model.status = 'Demo is read-only. Open a real archive to export.' }
      else if (!model.selected.size) { model.status = 'Select conversations with Space or a before exporting.'; model.error = true }
      else {
        const options = {mode: model.exclude ? 'exclude-selected' as const : 'selected-only' as const, stripBlankRows:model.stripBlankRows, slim:true}
        try {
          const output = model.submitted.trim() ? localPath(model.submitted) : defaultOutput(sourcePath,options)
          model.busy = true; model.error = false
          void saveArchive(model.archive,model.selected,options,output,progress).then(size => {
            model.status = `Saved ${(size/1024/1024).toFixed(1)} MB → ${output}`
          }).catch(error).finally(() => { model.busy = false; model.progress = undefined; render() })
        } catch(e) { error(e) }
      }
    }
    render()
  })
  function onData(chunk: Buffer) { parser.feed(chunk); clearTimeout(escapeTimer); escapeTimer = setTimeout(() => parser.flushEscape(),35) }
  process.stdin.setRawMode(true); process.stdin.resume()
  process.stdin.on('data',onData); process.stdout.on('resize',resize)
  process.on('SIGTERM',cleanup); process.on('SIGINT',cleanup); process.on('exit',cleanup)
  process.stdout.write('\x1b[?1049h\x1b[?7l\x1b[?25l\x1b[?1000h\x1b[?1006h\x1b[?2004h')
  try {
    if (demo) { model.load(demoArchive()); model.status = 'DEMO · Fictional conversations · Open a real archive with o'; await transcript() }
    else if (sourcePath) await load(sourcePath)
    render(); await exited
  } finally { cleanup() }
}

async function main() {
  const args = process.argv.slice(2)
  if (args.includes('--help') || args.includes('-h')) { console.log(HELP); return }
  if (args[0] === 'demo') { await runUI(undefined,true); return }
  if (args[0] === 'inspect' || args[0] === 'inactive') {
    const command = args.shift()!
    const yearsArg = args.find(a => a.startsWith('--years='))
    const years = yearsArg ? Number(yearsArg.slice(8)) : 2
    const positions = args.filter(a => !a.startsWith('--'))
    if (args.some(a => a.startsWith('--') && !a.startsWith('--years=')) || !positions[0] || positions.length > (command === 'inspect' ? 1 : 2)) throw new Error(HELP)
    if (!Number.isFinite(years) || years <= 0) throw new Error('--years must be a positive number.')
    const input = localPath(positions[0])
    const archive = await readArchive(input)
    if (command === 'inspect') {
      console.log(JSON.stringify({file:input,conversations:archive.conversations.length,messages:archive.conversations.reduce((n,c)=>n+c.messageCount,0),blankRows:archive.totalBlankMessageCount,uncompressedBytes:archive.totalBytes},null,2)); return
    }
    const cutoff = Date.now()-years*365*86400000
    const ids = new Set(archive.conversations.filter(c => c.lastActivityMs !== undefined && c.lastActivityMs < cutoff).map(c=>c.id))
    if (!ids.size) throw new Error('No inactive conversations found; no export written.')
    const output = positions[1] ? localPath(positions[1]) : input.replace(/\.zip$/i,'')+`-inactive-${years}y.zip`
    const size = await saveArchive(archive,ids,{mode:'selected-only',slim:true},resolve(output))
    console.log(`Exported ${ids.size} conversations · ${(size/1e6).toFixed(2)} MB → ${output}`); return
  }
  if (args.length > 1 || args[0]?.startsWith('-')) throw new Error(HELP)
  await runUI(args[0])
}
main().catch(e => { console.error(e instanceof Error ? e.message : e); process.exitCode = 1 })
