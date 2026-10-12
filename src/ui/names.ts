import type { ConversationSummary } from '../lib/discordArchive.js'
export function conversationName(chat: Pick<ConversationSummary,'displayName'|'kind'>): string {
  return chat.kind === 'direct' ? chat.displayName.replace(/^direct messages? with\s+/i,'').trim() : chat.displayName
}
export function conversationBadge(kind: ConversationSummary['kind']): string {
  return kind === 'direct' ? 'DM' : kind === 'group' ? 'GC' : kind === 'server' ? '#' : '?'
}
