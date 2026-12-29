import { matchesMessage } from './transcript.js'
import { conversationName } from './names.js'
import type { ConversationSummary } from '../lib/discordArchive.js'

const nameOrder = new Intl.Collator(undefined,{sensitivity:'base',numeric:true})
export type Sort = 'recent' | 'oldest' | 'messages' | 'name' | 'name-desc' | 'size' | 'blanks' | 'participants' | 'files'
export const SORTS: Sort[] = ['recent', 'oldest', 'messages', 'name', 'name-desc', 'size', 'blanks', 'participants', 'files']
export const DEFAULT_FILTERS = {
  searchScope: 'anywhere', matchMode: 'contains', activity: 'any',
  direct: 'no', group: 'no', serverKind: 'no', unknown: 'no',
  lastActivityAfter: '', lastActivityBefore: '',
  minMessages: '', maxMessages: '', minParticipants: '', maxParticipants: '', minFiles: '', maxFiles: '',
  hasBlankRows: 'any', hasAttachmentsInPreview: 'any', server: '', selection: 'any',
}
export type AdvancedFilters = typeof DEFAULT_FILTERS
export type FilterKey = keyof AdvancedFilters
export type Field = { key: FilterKey | 'sort' | 'messageSort'; label: string; choices?: string[]; labels?: string[]; hint: string }
const tri = ['any', 'yes', 'no']
export const FIELDS: Field[] = [
  {key:'activity',label:'Activity',choices:['any','active-30d','active-90d','active-1y','inactive-2y','no-timestamp'],labels:['Any activity','Active in 30 days','Active in 90 days','Active in 1 year','Inactive 2 years+','No timestamp'],hint:'Inactive = latest exported message older than 2 years; unknown dates excluded.'},
  {key:'lastActivityBefore',label:'Last activity on/before',hint:'YYYY-MM-DD, inclusive local date. Leave empty to disable.'},
  {key:'lastActivityAfter',label:'Last activity on/after',hint:'YYYY-MM-DD, inclusive local date. Leave empty to disable.'},
  {key:'searchScope',label:'Search scope',choices:['anywhere','name','participants','server','id','messages'],hint:'Controls where the / search query matches. Searches the full message text.'},
  {key:'matchMode',label:'Search match',choices:['contains','all-words','exact'],hint:'Contains, every search word, or an exact field match (same as the old UI).'},
  {key:'direct',label:'Include direct messages',choices:['no','yes'],hint:'Choose multiple kinds. If none are enabled, every kind is included.'},
  {key:'group',label:'Include group chats',choices:['no','yes'],hint:'Choose multiple kinds. If none are enabled, every kind is included.'},
  {key:'serverKind',label:'Include server channels',choices:['no','yes'],hint:'Choose multiple kinds. If none are enabled, every kind is included.'},
  {key:'unknown',label:'Include unclassified chats',choices:['no','yes'],hint:'Choose multiple kinds. If none are enabled, every kind is included.'},
  {key:'server',label:'Server',choices:[],hint:'Choose an exact server name from this archive, or any server.'},
  {key:'minMessages',label:'Minimum messages',hint:'A nonnegative whole number. Leave empty for no lower limit.'},
  {key:'maxMessages',label:'Maximum messages',hint:'A nonnegative whole number. Leave empty for no upper limit.'},
  {key:'minParticipants',label:'Minimum participants',hint:'A nonnegative whole number. Leave empty for no lower limit.'},
  {key:'maxParticipants',label:'Maximum participants',hint:'A nonnegative whole number. Leave empty for no upper limit.'},
  {key:'minFiles',label:'Minimum files',hint:'A nonnegative whole number. Leave empty for no lower limit.'},
  {key:'maxFiles',label:'Maximum files',hint:'A nonnegative whole number. Leave empty for no upper limit.'},
  {key:'hasBlankRows',label:'Has blank message rows',choices:tri,hint:'Require, exclude or ignore conversations containing blank message rows.'},
  {key:'hasAttachmentsInPreview',label:'Has attachments in preview',choices:tri,hint:'Checks latest message snippets only, matching the previous UI.'},
  {key:'selection',label:'Selection',choices:['any','selected','unselected'],hint:'Show all, selected only or unselected only.'},
  {key:'sort',label:'Chat order',choices:SORTS,labels:['Newest activity first','Oldest activity first','Most messages first','Alphabetical A–Z','Alphabetical Z–A','Largest size first','Most blank rows first','Most participants first','Most files first'],hint:'Changes the conversation order in the sidebar.'},
  {key:'messageSort',label:'Message order',choices:['oldest','newest','alphabetical','alphabetical-reverse'],labels:['Oldest messages first','Newest messages first','Message text A–Z','Message text Z–A'],hint:'Changes the messages shown inside each chat; applies to search results too.'},
]
export function validateField(key: FilterKey, input: string): string | undefined {
  const value = input.trim()
  if (!value) return
  if (key.startsWith('min') || key.startsWith('max')) {
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) return 'Enter a nonnegative whole number or leave empty.'
  }
  if (key === 'lastActivityAfter' || key === 'lastActivityBefore') {
    const parsed = new Date(`${value}T00:00:00Z`)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0,10) !== value) return 'Enter a valid date as YYYY-MM-DD or leave empty.'
  }
}
const searchIndex = new WeakMap<ConversationSummary,Map<string,string[]>>()
function searchFields(c:ConversationSummary,scope:string): string[] {
  let index = searchIndex.get(c)
  if (!index) { index = new Map(); searchIndex.set(c,index) }
  let fields = index.get(scope)
  if (!fields) {
    const values = scope === 'name' ? [conversationName(c),c.shortName] : scope === 'participants' ? c.participants : scope === 'server' ? [c.serverName ?? ''] : scope === 'id' ? [c.id,c.folderPath] : [c.searchText]
    fields = values.map(v=>v.trim().toLowerCase()).filter(Boolean); index.set(scope,fields)
  }
  return fields
}
const messageCounts = new WeakMap<ConversationSummary, {contents: string[]; query: string; mode: string; count: number}>()
export function matchingMessageCount(c: ConversationSummary, query: string, mode = 'contains'): number {
  const contents = c.messageContents ?? []
  const normalized = query.trim().toLowerCase()
  const cached = messageCounts.get(c)
  if (cached?.contents === contents && cached.query === normalized && cached.mode === mode) return cached.count
  let count = 0
  for (const content of contents) if (matchesMessage(content, normalized, mode)) count++
  messageCounts.set(c, {contents, query: normalized, mode, count})
  return count
}
export function matchesAdvanced(c: ConversationSummary, f: AdvancedFilters, query: string, selected: Set<string>, now = Date.now()): boolean {
  const kinds = [f.direct === 'yes' ? 'direct' : '', f.group === 'yes' ? 'group' : '', f.serverKind === 'yes' ? 'server' : '', f.unknown === 'yes' ? 'unknown' : ''].filter(Boolean)
  if (kinds.length && !kinds.includes(c.kind)) return false
  if (f.server && c.serverName !== f.server) return false
  if (f.selection === 'selected' && !selected.has(c.id) || f.selection === 'unselected' && selected.has(c.id)) return false
  const last = c.lastActivityMs, day = 86400000
  const activityDays: Record<string,number> = {'active-30d':30,'active-90d':90,'active-1y':365}
  if (f.activity in activityDays && (last === undefined || last < now-activityDays[f.activity]!*day)) return false
  if (f.activity === 'inactive-2y' && (last === undefined || last >= now-730*day)) return false
  if (f.activity === 'no-timestamp' && last !== undefined) return false
  if (f.lastActivityAfter && (last === undefined || last < new Date(`${f.lastActivityAfter}T00:00:00`).getTime())) return false
  if (f.lastActivityBefore && (last === undefined || last > new Date(`${f.lastActivityBefore}T23:59:59.999`).getTime())) return false
  for (const [value, min, max] of [[c.messageCount,f.minMessages,f.maxMessages],[c.participants.length,f.minParticipants,f.maxParticipants],[c.fileCount,f.minFiles,f.maxFiles]] as [number,string,string][]) {
    if (min !== '' && value < Number(min) || max !== '' && value > Number(max)) return false
  }
  for (const [value, mode] of [[c.blankMessageCount > 0,f.hasBlankRows],[c.latestSnippets.some(s=>s.attachmentCount>0),f.hasAttachmentsInPreview]] as [boolean,string][]) {
    if (mode === 'yes' && !value || mode === 'no' && value) return false
  }
  const q = query.trim().toLowerCase()
  if (!q) return true
  if (c.messageContents && (f.searchScope === 'messages' || f.searchScope === 'anywhere')) {
    const count = matchingMessageCount(c,q,f.matchMode)
    if (f.searchScope === 'messages') return count > 0
    if (count > 0) return true
  }
  if (f.matchMode === 'exact' && f.searchScope === 'anywhere') {
    return ['name','participants','server','id'].some(scope => searchFields(c,scope).includes(q))
  }
  const normalized = searchFields(c,f.searchScope)
  if (f.matchMode === 'exact') return normalized.some(v=>v===q)
  const haystack = normalized.join(' ')
  return f.matchMode === 'all-words' ? q.split(/\s+/).every(word=>haystack.includes(word)) : haystack.includes(q)
}
export function compareConversations(a: ConversationSummary,b: ConversationSummary,sort: Sort): number {
  const delta = sort === 'oldest' ? (a.lastActivityMs ?? Infinity)-(b.lastActivityMs ?? Infinity) :
    sort === 'messages' ? b.messageCount-a.messageCount : sort === 'size' ? b.totalBytes-a.totalBytes :
    sort === 'blanks' ? b.blankMessageCount-a.blankMessageCount : sort === 'participants' ? b.participants.length-a.participants.length :
    sort === 'files' ? b.fileCount-a.fileCount : sort === 'name' || sort === 'name-desc' ? 0 : (b.lastActivityMs ?? 0)-(a.lastActivityMs ?? 0)
  return delta || (sort === 'name-desc' ? -1 : 1)*nameOrder.compare(conversationName(a),conversationName(b))
}
