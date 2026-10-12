import type { DiscordArchive, ConversationSummary, TranscriptEntry } from '../lib/discordArchive.js'
const CONTENT = ['Hey! Great to catch up. How has your week been?', 'Pretty good. Shall we make a plan for Saturday?', 'Yes! I have a few ideas to share.', 'That sounds good — see you then.']
export function demoTranscript(item: ConversationSummary): TranscriptEntry[] {
  return Array.from({length:item.messageCount},(_,i)=>{
    const timestampMs = item.lastActivityMs!-(item.messageCount-1-i)*60000
    return {id:String(i),author:i%2 ? item.shortName : 'You',content:CONTENT[i%CONTENT.length]!,timestamp:new Date(timestampMs).toISOString(),timestampMs,attachmentCount:0,isBlank:false}
  })
}
export function demoArchive(now = Date.now()): DiscordArchive {
  const names = ['Maya Chen','Weekend plans','design-feedback','Alex Morgan','Old gaming crew','general','Sam Rivera','Book club','project-notes','Jordan Lee','Late night lobby','photography']
  const conversations: ConversationSummary[] = names.map((name,i)=>{
    const lastActivityMs = now-(i%2 ? 4*365 : 4)*86400000
    return {id:`c${1000+i}`,folderPath:`Messages/c${1000+i}`,displayName:name,shortName:name,
      kind:i%3===0 ? 'direct' : i%3===1 ? 'group' : 'server',serverName:i%3===2 ? 'Community' : undefined,
      participants:['You',name],messageCount:24+i*17,messageContents:Array.from({length:24+i*17},(_,j)=>CONTENT[j%CONTENT.length]!.toLowerCase()),blankMessageCount:0,fileCount:2,totalBytes:1024*(i+1),files:[],latestSnippets:[],
      lastActivityAt:new Date(lastActivityMs).toISOString(),lastActivityMs,searchText:`${name} Community You ${CONTENT.join(' ')}`}
  })
  return {sourceFile:new File([],'demo-package.zip'),importedAt:new Date(now).toISOString(),conversations,totalBlankMessageCount:0,totalEntries:26,totalFiles:26,totalBytes:79872,indexMap:{}}
}
