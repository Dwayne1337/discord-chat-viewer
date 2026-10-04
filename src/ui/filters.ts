import type { ConversationSummary } from '../lib/discordArchive.js'

export type Sort = 'recent' | 'oldest' | 'messages' | 'name' | 'size' | 'blanks' | 'participants' | 'files'
export const SORTS: Sort[] = ['recent', 'oldest', 'messages', 'name', 'size', 'blanks', 'participants', 'files']
export const DEFAULT_FILTERS = {
  searchScope: 'anywhere', matchMode: 'contains', activity: 'any',
  direct: 'no', group: 'no', serverKind: 'no', unknown: 'no',
  lastActivityAfter: '', lastActivityBefore: '',
  minMessages: '', maxMessages: '', minParticipants: '', maxParticipants: '', minFiles: '', maxFiles: '',
  hasBlankRows: 'any', hasAttachmentsInPreview: 'any', server: '', selection: 'any',
}
export type AdvancedFilters = typeof DEFAULT_FILTERS
export type FilterKey = keyof AdvancedFilters
export type Field = { key: FilterKey | 'sort'; label: string; choices?: string[]; labels?: string[]; hint: string }
const tri = ['any', 'yes', 'no']
export const FIELDS: Field[] = [
  {key:'activity',label:'Activity',choices:['any','active-30d','active-90d','active-1y','inactive-2y','no-timestamp'],labels:['Any activity','Active in 30 days','Active in 90 days','Active in 1 year','Inactive 2 years+','No timestamp'],hint:'Inactive = latest exported message older than 2 years; unknown dates excluded.'},
  {key:'lastActivityBefore',label:'Last activity on/before',hint:'YYYY-MM-DD, inclusive local date. Leave empty to disable.'},
  {key:'lastActivityAfter',label:'Last activity on/after',hint:'YYYY-MM-DD, inclusive local date. Leave empty to disable.'},
  {key:'searchScope',label:'Search scope',choices:['anywhere','name','participants','server','id','messages'],hint:'Controls where the / search query matches. Message index is capped at 30k chars.'},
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
  {key:'sort',label:'Sort by',choices:SORTS,hint:'Recent/oldest activity, message count, name, size, blanks, participants or files.'},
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
  const fields = f.searchScope === 'name' ? [c.displayName,c.shortName] : f.searchScope === 'participants' ? c.participants : f.searchScope === 'server' ? [c.serverName ?? ''] : f.searchScope === 'id' ? [c.id,c.folderPath] : [c.searchText]
  const normalized = fields.map(v=>v.trim().toLowerCase()).filter(Boolean)
  if (f.matchMode === 'exact') return normalized.some(v=>v===q)
  const haystack = normalized.join(' ')
  return f.matchMode === 'all-words' ? q.split(/\s+/).every(word=>haystack.includes(word)) : haystack.includes(q)
}
export function compareConversations(a: ConversationSummary,b: ConversationSummary,sort: Sort): number {
  const delta = sort === 'oldest' ? (a.lastActivityMs ?? Infinity)-(b.lastActivityMs ?? Infinity) :
    sort === 'messages' ? b.messageCount-a.messageCount : sort === 'size' ? b.totalBytes-a.totalBytes :
    sort === 'blanks' ? b.blankMessageCount-a.blankMessageCount : sort === 'participants' ? b.participants.length-a.participants.length :
    sort === 'files' ? b.fileCount-a.fileCount : sort === 'name' ? 0 : (b.lastActivityMs ?? 0)-(a.lastActivityMs ?? 0)
  return (Number.isNaN(delta) ? 0 : delta) || a.displayName.localeCompare(b.displayName)
}
