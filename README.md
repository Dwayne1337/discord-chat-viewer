<h1 align="center">Discord Archive Workbench</h1>
<p align="center">Search your Discord data package locally and export selected conversations to a new ZIP.</p>

## Open an archive

Use Bun 1.2 or newer and an interactive terminal at least 72 columns wide and 22 rows tall. Run these commands from the project directory, substituting the path to your Discord ZIP.

```sh
bun install --frozen-lockfile
bun start ~/Downloads/package.zip
```

To try the dashboard with fictional chats, run `bun run demo` after installation. Press `o` to open a real archive, `?` for shortcuts or `q` to quit.

## Choose conversations

1. Press `Ctrl+F` to search and `Enter` to keep the results. Press `f` for more filters and `Esc` to close the panel.
2. Use the arrow keys to browse and `Tab` to switch between the chat list and transcript.
3. Press `Space` to toggle a chat or `a` to add all filtered chats. Selections persist across searches. Press `n` to clear them.
4. By default, the export keeps selected chats. Press `x` to exclude them instead. Press `e` and enter a new path or leave it blank to save beside the source.

**Exports include whole conversations**, even when a search shows only matching messages. The ZIP retains account data and server metadata, so review it before sharing. It omits activity logs, ads and server media.

The workbench never overwrites existing files, signs in to Discord or deletes live messages. Large archives can require substantial memory during export.

## Run without the dashboard

```sh
bun start inspect ~/Downloads/package.zip
bun start inactive ~/Downloads/package.zip ~/Downloads/inactive.zip --years=2
```

`inspect` prints archive statistics as JSON. `inactive` exports chats whose latest archived message is older than two years by default (365 days per year). It skips chats with no known timestamp. If nothing matches, it exits with an error and writes no file.

The terminal layout draws inspiration from [Grok Build CLI](https://github.com/xai-org/grok-build).
