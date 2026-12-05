import {readArchive} from '../src/archive.js'
import {loadConversationTranscript,isConversationInactive} from '../src/lib/discordArchive.js'
import {DEFAULT_FILTERS,matchesAdvanced} from '../src/ui/filters.js'
import assert from 'node:assert/strict'
const archive=await readArchive(process.argv[2]!)
const rows=await loadConversationTranscript(archive.sourceFile,'c1')
assert.equal(rows[0]!.timestampMs,Date.UTC(2024,2,31,1,30))
assert.equal(rows[1]!.timestampMs,Date.UTC(2024,9,27,0,30))
const chat=archive.conversations.find(c=>c.id==='c1')!
const now=Date.UTC(2026,9,27,0,30)
Date.now=()=>now
const cutoff=now-730*86400000
for(const delta of [-1,0,1]) assert.equal(isConversationInactive({...chat,lastActivityMs:cutoff+delta},cutoff),delta<0)
// Calendar filters intentionally use local inclusive days, including 23/25-hour DST days.
for(const day of ['2024-03-31','2024-10-27']) {
  const start=new Date(`${day}T00:00:00`).getTime(),end=new Date(`${day}T23:59:59.999`).getTime()
  const expectedHours=process.env.TZ==='UTC'?24:day==='2024-03-31'?23:25
  assert.equal((end-start+1)/3600000,expectedHours)
  for(const [stamp,expected] of [[start-1,false],[start,true],[end,true],[end+1,false]] as const) {
    assert.equal(matchesAdvanced({...chat,lastActivityMs:stamp},{...DEFAULT_FILTERS,lastActivityAfter:day,lastActivityBefore:day},'',new Set()),expected)
  }
}
assert.equal(matchesAdvanced({...chat,lastActivityMs:cutoff},{...DEFAULT_FILTERS,activity:'inactive-2y'},'',new Set()),false)
console.log(`Timezone ${process.env.TZ} UTC timestamp and local DST boundaries passed`)
