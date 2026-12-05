import { TranscriptViewport, type MessageSort } from './transcript.js'
import { conversationName, conversationBadge } from './names.js'
import { COMMANDS } from './commands.js'
import { DEFAULT_FILTERS, FIELDS, matchingMessageCount, matchesAdvanced, compareConversations, validateField, type Sort, type Field } from './filters.js'
import { Canvas, THEMES, clean, pad, wrap } from './canvas.js'
import type { InputEvent } from './input.js'
import type { DiscordArchive, ConversationSummary, ArchiveProgress, TranscriptEntry } from '../lib/discordArchive.js'

type Filter = 'all' | 'direct' | 'group' | 'server' | 'inactive' | 'selected'
export type Command = 'quit' | 'open' | 'export' | 'transcript'
type Hit = { x: number; y: number; w: number; h: number; key: string }
const promptSegmenter = new Intl.Segmenter('en', { granularity: 'grapheme' })
const filters: Filter[] = ['all', 'direct', 'group', 'server', 'inactive', 'selected']
class Selection extends Set<string> {
  revision = 0
  override add(id:string): this { if (!this.has(id)) { super.add(id); this.revision++ } return this }
  override delete(id:string): boolean { const removed = super.delete(id); if (removed) this.revision++; return removed }
  override clear(): void { if (this.size) { super.clear(); this.revision++ } }
}
export class Dashboard {
  archive?: DiscordArchive
  theme: 'dark' | 'light' = 'dark'
  filter: Filter = 'all'
  query = ''
  selected = new Selection()
  cursor = 0
  transcript: TranscriptEntry[] = []
  transcriptId?: string
  transcriptScroll = 0
  focus: 'chats' | 'transcript' = 'chats'
  sort: Sort = 'recent'
  messageSort: MessageSort = 'oldest'
  advanced = { ...DEFAULT_FILTERS }
  filtersOpen = false
  filterCursor = 0
  filterPicking = false
  pickerCursor = 0
  private filterPage = 10
  fieldError = ''
  prompt?: 'open' | 'export' | 'search' | 'filter' | 'command'
  commandCursor = 0
  value = ''
  submitted = ''
  help = false
  busy = false
  stripBlankRows = false
  exclude = false
  progress?: ArchiveProgress
  status = 'Open a Discord package.zip to begin. Everything stays on this device.'
  error = false
  private hits: Hit[] = []
  private pageSize = 10
  private transcriptPage = 10
  private split = 45
  private viewport = new TranscriptViewport()
  private listSource?: ConversationSummary[]
  private listKey = ''
  private listCache: ConversationSummary[] = []
  private searchBefore = ''
  sidebarOffset = 0
  private contentTop = 7
  private contentBottom = 22
  get filtered(): ConversationSummary[] {
    const source = this.archive?.conversations
    if (!source) return []
    const now = Date.now()
    const selection = this.filter === 'selected' || this.advanced.selection !== 'any' ? this.selected.revision : 0
    const key = JSON.stringify([this.filter,this.query,this.sort,this.advanced,selection,Math.floor(now/60000)])
    if (source === this.listSource && key === this.listKey) return this.listCache
    this.listSource = source; this.listKey = key
    const cutoff = now - 2 * 365 * 86400000
    this.sidebarOffset = 0
    this.listCache = source.filter(c =>
      (this.filter === 'all' || this.filter === c.kind || this.filter === 'selected' && this.selected.has(c.id) ||
        this.filter === 'inactive' && c.lastActivityMs !== undefined && c.lastActivityMs < cutoff) &&
      matchesAdvanced(c, this.advanced, this.query, this.selected,now)
    ).sort((a, b) => compareConversations(a, b, this.sort))
    return this.listCache
  }
  get current(): ConversationSummary | undefined { return this.filtered[this.cursor] }
  load(archive: DiscordArchive): void {
    this.archive = archive; this.selected.clear(); this.cursor = 0; this.query = ''; this.filter = 'all'; this.advanced = {...DEFAULT_FILTERS}; this.sort = 'recent'; this.messageSort = 'oldest'
    this.transcript = []; this.transcriptId = undefined; this.transcriptScroll = 0
    this.status = `Loaded ${archive.conversations.length} conversations from ${archive.sourceFile.name}`; this.error = false
  }
  get activeFilterCount(): number {
    return Object.entries(this.advanced).filter(([key,value]) => value !== DEFAULT_FILTERS[key as keyof typeof DEFAULT_FILTERS]).length + Number(!!this.query) + Number(this.filter !== 'all')
  }
  resetFilters(): void {
    this.advanced = {...DEFAULT_FILTERS}; this.query = ''; this.filter = 'all'; this.sort = 'recent'; this.messageSort = 'oldest'; this.cursor = 0
  }
  private fieldChoices(field: Field): string[] | undefined {
    return field.key === 'server' ? ['', ...new Set(this.archive?.conversations.map(c=>c.serverName).filter((v): v is string => !!v) ?? [])].sort() : field.choices
  }
  private fieldValue(field: Field): string { return field.key === 'sort' ? this.sort : field.key === 'messageSort' ? this.messageSort : this.advanced[field.key] }
  private changeField(direction: number): Command | undefined {
    const field = FIELDS[this.filterCursor]!, choices = this.fieldChoices(field)
    if (!choices) { this.prompt = 'filter'; this.value = this.fieldValue(field); this.fieldError = ''; return }
    const next = choices[(Math.max(0,choices.indexOf(this.fieldValue(field)))+direction+choices.length)%choices.length]!
    if (field.key === 'sort') this.sort = next as Sort
    else if (field.key === 'messageSort') { this.messageSort = next as MessageSort; this.transcriptScroll = 0 }
    else {
      this.advanced[field.key] = next
      if (['activity','direct','group','serverKind','unknown','selection'].includes(field.key)) this.filter = 'all'
    }
    this.cursor = 0; return 'transcript'
  }
  get commandMatches() {
    const query = this.value.replace(/^\//,'').split(/\s/)[0]!.toLowerCase()
    return COMMANDS.filter(command => command.name.startsWith(query))
  }
  private runCommand(): Command | undefined {
    const [, name, argument = ''] = /^(\S+)(?:\s+([\s\S]*))?$/.exec(this.value.replace(/^\//,'').trim()) ?? []
    const entry = COMMANDS.find(command=>command.name===name) ?? this.commandMatches[this.commandCursor]
    if (!entry) { this.status = 'Unknown command. Type / to see commands.'; this.error = true; return }
    this.prompt = undefined
    if (entry.name === 'search' && argument) { this.query = argument; this.cursor = 0; return 'transcript' }
    if ((entry.name === 'open' || entry.name === 'export') && argument) {
      if (entry.name === 'export' && !this.archive) { this.status = 'Open an archive before exporting.'; this.error = true; return }
      this.submitted = argument; return entry.name
    }
    return this.input({type:'key',key:entry.key})
  }
  input(event: InputEvent): Command | undefined {
    if (event.type === 'key' && event.key === 'ctrl-c') return 'quit'
    if (this.busy) return
    if (event.type === 'paste') {
      if (this.prompt) { this.value += clean(event.text); if (this.prompt === 'search') { this.query = this.value; this.cursor = 0; return 'transcript' } }
      return
    }
    if (event.type === 'mouse') {
      if (this.prompt === 'command' && event.action === 'click') {
        const hit = [...this.hits].reverse().find(h=>event.x>=h.x && event.x<h.x+h.w && event.y>=h.y && event.y<h.y+h.h)
        if (hit?.key.startsWith('command:')) { this.commandCursor = Number(hit.key.slice(8)); this.value = '/'+this.commandMatches[this.commandCursor]!.name; return this.runCommand() }
      }
      if (this.help || this.prompt) return
      if (this.filterPicking) {
        const hit = [...this.hits].reverse().find(h=>event.x>=h.x && event.x<h.x+h.w && event.y>=h.y && event.y<h.y+h.h)
        if (event.action === 'click' && hit?.key.startsWith('choice:')) { this.pickerCursor = Number(hit.key.slice(7)); return this.input({type:'key',key:'enter'}) }
        if (event.action !== 'click') return this.input({type:'key',key:event.action === 'down' ? 'down' : 'up'})
        return
      }
      if (this.filtersOpen) {
        if (event.action !== 'click') { this.filterCursor = Math.max(0, Math.min(FIELDS.length-1,this.filterCursor + (event.action === 'down' ? 1 : -1))); return }
        const hit = [...this.hits].reverse().find(h => event.x >= h.x && event.x < h.x+h.w && event.y >= h.y && event.y < h.y+h.h)
        if (hit?.key.startsWith('field:')) { this.filterCursor = Number(hit.key.slice(6)); return this.input({type:'key',key:'enter'}) }
        if (hit?.key === 'f' || hit?.key === 'r') return this.input({type:'key',key:hit.key})
        return
      }
      if (event.action !== 'click') {
        if (event.y < this.contentTop || event.y >= this.contentBottom) return
        if (event.x > this.split) this.transcriptScroll = Math.max(0,this.transcriptScroll+(event.action === 'down' ? 2 : -2))
        else {
          const list = this.filtered
          this.sidebarOffset = Math.max(0,Math.min(Math.max(0,list.length-this.pageSize),this.sidebarOffset+(event.action === 'down' ? 1 : -1)))
          this.cursor = Math.max(this.sidebarOffset,Math.min(this.cursor,this.sidebarOffset+this.pageSize-1))
        }
        return 'transcript'
      }
      const hit = this.hits.find(h => event.x >= h.x && event.x < h.x+h.w && event.y >= h.y && event.y < h.y+h.h)
      if (!hit) return
      if (hit.key.startsWith('row:')) { this.cursor = Number(hit.key.slice(4)); this.focus = 'chats'; return 'transcript' }
      return this.input({ type: 'key', key: hit.key })
    }
    const key = event.key
    if (this.prompt) {
      if (key === 'escape') { const search = this.prompt === 'search'; this.prompt = undefined; if (search) { this.query = this.searchBefore; this.cursor = 0; return 'transcript' } return }
      if (this.prompt === 'command') {
        if (key === 'down' || key === 'up') { this.commandCursor = Math.max(0,Math.min(this.commandMatches.length-1,this.commandCursor+(key === 'down' ? 1 : -1))); return }
        if (key === 'tab') { const entry = this.commandMatches[this.commandCursor]; if (entry) this.value = '/'+entry.name+' '; return }
        if (key === 'enter') return this.runCommand()
        this.commandCursor = 0
      }
      if (key === 'backspace') this.value = Array.from(promptSegmenter.segment(this.value), item => item.segment).slice(0, -1).join('')
      else if (key === 'enter') {
        const prompt = this.prompt
        if (prompt === 'filter') {
          const field = FIELDS[this.filterCursor]!
          if (field.key === 'sort' || field.key === 'messageSort') return
          const error = validateField(field.key,this.value)
          if (error) { this.fieldError = error; return }
          this.advanced[field.key] = this.value.trim(); this.prompt = undefined; this.cursor = 0; return 'transcript'
        }
        this.prompt = undefined
        if (prompt === 'search') { this.query = this.value; this.cursor = 0; return 'transcript' }
        this.submitted = this.value; return prompt === 'open' || prompt === 'export' ? prompt : undefined
      } else if (Array.from(key).length === 1 && key >= ' ') this.value += key
      if (this.prompt === 'search') { this.query = this.value; this.cursor = 0; return 'transcript' }
      return
    }
    if (this.help) { if (key === '?' || key === 'escape' || key === 'enter') this.help = false; return }
    if (this.filterPicking) {
      const choices = this.fieldChoices(FIELDS[this.filterCursor]!)!
      if (key === 'escape') { this.filterPicking = false; return }
      if (key === 'up' || key === 'k') this.pickerCursor = Math.max(0,this.pickerCursor-1)
      if (key === 'down' || key === 'j') this.pickerCursor = Math.min(choices.length-1,this.pickerCursor+1)
      if (key === 'home') this.pickerCursor = 0
      if (key === 'end') this.pickerCursor = choices.length-1
      if (key === 'enter') {
        const field = FIELDS[this.filterCursor]!, value = choices[this.pickerCursor]!
        if (field.key === 'sort') this.sort = value as Sort
        else if (field.key === 'messageSort') { this.messageSort = value as MessageSort; this.transcriptScroll = 0 }
        else this.advanced[field.key] = value
        if (['activity','direct','group','serverKind','unknown','selection'].includes(field.key)) this.filter = 'all'
        this.cursor = 0; this.filterPicking = false; return 'transcript'
      }
      return
    }
    if (this.filtersOpen) {
      if (key === 'escape' || key === 'f') { this.filtersOpen = false; return }
      if (key === 'r') { this.resetFilters(); return 'transcript' }
      if (key === 'down' || key === 'j' || key === 'tab') this.filterCursor = Math.min(FIELDS.length-1,this.filterCursor+1)
      if (key === 'up' || key === 'k' || key === 'backtab') this.filterCursor = Math.max(0,this.filterCursor-1)
      if (key === 'pagedown') this.filterCursor = Math.min(FIELDS.length-1,this.filterCursor+this.filterPage)
      if (key === 'pageup') this.filterCursor = Math.max(0,this.filterCursor-this.filterPage)
      if (key === 'home') this.filterCursor = 0
      if (key === 'end') this.filterCursor = FIELDS.length-1
      if (key === 'enter') {
        const choices = this.fieldChoices(FIELDS[this.filterCursor]!)
        if (choices) { this.filterPicking = true; this.pickerCursor = Math.max(0,choices.indexOf(this.fieldValue(FIELDS[this.filterCursor]!))); return }
        return this.changeField(1)
      }
      if (key === 'right' || key === ' ') return this.changeField(1)
      if (key === 'left') return this.changeField(-1)
      return
    }
    if (key === 'f') { this.filtersOpen = true; return }
    if (key === 'r') { this.resetFilters(); return 'transcript' }
    if (key === 'q') return 'quit'
    if (key === '?') this.help = true
    if (key === 't') this.theme = this.theme === 'dark' ? 'light' : 'dark'
    if (key === 'o') { this.prompt = 'open'; this.value = '' }
    if (key === '/') { this.prompt = 'command'; this.value = '/'; this.commandCursor = 0 }
    if (key === 'ctrl-f') { this.prompt = 'search'; this.value = this.query; this.searchBefore = this.query }
    if (key === 'escape') { this.query = ''; this.cursor = 0; return 'transcript' }
    if (key === 'e' && this.archive) { this.prompt = 'export'; this.value = ''; }
    if (key === 'b') this.stripBlankRows = !this.stripBlankRows
    if (key === 'x') this.exclude = !this.exclude
    if (key === 's' || key === 'm') {
      this.filtersOpen = true; this.filterCursor = FIELDS.findIndex(field=>field.key === (key === 's' ? 'sort' : 'messageSort'))
      this.filterPicking = true; this.pickerCursor = this.fieldChoices(FIELDS[this.filterCursor]!)!.indexOf(this.fieldValue(FIELDS[this.filterCursor]!)); return
    }
    if (/^[1-6]$/.test(key)) { this.filter = filters[Number(key)-1]!; this.advanced.activity = 'any'; this.advanced.selection = 'any'; this.advanced.direct = this.advanced.group = this.advanced.serverKind = this.advanced.unknown = 'no'; this.cursor = 0; return 'transcript' }
    if (key === 'tab' || key === 'backtab') this.focus = this.focus === 'chats' ? 'transcript' : 'chats'
    if (key === ' ' && this.current) { const id = this.current.id; if (this.selected.has(id)) this.selected.delete(id); else this.selected.add(id); this.cursor = Math.min(this.cursor, Math.max(0, this.filtered.length-1)); return 'transcript' }
    if (key === 'a') for (const c of this.filtered) this.selected.add(c.id)
    if (key === 'n') this.selected.clear()
    const step = key === 'down' || key === 'j' ? 1 : key === 'up' || key === 'k' ? -1 : key === 'pagedown' ? (this.focus === 'chats' ? this.pageSize : this.transcriptPage) : key === 'pageup' ? -(this.focus === 'chats' ? this.pageSize : this.transcriptPage) : 0
    if (this.focus === 'transcript') {
      this.transcriptScroll = Math.max(0, key === 'home' ? 0 : key === 'end' ? Number.MAX_SAFE_INTEGER : this.transcriptScroll + step)
    } else {
      this.cursor = Math.max(0, Math.min(this.filtered.length-1, key === 'home' ? 0 : key === 'end' ? this.filtered.length-1 : this.cursor+step))
    }
    if (step || key === 'home' || key === 'end' || key === 'enter') return 'transcript'
  }
  render(width: number, height: number, color = true): string {
    width = Math.max(1,width); height = Math.max(1,height)
    const theme = THEMES[this.theme], c = new Canvas(width,height,theme.base)
    this.hits = []
    if (width < 72 || height < 22) {
      c.text(2,2,'discord archive',theme.panel)
      c.text(2,4,'Resize terminal to at least 72 × 22.',theme.muted)
      c.text(2,6,'q quit · Ctrl+C exit',theme.muted)
      return c.render(color)
    }
    const list = this.filtered, count = this.archive?.conversations.length ?? 0
    this.cursor = Math.max(0,Math.min(this.cursor,list.length-1))
    const title = this.archive?.sourceFile.name.replaceAll('\\','/').split('/').at(-1) ?? 'discord archive'
    c.text(2,1,title,theme.panel,width-25)
    c.text(width-22,1,`${this.selected.size} selected · local`,theme.muted,20)
    c.text(2,2,`${list.length} / ${count} chats · ${this.advanced.activity === 'any' ? this.filter : this.advanced.activity}${this.query ? ` · search: ${this.query}` : ''} · ${this.activeFilterCount} filters`,theme.muted,width-4)
    this.hits.push({x:2,y:2,w:width-4,h:1,key:'f'})
    let x = 2
    filters.forEach((filter,i)=>{
      const active = filter === 'inactive' ? this.filter === 'inactive' || this.advanced.activity === 'inactive-2y' : this.filter === filter && !(filter === 'all' && this.advanced.activity !== 'any')
      const label = `${i+1} ${filter === 'direct' ? 'DM' : filter}`
      c.text(x,4,label,active ? theme.accent : theme.muted,label.length)
      this.hits.push({x,y:4,w:label.length,h:1,key:String(i+1)})
      x += label.length+2
    })
    const left = Math.min(34,Math.floor(width*.34)), tx = left+4, tw = width-tx-3
    this.split = left+1
    const top = 7, bottom = height-8
    this.contentTop = top; this.contentBottom = bottom
    c.text(2,6,'Conversations',this.focus==='chats' ? theme.panel : theme.muted,left-2)
    c.text(left+1,6,'│',theme.border,1)
    for (let y = 7; y < bottom; y++) c.text(left+1,y,'│',theme.border,1)
    this.pageSize = Math.max(1,Math.floor((bottom-top)/2))
    this.sidebarOffset = Math.max(0,Math.min(this.sidebarOffset,Math.max(0,list.length-this.pageSize)))
    if (this.cursor < this.sidebarOffset) this.sidebarOffset = this.cursor
    if (this.cursor >= this.sidebarOffset+this.pageSize) this.sidebarOffset = this.cursor-this.pageSize+1
    const offset = this.sidebarOffset
    list.slice(offset,offset+this.pageSize).forEach((item,i)=>{
      const y = top+i*2, selected = offset+i === this.cursor, style = selected ? theme.selected : theme.panel
      c.fill(1,y,left-1,2,style)
      c.text(2,y,`${selected ? '›' : ' '} ${this.selected.has(item.id) ? '✓ ' : ''}${conversationBadge(item.kind)} │ ${conversationName(item)}`,style,left-3)
      const messageSearch = this.query.trim() && ['anywhere','messages'].includes(this.advanced.searchScope)
      const countLabel = messageSearch ? `${matchingMessageCount(item,this.query,this.advanced.matchMode).toLocaleString()} found` : `${item.messageCount.toLocaleString()} msgs`
      c.text(4,y+1,`${countLabel} · ${item.lastActivityAt?.slice(0,10) ?? 'no date'}`,{...theme.muted,bg:style.bg},left-5)
      this.hits.push({x:1,y,w:left-1,h:2,key:`row:${offset+i}`})
    })
    if (!list.length) c.text(2,top,this.archive ? 'No matching chats' : 'Open an archive with o',theme.muted,left-3)
    const item = this.current
    this.transcriptPage = Math.max(1,bottom-top-3)
    if (item) {
      c.text(tx,6,`${conversationBadge(item.kind)} │ ${conversationName(item)}`,{...theme.panel,bold:true},tw)
      c.text(tx,7,`${item.kind} · ${item.messageCount.toLocaleString()} messages · ${item.id}`,theme.muted,tw)
      if (this.transcriptId !== item.id) c.text(tx,top+2,'Loading transcript…',theme.muted,tw)
      else if (!this.transcript.length) c.text(tx,top+2,'No exported messages.',theme.muted,tw)
      else {
        const messageQuery = this.advanced.searchScope === 'anywhere' || this.advanced.searchScope === 'messages' ? this.query : ''
        const page = this.viewport.page(this.transcript,tw,this.transcriptScroll,this.transcriptPage,messageQuery,this.advanced.matchMode,this.messageSort)
        this.transcriptScroll = page.offset
        if (messageQuery.trim()) {
          c.fill(tx,7,tw,1,theme.panel)
          c.text(tx,7,`${this.viewport.matchingMessageCount} matching messages / ${this.transcript.length}`,theme.muted,tw)
          if (!page.lines.length) c.text(tx,top+2,'No messages match this search.',theme.muted,tw)
        }
        page.lines.forEach((line,i)=>c.text(tx,top+2+i,line.text,line.meta ? theme.muted : theme.panel,tw))
      }
    } else if (!this.archive) {
      c.text(tx,8,'Discord archive workbench',{...theme.panel,bold:true},tw)
      c.text(tx,10,'Browse your history. Keep what matters.',theme.muted,tw)
      c.text(tx,13,'❯ /open ~/Downloads/package.zip',theme.accent,tw)
      c.text(tx,15,'Everything stays on this device.',theme.muted,tw)
    } else {
      c.text(tx,8,'No conversations match these filters.',theme.panel,tw)
      c.text(tx,10,'f edit filters · r reset',theme.muted,tw)
    }
    const status = this.busy && this.progress ? `${this.progress.phase} · ${this.progress.current}/${this.progress.total}` : this.status
    c.text(2,height-7,status,this.error ? theme.bad : theme.muted,width-4)
    const exportMode = `${this.exclude ? 'exclude' : 'keep'} ${this.selected.size} selected · ${this.stripBlankRows ? 'strip' : 'keep'} blank rows`
    const promptTitle = this.prompt === 'open' ? 'Open archive · path to package.zip' : this.prompt === 'export' ? `Export · ${exportMode}` : this.prompt === 'search' ? `Search · ${this.advanced.searchScope}` : 'Command'
    c.fill(1,height-5,width-2,3,theme.selected)
    if (this.prompt && this.prompt !== 'filter') {
      c.text(3,height-5,promptTitle,{...theme.muted,bg:theme.selected.bg},width-6)
      c.text(3,height-4,`❯ ${this.value}▏`,theme.selected,width-6)
    } else {
      c.text(3,height-4,'❯ Type / for commands',{...theme.muted,bg:theme.selected.bg},width-6)
    }
    c.text(2,height-1,this.prompt ? 'Enter submit · Esc cancel' : 'f filters · s chat order · m message order · Ctrl+F search · ? help',theme.muted,width-4)
    if (this.prompt === 'command') {
      const entries = this.commandMatches
      const visible = Math.min(7,entries.length), start = Math.max(0,this.commandCursor-visible+1)
      const py = height-7-visible
      c.fill(1,py,width-2,visible+1,theme.panel)
      entries.slice(start,start+visible).forEach((entry,i)=>{
        const style = i+start===this.commandCursor ? theme.selected : theme.panel
        c.fill(1,py+i,width-2,1,style)
        c.text(3,py+i,`${i+start===this.commandCursor ? '›' : ' '} ${pad('/'+entry.name,16)} ${entry.description}`,style,width-6)
        this.hits.push({x:1,y:py+i,w:width-2,h:1,key:`command:${start+i}`})
      })
      if (!entries.length) c.text(3,py,'No matching commands',theme.muted,width-6)
      c.text(2,height-1,'↑↓ choose · Tab complete · Enter run · Esc cancel',theme.muted,width-4)
    }
    if (this.filtersOpen || this.help || this.prompt === 'filter') {
      c.dim({...theme.muted,fg:this.theme === 'dark' ? '#414141' : '#bcbcbc'})
      this.hits = []
    }
    if (this.filtersOpen && !this.filterPicking && this.prompt !== 'filter') {
      const w = Math.min(width-8,82), h = Math.min(height-6,28), px = Math.floor((width-w)/2), py = Math.floor((height-h)/2)
      c.box(px,py,w,h,`Filters · ${this.filterCursor+1}/${FIELDS.length}`,theme)
      c.text(px+w-4,py,'×',theme.muted,1)
      this.hits.push({x:px+w-5,y:py,w:3,h:1,key:'f'})
      c.text(px+3,py+2,`${list.length} matching chats · changes apply immediately`,theme.muted,w-6)
      this.filterPage = h-9
      const offset = Math.max(0,this.filterCursor-this.filterPage+1)
      FIELDS.slice(offset,offset+this.filterPage).forEach((field,i)=>{
        const value = this.fieldValue(field), choices = this.fieldChoices(field)
        const display = field.labels?.[choices?.indexOf(value) ?? -1] ?? (value || (field.key==='server' ? 'Any server' : 'No limit'))
        const style = offset+i===this.filterCursor ? theme.selected : theme.panel, y = py+4+i
        c.fill(px+2,y,w-4,1,style)
        c.text(px+3,y,`${offset+i===this.filterCursor ? '›' : ' '} ${pad(field.label,29)} ${display}`,style,w-6)
        this.hits.push({x:px+2,y,w:w-4,h:1,key:`field:${offset+i}`})
      })
      wrap(FIELDS[this.filterCursor]!.hint,w-6).slice(0,2).forEach((line,i)=>c.text(px+3,py+h-4+i,line,theme.muted,w-6))
      c.text(px+3,py+h-2,'↑↓ navigate · Enter choose/edit · r reset · Esc close',theme.muted,w-6)
    }
    if (this.filterPicking) {
      const field = FIELDS[this.filterCursor]!, choices = this.fieldChoices(field)!
      const w = Math.min(width-8,82), h = Math.min(height-6,28), px = Math.floor((width-w)/2), py = Math.floor((height-h)/2)
      c.box(px,py,w,h,`Filters › ${field.label}`,theme)
      this.hits = []
      const page = h-7, offset = Math.max(0,this.pickerCursor-page+1)
      choices.slice(offset,offset+page).forEach((choice,i)=>{
        const index = offset+i, style = index === this.pickerCursor ? theme.selected : theme.panel, y = py+2+i
        c.fill(px+2,y,w-4,1,style)
        c.text(px+3,y,`${index===this.pickerCursor ? '›' : ' '} ${field.labels?.[index] ?? (choice || 'Any server')}${choice===this.fieldValue(field) ? '  ✓' : ''}`,style,w-6)
        this.hits.push({x:px+2,y,w:w-4,h:1,key:`choice:${index}`})
      })
      wrap(field.hint,w-6).slice(0,2).forEach((line,i)=>c.text(px+3,py+h-4+i,line,theme.muted,w-6))
      c.text(px+3,py+h-2,'↑↓ navigate · Enter select · Esc back',theme.muted,w-6)
    }
    if (this.prompt === 'filter' || this.help) {
      const w = Math.min(width-8,82), h = this.help ? 18 : Math.min(height-6,28), px = Math.floor((width-w)/2), py = Math.floor((height-h)/2)
      c.box(px,py,w,h,this.help ? 'Shortcuts' : `Filters › ${FIELDS[this.filterCursor]!.label}`,theme)
      const lines = this.help ? [
        '/             Open the command palette',
        'Ctrl+F        Search conversations',
        'f / r         All filters / reset filters',
        '↑↓ / j k      Navigate focused panel',
        'Tab           Switch conversations / transcript',
        '1–6           Quick filters; 5 = inactive two years+',
        'Space / a / n Toggle / select visible / clear selection',
        'e             Export selected chats',
        'x / b         Keep or exclude selected / strip blank rows',
        's / m         Choose chat / message order',
        't / o         Switch theme / open another archive',
        'q             Quit',
        '',
        'Exports create a new file and never overwrite an archive.',
      ] : [...wrap(FIELDS[this.filterCursor]!.hint,w-6).slice(0,2),'',`❯ ${this.value}▏`,this.fieldError,'Enter save · Esc back']
      lines.forEach((line,i)=>c.text(px+3,py+2+i,line,this.fieldError && line===this.fieldError ? theme.bad : theme.panel,w-6))
    }
    return c.render(color)
  }
}
