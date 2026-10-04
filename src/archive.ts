import { open, unlink } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { importDiscordArchive, exportDiscordArchive, buildExportFilename, type DiscordArchive, type ArchiveExportOptions, type ArchiveProgress } from './lib/discordArchive.js'

export function localPath(value: string): string {
  let path = value.trim()
  if ((path.startsWith('"') && path.endsWith('"')) || (path.startsWith("'") && path.endsWith("'"))) path = path.slice(1,-1)
  if (path === '~' || path.startsWith('~/')) path = homedir() + path.slice(1)
  if (!path) throw new Error('Enter a file path.')
  return resolve(path)
}
export async function readArchive(path: string, progress?: (p: ArchiveProgress) => void): Promise<DiscordArchive> {
  const source = Bun.file(path)
  if (!await source.exists()) throw new Error(`Archive not found: ${path}`)
  // Bun-backed Blob supports random access without eagerly loading the entire zip.
  return importDiscordArchive(source as unknown as File, progress)
}
export function defaultOutput(input: string, options: ArchiveExportOptions): string {
  return join(dirname(input), buildExportFilename(basename(input), options))
}
export async function saveArchive(archive: DiscordArchive, ids: Set<string>, options: ArchiveExportOptions, output: string, progress?: (p: ArchiveProgress) => void): Promise<number> {
  // Exclusive creation protects both source archives and existing exports.
  const handle = await open(output, 'wx', 0o600)
  let complete = false
  try {
    const blob = await exportDiscordArchive(archive, ids, options, progress)
    const reader = blob.stream().getReader()
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        await handle.writeFile(value)
      }
    } finally { reader.releaseLock() }
    complete = true
    return blob.size
  } finally {
    await handle.close()
    if (!complete) await unlink(output)
  }
}
