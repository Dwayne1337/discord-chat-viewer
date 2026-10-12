import {test,expect} from 'bun:test'
import {Dashboard} from './dashboard.js'
import {demoArchive,demoTranscript} from './demo.js'
import {matchingMessageCount,matchesAdvanced,DEFAULT_FILTERS} from './filters.js'
import {TranscriptLoader,TranscriptViewport,matchesMessage} from './transcript.js'
import type {TranscriptEntry} from '../lib/discordArchive.js'
const key = (d:Dashboard,key:string)=>d.input({type:'key',key})
const tick = ()=>new Promise(resolve=>setTimeout(resolve,20))

test('list cache survives navigation and invalidates for filters, live search and selection changes',()=>{
  const d = new Dashboard(); d.load(demoArchive())
  const list = d.filtered
  key(d,'down'); expect(d.filtered).toBe(list)
  d.render(100,30,false); expect(d.filtered).toBe(list)
  key(d,'5'); const inactive = d.filtered; expect(inactive).not.toBe(list); expect(inactive.length).toBe(6)
  key(d,'ctrl-f'); d.input({type:'paste',text:'Jordan'}); expect(d.filtered.map(c=>c.displayName)).toEqual(['Jordan Lee'])
  key(d,'escape'); expect(d.filtered.length).toBe(6)
  key(d,'a'); key(d,'6'); expect(d.filtered.length).toBe(6)
  const id = d.filtered[0]!.id; d.selected.delete(id); expect(d.filtered.length).toBe(5)
  d.selected.add('not-an-archive-id'); expect(d.filtered.length).toBe(5)
})
test('inactive demo summaries and every visible message share the same real cutoff',()=>{
  const now = Date.now(), d = new Dashboard(); d.load(demoArchive(now)); key(d,'5')
  expect(d.filtered.length).toBe(6)
  for (const chat of d.filtered) {
    const transcript = demoTranscript(chat)
    expect(transcript.at(-1)!.timestampMs).toBe(chat.lastActivityMs)
    expect(transcript.every(m=>m.timestampMs! < now-730*86400000)).toBe(true)
    d.transcriptId=chat.id; d.transcript=transcript; d.cursor=d.filtered.indexOf(chat)
    const frame=d.render(110,32,false)
    expect(frame).toContain(chat.lastActivityAt!.slice(0,10))
  }
})
test('large transcripts only lay out visible messages, and repeated frames reuse the layout',()=>{
  const source = Array.from({length:100000},(_,i)=>({id:String(i),author:'You',content:'A message with enough words to wrap across a few lines.',attachmentCount:0,isBlank:false} as TranscriptEntry))
  const viewport = new TranscriptViewport()
  const first = viewport.page(source,50,0,18)
  expect(first.lines.length).toBe(18)
  expect(viewport.messagesLaidOut).toBeLessThan(10)
  const laidOut = viewport.messagesLaidOut
  viewport.page(source,50,0,18); expect(viewport.messagesLaidOut).toBe(laidOut)
  viewport.page(source,50,100,18); expect(viewport.messagesLaidOut).toBeLessThan(40)
  viewport.page(source,60,0,18); expect(viewport.messagesLaidOut).toBeLessThan(10)
})
test('rapid navigation opens only the settled chat, serializes reads and caches revisits',async()=>{
  const file = new File([],'archive.zip'), calls:string[]=[], results:string[]=[]
  let release!: (rows:TranscriptEntry[])=>void
  const loader = new TranscriptLoader(async(_file,id)=>{calls.push(id); return new Promise<TranscriptEntry[]>(resolve=>{release=resolve})},1)
  const request = (id:string)=>loader.request(file,id,()=>results.push(id),()=>{})
  request('a'); request('b'); request('c'); await tick(); expect(calls).toEqual(['c'])
  request('d'); request('e'); await tick(); expect(calls).toEqual(['c'])
  release([]); await tick(); expect(calls).toEqual(['c','e']); expect(results).toEqual([])
  release([]); await tick(); expect(results).toEqual(['e'])
  request('c'); expect(results).toEqual(['e','c']); expect(calls).toEqual(['c','e'])
  loader.dispose()
})
test('sidebar abbreviates Discord labels, scrolls a row at a time and respects hit areas',()=>{
  const d = new Dashboard(), archive=demoArchive()
  archive.conversations[0]!.displayName='Direct Message with Maya Chen'
  d.load(archive); d.render(110,24,false)
  const frame=d.render(110,24,false)
  expect(frame).toContain('DM │ Maya Chen'); expect(frame).not.toContain('Direct Message with')
  const cursor=d.cursor
  d.input({type:'mouse',action:'down',x:5,y:2}); expect(d.cursor).toBe(cursor)
  d.input({type:'mouse',action:'down',x:5,y:10}); expect(d.sidebarOffset).toBe(1)
  d.render(110,24,false); expect(d.sidebarOffset).toBe(1)
})


