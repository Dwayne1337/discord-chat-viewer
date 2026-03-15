# Discord Archive Workbench

Browser-only React app for trimming a Discord data export `package.zip`.

## What it does

- Imports a Discord export zip locally in the browser.
- Discovers chat folders from the package `messages` directory.
- Lists conversations with search, filters, counts, and preview snippets.
- Exports either:
  - a zip that keeps only the selected chats
  - a zip that removes the selected chats

The rewritten archive preserves the rest of the package and updates `messages/index.json` when it exists.

## Stack

- Bun
- React 19
- TypeScript
- Vite
- `@zip.js/zip.js` for client-side zip read/write

## Run it

```bash
bun install
bun run dev
```

Build and lint:

```bash
bun run build
bun run lint
```

## Notes

- Processing stays on-device. No server is involved.
- The importer is resilient to minor schema differences by scanning the zip instead of assuming a single rigid file layout.
- Discord officially documents the data package at:
  `https://support.discord.com/hc/en-us/articles/360004957991-Your-Discord-Data-Package`
