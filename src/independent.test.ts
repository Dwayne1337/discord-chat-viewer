import {test, expect} from 'bun:test'
import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {readArchive, saveArchive} from './archive.js'
import {loadConversationTranscript} from './lib/discordArchive.js'

function python(...args:string[]) {
  const result = Bun.spawnSync(['python3','-I', 'scripts/zip-oracle.py', ...args])
  expect(result.stderr.toString()).toBe('')
  expect(result.exitCode).toBe(0)
}
test('independent flat/nested archives and binary buffered/pass-through exports', async()=>{
  const dir = await mkdtemp(join(tmpdir(),'discord-oracle-'))
  let stage = 'generating independent fixtures'
  const diagnostic = setTimeout(()=>console.error(`Archive integration stalled at: ${stage}`),25000)
  try {
    python('generate',dir)
    for (const name of ['flat','nested']) {
      const archive = await readArchive(join(dir,`${name}.zip`),p=>{stage=`${name} import: ${JSON.stringify(p)}`})
      expect(archive.conversations.map(c=>c.id).sort()).toEqual(['c1','c2','c3','c4','c5'])
      const group = archive.conversations.find(c=>c.id==='c1')!
      expect(group).toMatchObject({kind:'group',participants:['Alice','Bob'],messageCount:3,blankMessageCount:1})
      expect(archive.conversations.find(c=>c.id==='c2')).toMatchObject({kind:'server',displayName:'Community / #general',messageCount:1})
      expect(archive.conversations.find(c=>c.id==='c3')).toMatchObject({kind:'direct',participants:['Alice'],messageCount:0})
      expect(archive.conversations.find(c=>c.id==='c4')?.kind).toBe('direct')
      expect(archive.conversations.find(c=>c.id==='c5')?.kind).toBe('group')
      stage=`${name} transcript`
      const rows = await loadConversationTranscript(archive.sourceFile,'c1')
      expect(rows.map(r=>r.id)).toEqual(['557200000000000784','2','3'])
      expect(rows.map(r=>r.attachmentCount)).toEqual([0,1,0])
      expect(rows.map(r=>r.isBlank)).toEqual([false,false,true])
      // Malformed JSON is ignored on import, preserved byte-for-byte on export.
      await saveArchive(archive,new Set(['1']),{mode:'selected-only'},join(dir,`${name}-out.zip`),p=>{stage=`${name} export: ${JSON.stringify(p)}`})
    }
    stage='independent Python CRC and byte verification'
    python('verify',dir)
  } finally { clearTimeout(diagnostic); await rm(dir,{recursive:true,force:true}) }
},30000)
