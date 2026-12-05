import {test,expect} from 'bun:test'
import {TranscriptLoader} from './transcript.js'
import type {TranscriptEntry} from '../lib/discordArchive.js'
function harness() {
  let scheduled:(()=>void)|undefined
  const calls:string[]=[], done:string[]=[], errors:unknown[]=[]
  let resolve!:(rows:TranscriptEntry[])=>void, reject!:(error:Error)=>void
  const loader = new TranscriptLoader(async(_file,id)=>{
    calls.push(id)
    return new Promise<TranscriptEntry[]>((yes,no)=>{resolve=yes;reject=no})
  },100,run=>{scheduled=run;return ()=>{scheduled=undefined}})
  const file = new File([],'one.zip')
  const request = (id:string,source=file)=>loader.request(source,id,()=>done.push(id),e=>errors.push(e))
  const flush = async()=>{await Promise.resolve();await Promise.resolve();await Promise.resolve()}
  return {loader,file,calls,done,errors,request,fire:()=>{const run=scheduled;scheduled=undefined;run?.()},resolve:async(rows:TranscriptEntry[]=[])=>{resolve(rows);await flush()},reject:async()=>{reject(new Error('fixture'));await flush()}}
}
test('settled navigation serializes reads and caches stale completion without delivering it',async()=>{
  const h=harness()
  h.request('a');h.request('b');h.request('c');h.fire();expect(h.calls).toEqual(['c'])
  h.request('d');h.request('e');h.fire();expect(h.calls).toEqual(['c'])
  await h.resolve();h.fire();expect(h.calls).toEqual(['c','e']);expect(h.done).toEqual([])
  await h.resolve();expect(h.done).toEqual(['e'])
  h.request('c');expect(h.done).toEqual(['e','c']);expect(h.calls).toEqual(['c','e'])
  h.loader.dispose()
})
test('reject retries, cancel suppresses delivery, archive switch discards old cache, dispose is final',async()=>{
  const h=harness();h.request('a');h.fire();await h.reject();expect(h.errors).toHaveLength(1)
  h.request('a');h.fire();await h.resolve();expect(h.calls).toEqual(['a','a']);expect(h.done).toEqual(['a'])
  h.request('b');h.fire();h.loader.cancel();await h.resolve();expect(h.done).toEqual(['a'])
  h.request('c');h.fire();const other=new File([],'two.zip');h.request('a',other)
  await h.resolve();h.fire();expect(h.calls).toEqual(['a','a','b','c','a']);await h.resolve();expect(h.done).toEqual(['a','a'])
  h.request('c',other);h.fire();h.loader.dispose();await h.reject();expect(h.errors).toHaveLength(1)
  h.request('d');h.fire();expect(h.calls).toHaveLength(6)
})
test('cache evicts least recently used seventh conversation and entries over row budget',async()=>{
  const h=harness()
  for(const id of ['a','b','c','d','e','f']){h.request(id);h.fire();await h.resolve()}
  h.request('a');h.request('g');h.fire();await h.resolve()
  h.request('b');h.fire();expect(h.calls.at(-1)).toBe('b');expect(h.calls).toHaveLength(8);await h.resolve()
  h.request('huge');h.fire();await h.resolve(Array.from({length:40001},()=>({id:'x',author:'You',content:'x',attachmentCount:0,isBlank:false})))
  h.request('huge');h.fire();expect(h.calls.filter(id=>id==='huge')).toHaveLength(2);await h.resolve()
  h.loader.dispose()
})

test('cancel and dispose remove pending work before its debounce fires',()=>{
  const h=harness();h.request('a');h.loader.cancel();h.fire();expect(h.calls).toEqual([])
  h.request('b');h.loader.dispose();h.fire();expect(h.calls).toEqual([])
})
