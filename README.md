# Discord Archive Workbench

Browser-only React app for trimming a Discord data export `package.zip`, including packages meant for Discrub / Helium package-based message purge.

## What it does

- Imports a Discord export zip locally in the browser.
- Discovers chat folders from the package `Messages` / `messages` directory.
- Lists conversations with search, filters, counts, and preview snippets.
- **Inactive 2y+ filter**: show only chats with no exported activity in the last two years.
- Exports a slim, tool-compatible package that keeps only the currently visible chats.

### Why filtered exports used to break purge tools

Official Discord packages often include multi-GB `Activity/` analytics. Older versions of this app rewrote the whole zip (including Activity) and also rewrote `Messages/index.json` with the wrong key shape (`c{id}` folder names vs bare snowflake keys). The result was a huge or invalid package that Helium/Discrub could not purge reliably.

Filtered export now:

1. Keeps only visible chats under `Messages/`.
2. Rewrites `Messages/index.json` with **bare channel snowflakes** (Discord’s format).
3. **Quotes 64-bit message IDs as JSON strings** (`"ID": "5572…784"`). Discord’s
   official export uses unquoted numbers; JavaScript `JSON.parse` rounds them
   (e.g. `…784` → `…800`) so Undiscord and similar tools DELETE the wrong id and
   get 404 Unknown Message on every row. Quoted strings stay exact.
4. Drops bulk folders purge tools do not need (`Activity`, ads, server emoji binaries, …).
5. Keeps `Account/`, slim `Servers/` metadata, and `README.txt` so the package still validates.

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

### CLI: inactive-only package (recommended for large zips)

For multi-GB packages, prefer the Node script over the browser export:

```bash
bun scripts/filter-inactive-package.mjs ~/Desktop/package.zip ~/Desktop/package-inactive-2y.zip --years=2
```

Then import `package-inactive-2y.zip` in Discrub (Helium → discord.com) and purge.

## Notes

- Processing stays on-device. No server is involved.
- The importer is resilient to minor schema differences by scanning the zip instead of assuming a single rigid file layout.
- Chats with **no timestamps** are not treated as inactive (they stay hidden under “Inactive 2y+”).
- Guild channels you already left often return 403 on delete; that is a Discord API limit, not a packaging bug.
- Discord officially documents the data package at:
  `https://support.discord.com/hc/en-us/articles/360004957991-Your-Discord-Data-Package`
