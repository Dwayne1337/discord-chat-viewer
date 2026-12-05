import type { TranscriptEntry } from '../lib/discordArchive.js'
import { wrap } from './canvas.js'
const textOrder = new Intl.Collator(undefined,{sensitivity:'base',numeric:true})
export type MessageSort = 'oldest' | 'newest' | 'alphabetical' | 'alphabetical-reverse'
export type TranscriptLine = {text:string; meta:boolean}
/** Build only the lines reached by the viewport; reuse them on subsequent frames. */
export class TranscriptViewport {
  private source?: TranscriptEntry[]
  private width = 0
  private query = ''
  private mode = 'contains'
  private order: MessageSort = 'oldest'
  private messages: TranscriptEntry[] = []
  get matchingMessageCount(): number { return this.messages.length }
  private next = 0
  private lines: TranscriptLine[] = []
  get messagesLaidOut(): number { return this.next }
  page(source: TranscriptEntry[],width: number,offset: number,size: number,query = '',mode = 'contains',order: MessageSort = 'oldest'): {lines: TranscriptLine[];offset:number} {
    const normalized = query.trim().toLowerCase()
    const sourceChanged = this.source !== source
    const searchChanged = this.query !== normalized || this.mode !== mode || this.order !== order
    if (sourceChanged || searchChanged) {
      this.messages = normalized ? source.filter(message=>matchesMessage(message.content,normalized,mode)) : source
      {
        this.messages = [...this.messages].sort((a,b)=>{
          if (order === 'alphabetical' || order === 'alphabetical-reverse') return (order === 'alphabetical' ? 1 : -1)*textOrder.compare(a.content,b.content)
          const left = a.timestampMs ?? (a.timestamp ? Date.parse(a.timestamp) : NaN)
          const right = b.timestampMs ?? (b.timestamp ? Date.parse(b.timestamp) : NaN)
          if (!Number.isFinite(left)) return Number.isFinite(right) ? 1 : 0
          if (!Number.isFinite(right)) return -1
          return order === 'newest' ? right-left : left-right
        })
      }
      this.order = order
      this.source = source; this.query = normalized; this.mode = mode
      offset = 0
    }
    if (sourceChanged || searchChanged || this.width !== width) { this.width = width; this.next = 0; this.lines = [] }
    const target = offset === Number.MAX_SAFE_INTEGER ? Infinity : offset+size
    while (this.next < this.messages.length && this.lines.length < target) {
      const message = this.messages[this.next++]!
      this.lines.push({text:`${message.author}  ·  ${message.timestamp ?? 'Unknown date'}`,meta:true})
      const content = message.content || (message.attachmentCount ? `[${message.attachmentCount} attachments]` : '[blank message]')
      for (const paragraph of content.split(/\r?\n/)) {
        for (const text of paragraph ? wrap(paragraph,width) : ['']) this.lines.push({text,meta:false})
      }
      this.lines.push({text:'',meta:false})
    }
    offset = Math.max(0,Math.min(offset,Math.max(0,this.lines.length-size)))
    return {lines:this.lines.slice(offset,offset+size),offset}
  }
}

/** Content matching deliberately excludes authors, timestamps and chat metadata. */
export function matchesMessage(content:string,query:string,mode = 'contains'): boolean {
  const text = content.toLowerCase(), needle = query.trim().toLowerCase()
  if (!needle) return true
  if (mode === 'all-words') return needle.split(/\s+/).every(word=>text.includes(word))
  if (mode === 'exact') return text.trim() === needle
  return text.includes(needle)
}

type Request = {file:File; id:string; done:(rows:TranscriptEntry[])=>void; fail:(error:unknown)=>void}
/** Debounce navigation, serialize ZIP reads, and retain a bounded cache of recent chats. */
export class TranscriptLoader {
  private desired?: Request
  private cancelTimer?: () => void
  private running = false
  private disposed = false
  private cache = new Map<string,TranscriptEntry[]>()
  private file?: File
  constructor(private readonly load:(file:File,id:string)=>Promise<TranscriptEntry[]>,private readonly delay = 100, private readonly scheduleTimer = (run:()=>void,delay:number): (()=>void) => { const timer = setTimeout(run,delay); return ()=>clearTimeout(timer) }) {}
  request(file:File,id:string,done:Request['done'],fail:Request['fail']): void {
    if (this.disposed) return
    if (file !== this.file) { this.file = file; this.cache.clear() }
    this.desired = {file,id,done,fail}
    this.cancelTimer?.()
    const cached = this.cache.get(id)
    if (cached) { this.cache.delete(id); this.cache.set(id,cached); done(cached); return }
    if (!this.running) this.schedule()
  }
  cancel(): void { this.desired = undefined; this.cancelTimer?.() }
  dispose(): void { this.cancel(); this.disposed = true; this.cache.clear() }
  private schedule(): void { this.cancelTimer = this.scheduleTimer(()=>void this.run(),this.delay) }
  private async run(): Promise<void> {
    const request = this.desired
    if (!request || this.disposed) return
    this.running = true
    try {
      const rows = await this.load(request.file,request.id)
      if (!this.disposed && this.file === request.file) {
        this.cache.set(request.id,rows)
        let count = [...this.cache.values()].reduce((n,rows)=>n+rows.length,0)
        while (this.cache.size > 6 || count > 40000) {
          const id = this.cache.keys().next().value!
          count -= this.cache.get(id)!.length; this.cache.delete(id)
        }
      }
      if (!this.disposed && this.desired?.file === request.file && this.desired.id === request.id) this.desired.done(rows)
    } catch(error) {
      if (!this.disposed && this.desired?.file === request.file && this.desired.id === request.id) this.desired.fail(error)
    } finally {
      this.running = false
      if (!this.disposed && this.desired && (this.desired.file !== request.file || this.desired.id !== request.id) && !this.cache.has(this.desired.id)) this.schedule()
    }
  }
}
