# Discord Archive Workbench

A local terminal UI for browsing and trimming an official Discord data export. The interface takes its visual cues from the official [Grok Build CLI](https://github.com/xai-org/grok-build): neutral surfaces, restrained accents, a bottom command prompt and focused settings dialogs. The archive workbench keeps its own local processing and export tools.

## Start

Requires Bun 1.2 or newer.

```sh
bun install
bun start
bun start ~/Downloads/package.zip
bun run demo
```

The dashboard needs an interactive terminal of at least 72 columns × 22 rows. The demo uses fictional conversations and does not write exports. Its transcripts use the same dates as the conversation summaries, so inactive chats contain only old messages.

## Controls

| Key | Action |
| --- | --- |
| `o` | Open a zip by path; supports quoted paths, shell-escaped spaces, file URLs and `~/` |
| `↑` / `↓`, `j` / `k` | Move in the focused panel |
| `Tab` | Switch between conversations and transcript |
| `Page Up` / `Page Down`, `Home` / `End` | Navigate longer lists |
| `1`–`6` | All, direct, group, server, inactive 2y+, selected |
| `f` | Open all advanced filters; arrows navigate/change, Enter edits, Esc closes |
| `r` | Reset all filters and search |
| `/` | Open the command palette; arrows choose, Tab completes, Enter runs |
| `Ctrl+F` | Search names, participants, IDs and indexed message text as you type; Enter keeps it, Esc restores the previous search |
| `Esc` | Cancel a prompt or clear search |
| `Space` | Toggle the current conversation’s selection |
| `a` / `n` | Select all visible conversations / clear selection |
| `s` | Choose chat order: newest/oldest activity, A–Z/Z–A, message count and other counts |
| `m` | Choose message order: oldest/newest first or message text A–Z/Z–A |
| `e` | Export; enter a path or leave empty for a file beside the source |
| `x` | Keep selected conversations / exclude selected conversations |
| `b` | Toggle removal of blank message rows |
| `t` | Toggle dark and light themes |
| `?` | Open the keyboard guide |
| `q` / `Ctrl+C` | Exit |

Direct messages appear as `DM │ Name`, group chats as `GC │ Name`, and server channels as `# │ Name`. Click conversation rows and filter tabs; scroll the sidebar one row at a time with the mouse wheel. Set `NO_COLOR=1` to disable colors. While an import or export runs, wait for it to finish before exiting from the dashboard.

## Advanced filters

Press `f`, run `/filters`, or click the filter count in the header. Use up/down to choose a field and left/right to cycle options. Press Enter to open a choice picker or edit dates and numeric limits, then Enter to apply; an empty value removes the limit. Filters apply immediately and can be combined. Press `r` to reset or Esc to return to the transcript.

For Anywhere or Message text search, the transcript shows only messages whose content matches the query, with a matching-message count. Clearing the query restores the full transcript. Name, participant, server and ID scopes filter conversations while keeping their transcripts complete. Search affects the view; package exports still operate on selected conversations.

The command palette also supports `/open <path>`, `/search <text>`, `/inactive`, `/selected`, `/select-all`, `/select-none`, `/export <path>`, `/reset`, `/sort`, `/message-sort`, `/theme`, `/help` and `/quit`. Open, search and export use the bottom prompt, so they do not cover the transcript.

The panel includes activity presets (active 30 days, 90 days, 1 year, inactive 2 years+, and unknown timestamp), inclusive last-activity before/after dates, search scope and match mode, multiple chat kinds, exact server name, minimum/maximum messages, participants and files, blank rows, attachments in the latest snippets, selected/unselected chats, chat sorting and message sorting.

The inactive preset matches chats whose **latest exported message** is older than two years; it does not pick individual old messages from an otherwise active chat. To export these chats, press `5`, then `a` to select the visible results, then `e`. Quick tabs reset the advanced kind/activity/selection settings; other advanced limits stay applied. Use `r` first for a fresh filter.

## Safe exports

Exports create a new zip and refuse to overwrite any existing file, including the source. A failed export removes its incomplete output. The original package is never modified.

Slim exports retain Account, selected Messages, server metadata and the package README. They omit bulk Activity/ads data and server media. Channel index keys remain bare snowflakes, and numeric message IDs are quoted as strings to preserve all 64 bits for package-based purge tools. Blank-row removal is optional.

Everything is processed on-device. The app does not authenticate with Discord or delete live messages. Inactivity refers to the messages present in the exported package, with a year defined as 365 days. Conversations without timestamps are excluded from the inactive filter. Message search checks the full message text; the sidebar shows matching message counts while searching. ZIP input and exported ZIP output require memory proportional to parsed data and the resulting archive.

## Scriptable commands

```sh
bun start inspect ~/Downloads/package.zip
bun start inactive ~/Downloads/package.zip ~/Downloads/inactive.zip --years=2
bun run filter-inactive ~/Downloads/package.zip --years=2
bun start --help
```

`inactive` defaults to two years and writes beside the source if no output path is supplied. If no matching chats exist, it writes nothing and exits with an error. These commands work without an interactive terminal.

## Development

```sh
bun run typecheck
bun run lint
bun test
```

`src/lib/discordArchive.ts` handles archive parsing, transcripts and packaging. `src/archive.ts` handles filesystem access and exclusive output creation. `src/ui/` contains the terminal canvas, input parser, command palette, filters and dashboard state. The renderer caches filtered lists, lays out only transcript lines reached by the viewport, coalesces rapid changes and paints only changed rows. Transcript loading waits 100 ms for navigation to settle, serializes archive reads and caches recent chats. This avoids starting a ZIP read for every row passed while scrolling. `src/cli.ts` launches the UI and scriptable commands. The former web app, generated web build, assets and duplicate filtering script have been removed.

Linting uses Oxlint with `oxlint-tsgolint` and type-aware checking enabled. Run
`bun run lint:fix` for safe automatic fixes. TypeScript remains the compiler
check; Oxlint checks correctness and promise handling across the source and tests.

## Continuous integration

The Woodpecker 3.19 workflow uses mirrored Bun 1.4.4 Debian and an explicitly
pinned trusted Quay clone plugin. It installs Python 3 for independent standard
library ZIP and PTY checks, then runs a frozen Bun install, type-aware lint with
two threads, compiler checks, and all tests serially. PRs and main pushes run the
same checks. Installation and tests are bounded to 120 seconds; lint/build to 60.

Generated fictional archives cover flat and nested package roots, numeric and
object recipients, self exclusion, group/server chats, split transcripts,
attachments, metadata aliases, and exact snowflakes. Malformed JSON is ignored
on import and preserved on export. Python independently checks ZIP inventory,
CRC and SHA-256 for stored/deflated binary files at 4 MiB minus one, exactly
4 MiB, and 4 MiB plus one. Slim exports omit bulk data inside nested roots too.

A bundled CLI runs in a real disposable PTY: select, export, resize, quit and
SIGTERM must restore terminal flags and escape modes. Output barriers drive the
interaction. UTC and Europe/Berlin subprocesses check zone-free Discord UTC
parsing and inclusive local dates at both DST transitions. Loader tests use
controlled promises/timers for debounce, failure/retry, cancellation, disposal,
archive switches, LRU and row-budget eviction. No account, personal archive,
network service, credentials, Docker socket or privileged job is needed.

Reproduce with Bun 1.4.4 and Python 3 on Linux or macOS:

```sh
bun install --frozen-lockfile
bun run lint --threads=2
bun run build
TZ=UTC NO_COLOR=1 bun test --timeout 15000
woodpecker-cli lint --strict .woodpecker.yaml
# Optional: reproduce all checks in disposable Linux Docker (read-only checkout).
sh scripts/check-linux.sh
```