test('message search hides unrelated messages, matches case-insensitively and resets when cleared',()=>{
  const messages = [
    {id:'1',author:'You',content:'hello hdf!',timestamp:'2022-01-01'},
    {id:'2',author:'hdf',content:'This is unrelated',timestamp:'2022-01-02'},
    {id:'3',author:'You',content:'HDF again',timestamp:'2022-01-03'},
  ].map(message=>({...message,attachmentCount:0,isBlank:false}))
  const viewport = new TranscriptViewport()
  const filtered = viewport.page(messages,80,0,30,'hdf')
  expect(viewport.matchingMessageCount).toBe(2)
  expect(filtered.lines.map(line=>line.text).join('\n')).toContain('hello hdf!')
  expect(filtered.lines.map(line=>line.text).join('\n')).toContain('HDF again')
  expect(filtered.lines.map(line=>line.text).join('\n')).not.toContain('unrelated')
  viewport.page(messages,80,0,30,'missing'); expect(viewport.matchingMessageCount).toBe(0)
  const cleared = viewport.page(messages,80,0,30,''); expect(viewport.matchingMessageCount).toBe(3)
  expect(cleared.lines.map(line=>line.text).join('\n')).toContain('unrelated')
  expect(matchesMessage('HDF and hello','hello hdf','all-words')).toBe(true)
  expect(matchesMessage(' hdf ','HDF','exact')).toBe(true)
  expect(matchesMessage('hdf other','HDF','exact')).toBe(false)
  const d = new Dashboard(), archive=demoArchive(); d.load(archive)
  const chat=d.current!; chat.searchText+=' hdf'; chat.messageContents=messages.map(m=>m.content); d.query='hdf'; d.transcriptId=chat.id; d.transcript=messages
  const frame=d.render(110,34,false)
  expect(frame).toContain('2 matching messages / 3'); expect(frame).not.toContain('This is unrelated')
})


test('sidebar shows matching messages per chat, counting each message once and restoring totals',()=>{
  const d = new Dashboard(), archive=demoArchive()
  const chat=archive.conversations[0]!
  chat.messageContents=['hdf hdf','unrelated','HDF again']
  chat.searchText+=' hdf'
  d.load(archive); d.query='hdf'
  const frame=d.render(110,34,false)
  expect(frame).toContain('2 found')
  expect(frame).not.toContain(`${chat.messageCount} msgs`)
  expect(matchingMessageCount(chat,'HDF')).toBe(2)
  expect(matchingMessageCount(chat,'hdf','exact')).toBe(0)
  d.query=''; expect(d.render(110,34,false)).toContain(`${chat.messageCount} msgs`)
  d.query='Maya'; d.advanced.searchScope='name'
  expect(d.render(110,34,false)).toContain(`${chat.messageCount} msgs`)
  chat.messageContents=['x'.repeat(40000),'late search match']
  const filters={...DEFAULT_FILTERS,searchScope:'messages'}
  expect(matchesAdvanced(chat,filters,'late search',new Set())).toBe(true)
  expect(matchingMessageCount(chat,'late search')).toBe(1)
  expect(matchesAdvanced(chat,filters,'hdf',new Set())).toBe(false)
})


test('message order choices sort dates and text, keep unknown dates last and retain search',()=>{
  const rows:TranscriptEntry[] = [
    {id:'1',author:'You',content:'Zulu hdf',timestampMs:20,attachmentCount:0,isBlank:false},
    {id:'2',author:'You',content:'Alpha hdf',timestampMs:10,attachmentCount:0,isBlank:false},
    {id:'3',author:'You',content:'Middle unrelated',attachmentCount:0,isBlank:false},
  ]
  const viewport = new TranscriptViewport()
  const content = (order:'oldest'|'newest'|'alphabetical'|'alphabetical-reverse',query='')=>viewport.page(rows,80,0,30,query,'contains',order).lines.filter(l=>!l.meta && l.text).map(l=>l.text)
  expect(content('oldest')).toEqual(['Alpha hdf','Zulu hdf','Middle unrelated'])
  expect(content('newest')).toEqual(['Zulu hdf','Alpha hdf','Middle unrelated'])
  expect(content('alphabetical')).toEqual(['Alpha hdf','Middle unrelated','Zulu hdf'])
  expect(content('alphabetical-reverse')).toEqual(['Zulu hdf','Middle unrelated','Alpha hdf'])
  expect(content('newest','hdf')).toEqual(['Zulu hdf','Alpha hdf'])
  expect(rows.map(r=>r.id)).toEqual(['1','2','3'])
  const d = new Dashboard(); d.load(demoArchive())
  key(d,'s'); expect(d.render(110,34,false)).toContain('Alphabetical Z–A')
  key(d,'down'); key(d,'down'); key(d,'down'); key(d,'down'); key(d,'enter')
  expect(d.sort).toBe('name-desc')
  const names=d.filtered.map(c=>c.displayName)
  expect(names).toEqual([...names].sort((a,b)=>b.localeCompare(a)))
  key(d,'escape'); key(d,'m'); expect(d.render(110,34,false)).toContain('Newest messages first')
  key(d,'down'); key(d,'enter'); expect(d.messageSort).toBe('newest')
})
