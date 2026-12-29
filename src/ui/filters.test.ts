import { test, expect } from 'bun:test'
import { DEFAULT_FILTERS, matchesAdvanced, compareConversations, validateField, FIELDS } from './filters.js'
import { Dashboard } from './dashboard.js'
import { textWidth } from './canvas.js'
import type { ConversationSummary } from '../lib/discordArchive.js'
const now = Date.parse('2026-10-04T12:00:00Z')
const chat: ConversationSummary = {
  id:'c123',folderPath:'Messages/c123',displayName:'Old friend',shortName:'Friend',kind:'direct',
  serverName:'Community',participants:['Maya','Alex'],messageCount:10,blankMessageCount:2,
  fileCount:3,totalBytes:400,files:[],latestSnippets:[{id:'1',author:'Maya',content:'Hello',attachmentCount:1}],
  lastActivityMs:Date.parse('2020-01-01T12:00:00Z'),searchText:'Old friend Maya Alex Community hello world'
}
const matches = (patch: Partial<typeof DEFAULT_FILTERS>, query = '', c = chat) => matchesAdvanced(c,{...DEFAULT_FILTERS,...patch},query,new Set(['c123']),now)
test('activity presets, inclusive date bounds and unknown dates',()=>{
  expect(matches({activity:'inactive-2y'})).toBe(true)
  expect(matches({activity:'inactive-2y'},'',{...chat,lastActivityMs:undefined})).toBe(false)
  expect(matches({activity:'inactive-2y'},'',{...chat,lastActivityMs:now-730*86400000})).toBe(false)
  expect(matches({activity:'no-timestamp'},'',{...chat,lastActivityMs:undefined})).toBe(true)
  for (const [preset,days] of [['active-30d',30],['active-90d',90],['active-1y',365]] as const) {
    expect(matches({activity:preset},'',{...chat,lastActivityMs:now-days*86400000})).toBe(true)
    expect(matches({activity:preset},'',{...chat,lastActivityMs:now-(days+1)*86400000})).toBe(false)
  }
  expect(matches({lastActivityAfter:'2020-01-01',lastActivityBefore:'2020-01-01'})).toBe(true)
  expect(matches({lastActivityBefore:'2019-12-31'})).toBe(false)
  expect(matches({lastActivityAfter:'2020-01-02'})).toBe(false)
})
test('all ranges, multi-kind, server, blank rows, preview attachments and selection combine',()=>{
  expect(matches({direct:'yes',group:'yes',server:'Community',minMessages:'10',maxMessages:'10',minParticipants:'2',maxParticipants:'2',minFiles:'3',maxFiles:'3',hasBlankRows:'yes',hasAttachmentsInPreview:'yes',selection:'selected'})).toBe(true)
  for (const patch of [{group:'yes'},{server:'Other'},{minMessages:'11'},{maxMessages:'9'},{minParticipants:'3'},{maxParticipants:'1'},{minFiles:'4'},{maxFiles:'2'},{hasBlankRows:'no'},{hasAttachmentsInPreview:'no'},{selection:'unselected'}]) expect(matches(patch)).toBe(false)
  expect(matches({unknown:'yes'},'',{...chat,kind:'unknown'})).toBe(true)
})
test('search scopes and matching semantics',()=>{
  expect(matches({searchScope:'name'},'old')).toBe(true)
  expect(matches({searchScope:'participants'},'maya')).toBe(true)
  expect(matches({searchScope:'server'},'community')).toBe(true)
  expect(matches({searchScope:'id'},'c123')).toBe(true)
  expect(matches({searchScope:'messages',matchMode:'all-words'},'world hello')).toBe(true)
  expect(matches({searchScope:'name',matchMode:'exact'},'old friend')).toBe(true)
  expect(matches({searchScope:'name',matchMode:'exact'},'old')).toBe(false)
  expect(matches({searchScope:'participants'},'hello')).toBe(false)
})
test('sorts include metadata counts and unknown dates sort last in oldest mode',()=>{
  const other = {...chat,lastActivityMs:now}
  const changes = {
    recent:{lastActivityMs:now}, messages:{messageCount:20}, size:{totalBytes:600},
    blanks:{blankMessageCount:5}, participants:{participants:['a','b','c']},
    files:{fileCount:5}, name:{displayName:'Another'},
  }
  for (const sort of Object.keys(changes) as (keyof typeof changes)[]) {
    expect(compareConversations(chat,{...chat,...changes[sort]},sort)).toBeGreaterThan(0)
  }
  expect(compareConversations(chat,other,'oldest')).toBeLessThan(0)
  expect(compareConversations({...chat,lastActivityMs:undefined},other,'oldest')).toBeGreaterThan(0)
})
test('filter panel navigation, validation, editing, reset and terminal dimensions',()=>{
  const d = new Dashboard(), key = (key:string) => d.input({type:'key',key})
  key('f'); expect(d.filtersOpen).toBe(true)
  key('left'); expect(d.advanced.activity).toBe('no-timestamp')
  key('down'); key('enter'); d.value='2020-02-30'; key('enter'); expect(d.prompt).toBe('filter'); expect(d.fieldError).not.toBe('')
  d.value='2020-01-01'; key('enter'); expect(d.advanced.lastActivityBefore).toBe('2020-01-01')
  expect(d.activeFilterCount).toBe(2)
  for (const [w,h] of [[72,22],[100,32]]) {
    for (const cursor of [0,FIELDS.length-1]) {
      d.filterCursor=cursor
      const frame=d.render(w!,h!,false)
      expect(frame).toContain(FIELDS[cursor]!.label)
      expect(frame.split('\n').length).toBe(h!)
      frame.split('\n').forEach(row=>expect(textWidth(row)).toBe(w!))
    }
  }
  key('r'); expect(d.activeFilterCount).toBe(0); key('escape'); expect(d.filtersOpen).toBe(false)
  expect(validateField('maxMessages','-2')).toBeDefined()
  expect(validateField('maxFiles','2.5')).toBeDefined()
  expect(validateField('lastActivityBefore','2024-02-29')).toBeUndefined()
  expect(validateField('lastActivityBefore','')).toBeUndefined()
})
