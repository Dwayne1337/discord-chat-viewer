import {test,expect} from 'bun:test'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
test('bundled PTY dashboard and timezone subprocess contracts',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'discord-subprocess-'))
  const run=(args:string[],env=process.env)=>{
    const result=Bun.spawnSync(args,{env,timeout:30000})
    expect(result.stderr.toString()).toBe('')
    expect(result.exitCode).toBe(0)
  }
  try {
    run(['python3','scripts/zip-oracle.py','generate',dir])
    const build=await Bun.build({entrypoints:['src/cli.ts'],target:'bun',outdir:join(dir,'bundle')})
    expect(build.success).toBe(true)
    run(['python3','scripts/pty-smoke.py',process.execPath,build.outputs[0]!.path,join(dir,'flat.zip'),join(dir,'selected.zip')])
    const clock=join(dir,'clock.ts')
    await Bun.write(clock,'Date.now=()=>1793061000000')
    for(const TZ of ['UTC','Europe/Berlin']) {
      run([process.execPath,'scripts/timezone-check.ts',join(dir,'flat.zip')],{...process.env,TZ})
      run([process.execPath,'--preload',clock,build.outputs[0]!.path,'inactive',join(dir,'clock.zip'),join(dir,TZ.replace('/','-')+'.zip'),'--years=2'],{...process.env,TZ})
    }
    run(['python3','scripts/zip-oracle.py','verify-clock',dir])
  } finally {await rm(dir,{recursive:true,force:true})}
},60000)
