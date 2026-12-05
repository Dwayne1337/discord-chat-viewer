import { test, expect } from 'bun:test'
import { Dashboard } from './dashboard.js'
import { InputParser } from './input.js'
import { clean, textWidth } from './canvas.js'
import type { DiscordArchive, ConversationSummary } from '../lib/discordArchive.js'

function dashboard() {
  const d = new Dashboard()
  const conversations = ['Old friend','New friend','Unknown'].map((name,i)=>({id:String(i),displayName:name,searchText:name,kind:'direct',messageCount:i+1,blankMessageCount:0,lastActivityMs:i===0 ? 0 : i===1 ? Date.now() : undefined,participants:[],latestSnippets:[],files:[],fileCount:0,totalBytes:0,folderPath:'',shortName:name} as ConversationSummary))
  d.load({conversations,sourceFile:new File([],'test.zip')} as unknown as DiscordArchive)
  return d
}
const key = (d: Dashboard,k:string) => d.input({type:'key',key:k})
test('filter, selection, search, sort, modal isolation and focus',()=>{
  const d = dashboard()
  key(d,'5'); expect(d.filtered.map(c=>c.displayName)).toEqual(['Old friend'])
  key(d,'a'); expect(d.selected.size).toBe(1)
  key(d,'6'); key(d,' '); expect(d.filtered.length).toBe(0)
  key(d,'1'); key(d,'ctrl-f'); d.input({type:'paste',text:'Unknown'}); key(d,'enter')
  expect(d.filtered.length).toBe(1)
  key(d,'escape'); expect(d.filtered.length).toBe(3)
  key(d,'?'); key(d,'q'); expect(d.help).toBe(true); key(d,'escape')
  key(d,'tab'); expect(d.focus).toBe('transcript')
  d.busy=true; expect(key(d,'o')).toBeUndefined(); expect(d.prompt).toBeUndefined()
})
test('dashboard fits terminal dimensions and sanitizes untrusted controls',()=>{
  const d = dashboard(); d.status='malicious\x1b[2Jtext'
  for (const [w,h] of [[120,36],[80,24],[72,22],[40,10]]) {
    const frame=d.render(w!,h!,false), rows=frame.split('\n')
    expect(rows.length).toBe(h!)
    for (const row of rows) expect(textWidth(row)).toBe(w!)
    expect(frame.includes('\x1b')).toBe(false)
  }
  expect(clean('name\x1b[31m\x07')).toBe('name')
})
test('input handles fragmented unicode, arrows, mouse, paste and escape',()=>{
  const events: unknown[]=[]; const p = new InputParser(e=>events.push(e))
  p.feed(Buffer.from('\x1b[')); p.feed(Buffer.from('B'))
  const text=Buffer.from('日'); p.feed(text.subarray(0,1)); p.feed(text.subarray(1))
  p.feed(Buffer.from('\x1b[200~hello')); p.feed(Buffer.from(' world\x1b[201~'))
  p.feed(Buffer.from('\x1b[<0;3;4M')); p.feed(Buffer.from('\x1b')); p.flushEscape()
  expect(events).toEqual([{type:'key',key:'down'},{type:'key',key:'日'},{type:'paste',text:'hello world'},{type:'mouse',x:2,y:3,action:'click'},{type:'key',key:'escape'}])
})

test('backspace removes a complete emoji or combining sequence from prompts',()=>{
  const d = dashboard()
  key(d,'ctrl-f')
  d.value='hello👩‍💻'
  key(d,'backspace'); expect(d.value).toBe('hello')
  d.value='cafe\u0301'
  key(d,'backspace'); expect(d.value).toBe('caf')
})
