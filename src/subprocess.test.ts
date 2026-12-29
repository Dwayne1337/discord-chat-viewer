import {test,expect} from 'bun:test'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
test('bundled PTY dashboard and timezone subprocess contracts',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'discord-subprocess-'))
  const run=async(args:string[],env=process.env)=>{
    const process=Bun.spawn(args,{env,timeout:30000,stdout:'pipe',stderr:'pipe'})
    const [exitCode,stderr]=await Promise.all([process.exited,new Response(process.stderr).text(),new Response(process.stdout).text()])
    expect(stderr).toBe('')
    expect(exitCode).toBe(0)
  }
  try {
    await run(['python3','-I','scripts/zip-oracle.py','generate-pty',dir])
    const build=await Bun.build({entrypoints:['src/cli.ts'],target:'bun',outdir:join(dir,'bundle')})
    expect(build.success).toBe(true)
    await run(['python3','-I','scripts/pty-smoke.py',process.execPath,build.outputs[0]!.path,join(dir,'flat.zip'),join(dir,'selected.zip')])
    const clock=join(dir,'clock.ts')
    await Bun.write(clock,'Date.now=()=>1793061000000')
    for(const TZ of ['UTC','Europe/Berlin']) {
      await run([process.execPath,'scripts/timezone-check.ts',join(dir,'flat.zip')],{...process.env,TZ})
      await run([process.execPath,'--preload',clock,build.outputs[0]!.path,'inactive',join(dir,'clock.zip'),join(dir,TZ.replace('/','-')+'.zip'),'--years=2'],{...process.env,TZ})
    }
    await run(['python3','-I','scripts/zip-oracle.py','verify-clock',dir])
  } finally {await rm(dir,{recursive:true,force:true})}
},60000)
