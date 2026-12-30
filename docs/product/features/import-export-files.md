# Images in import and export (roadmap item 20, gaps I1, I2)

Branch `feat/import-export-files`, from `main` after wave 5. Item 18 (`import-export.md`) moved cards in and out
without their files: the workspace export lists attachments as metadata, Trello uploads stay links, Jira attachments are
skipped. This item moves the FILES too, in the browser only, through the normal attachment upload.

## Decisions (owner, 2026-12-30)

1. **One new dependency: `fflate` 0.8.2** (exact; the 2024 release, not the very recent 0.8.4). Browser only: it is
   imported by `src/app/settings/zip-browser.ts` and nothing under `src/server/` (a unit test checks). The server never
   zips or unzips (128 MB Worker, no platform helper).
2. **Export stays JSON + CSV.** The emailed workspace JSON and the per-board CSV export are unchanged; no Excel or other
   formats. The workspace JSON gains, on each FILE attachment, `id` (the attachment id) and `zipPath` (where the file sits
   in "Download with files"); link attachments keep `url` and get neither.
3. **"Download with files"** (Settings › Import and export › Export the workspace, under a ready export). Same people
   and plan as the workspace export: workspace owners and admins, `features.workspaceExport` (Team). The browser builds
   the ZIP:
   - `workspace.json`: **the finished export's own file**, byte for byte. Chosen over rebuilding it through read routes
     because it is one request instead of hundreds, it is the same file the person was emailed, it already holds the
     `zipPath`s, and the job already bounds it (30 MB, 50,000 cards, truncated cleanly). The cost: a ready export is
     needed first (the button sits on the ready export; with no ready export it is not shown).
   - `boards/<board>.csv`: one per board, made in the browser from the JSON with the board CSV export's columns and its
     formula-safe cells (`src/lib/export-format.ts`, moved from `src/server/` and re-exported there).
   - `files/<board>/<card number>-<card title>/<file name>`: every file attachment of the JSON. Each segment is sanitised
     (`src/lib/zip-paths.ts`: no `/ \ : * ? " < > |`, control characters or `@`, no leading dots, no Windows device
     names, at most 60 characters for a folder and 100 for a file, the extension kept). Two boards with the same name get
     `name (2)`; two files with the same name on one card get `name (2).ext`. The job and the browser use the same
     function, in the same order, so the JSON's `zipPath` is the file's place in the ZIP.
   - `files-skipped.txt` when a file could not be fetched (its path and the reason), also listed on screen.
   - Entries are **STORED** (no compression: images and documents are already compressed).
   - **Links, never bytes through the API**: `POST /workspaces/:id/export/:exportId/file-links` answers short
     `fileUrl()` links (10 minutes) for up to 20 attachment ids at a time, each checked: the requester's own ready
     export, owner/admin, Team, the attachment in the workspace and on a board the requester can read (`readableBoardSql`).
     The browser asks for the next batch only when it needs it. **A JSON answer, not a 302**: in the editor Preview the
     session travels in a header (`siteFetch`), which must never follow a redirect to the storage host; with the link in
     hand the browser fetches it with no credentials and no extra headers. The links live only in memory: never in the
     JSON, a page, the ZIP or a log. The JSON file itself comes the same way (`GET …/:exportId/link`).
   - **Where the ZIP goes**: Chromium (`showSaveFilePicker`) streams it straight to disk (fflate `Zip` +
     `ZipPassThrough`, one file at a time, nothing held in memory but the file being written). Other browsers build it
     in memory. Either way a ZIP is cut into **parts** (`…-part-1.zip`, `-part-2.zip`): at most 1 GB in memory, 3.5 GB on
     disk (fflate writes no ZIP64, so a part stays under 4 GB). Part 1 holds `workspace.json` and the CSVs. A streamed
     part after the first is saved with a "Save part N" button (the browser asks for a click before each save dialog).
   - Before it starts: file count and total size. While it runs: a progress bar (bytes), Cancel. At the end: done (with
     the number of parts) or the error in words, and the list of skipped files.
4. **Import takes ZIP files, unzipped in the BROWSER only** (`src/lib/zip-read.ts` reads the central directory from
   slices of the picked file; one entry at a time is read or inflated):
   - **(a) A Lanefold "Download with files" ZIP** in "Import from a CSV, Jira or Lanefold file": the browser reads
     `workspace.json` (format `lanefold.workspace.v1`), lists its boards (name, cards, files), and imports **one board at
     a time**, chosen in a list, through item 18's CSV/Jira machinery (source `lanefold`, `planFromLanefold`): lists in
     board order (archived lists left out), labels with their colours, cards (title, description, due date, priority,
     done, labels, assignees by NAME, one level of sub-cards, comments as "Originally by …"). Not brought back (said on
     screen as warnings): archived cards, checklists, custom fields, flows, card links, mirrors, start dates, votes.
     A whole-workspace import is cut (one board per run; run it again for the next board). Files are found by the
     JSON's `zipPath`.
   - **(b) A ZIP of attachment files next to a Trello JSON or a Jira CSV**: an optional "Attachment files (ZIP)" field
     once the export file is read. Each file of the ZIP goes to at most ONE attachment and each attachment takes at most
     ONE file. Trello (roadmap item 22, for a Trello Premium export of thousands of cards; we have no sample of its
     folder layout yet, so every plausible layout is tried and nothing is guessed) matches in this order, each pass
     taking only what the earlier ones left:
     1. **Attachment id**: the attachment's 24-hex `id` is in the path, as a folder or part of the file name
        (`<attId>/image.png`, `attachments/<attId>-image.png`, `<attId>_image.png`).
     2. **Card folder**: a folder names exactly one card, by its `id`, `shortLink`, `<idShort>-<name slug>`
        (`12-fix-login`) or its name (`Fix login`, compared as a slug: case, accents and punctuation folded), and that card
        has an attachment of that file name. An id or short link outranks a number + name, which outranks a bare name, so
        a board folder named like some card does not pull files to it.
     3. **Name and size**: the file's name AND its uncompressed size equal an attachment's `name`/`fileName`/URL name and
        `bytes`, every such attachment is on one card, and no attachment of that name on another card has an unknown size.
     4. **Unique name**: every attachment still open with that name is on one card, and the ZIP has no more files of that
        name than those attachments.
     Anything else is skipped and said in plain words ("2 files called image.png could not be matched to a card, so they
     are not attached"), never attached by guess. The summary under the field counts each way (by attachment id, card
     folder, name and size, name only) and the files over the plan's size limit. Only Trello uploads are files
     (`isUpload`, or an address under trello.com `/attachments/`); link attachments stay links. Jira: the file name in
     each `Attachment` cell (`date;author;file name;url`, or the URL's last part), by pass 4 only (unique name). Unmatched and
     ambiguous files are listed and skipped.
   - **(c) A Trello Premium export ZIP alone** (item 22): the Trello file field takes a ZIP too. Its one `*.json` (when a
     card also has a `.json` attachment: the one at the top of the ZIP) is the board, held to the 200 MB JSON cap; the
     rest of the ZIP is matched at once as in (b). Two top-level JSON files: refused, with "pick the board's JSON file".
   - **Big Trello boards** (item 22): the JSON cap is 200 MB; right after `JSON.parse` the export is slimmed to what the
     import reads (`slimTrelloExport`: comment actions only, no plugin data, members, badges or previews). A list over
     500 cards (the server's `MAX_CARDS_PER_LANE`) is split into `Name`, `Name (2)`, `Name (3)`… in card order, each part
     a lane counting toward the 50-lane cap; the dry run names the split lists, and cards of parts past the cap are left
     out with their own warning. Matching 5,000 files to 5,000 cards takes about 25 ms (one pass per way, indexed).
     **Trello: a matched file REPLACES the link attachment** Trello would otherwise get: the link needs a Trello sign-in
     and dies with the Trello board, so keeping both would leave a broken twin next to the real file.
   - Not accepted: Jira's XML system backup ZIP (it holds everyone's email addresses), any other ZIP (said in words).
   - **Every file goes through the normal attachment path**: `POST /boards/:id/import/files` (the attachment upload's
     own type and size rules, `uploadInput` from `card-detail.ts`, then `createUpload`, private), the browser's PUT
     straight to storage (`putFile`), then the existing `POST /attachments/:id/complete` (stored size and type checked,
     the plan's file size again, counters, activity, first image becomes the cover). Before anything is uploaded,
     `POST /workspaces/:id/import/files/check` asks the platform's `storageUsage`: files that do not fit are refused in
     words before the import starts.
   - **Limits, in the browser AND on the server for each file**: at most **5,000 files** and **5 GB** uncompressed per
     ZIP (the server counts what the import already attached: `attachments.import_id`); each file within the plan's
     `maxFileBytes` (else skipped and listed); only the attachment types the server allows (the type comes from the
     extension; the server's rules decide; SVG, HTML and script are refused). The ZIP reader ignores directories, entries
     with `..`, absolute or drive paths, hidden and OS files (`__MACOSX/`, `.DS_Store`, `Thumbs.db`, any segment starting
     with `.`), symlinks, encrypted entries and methods other than stored/deflate; it refuses a ZIP with more than 20,000
     entries or a declared total over 5 GB, an entry whose ratio is over 200:1 above 1 MB, and while inflating it counts
     bytes and stops past the declared size (a lying header) or the plan's file size.
   - **Uploads run 3 at a time**, resumable within the session (Retry sends only what is not done), and idempotent: each
     file has a key (`fileKey(cardExt, zipPath)`), the attachment row keeps `(import_id, import_file)` under a partial
     unique index, so a retried import never attaches the same file twice; a key whose earlier upload never finished is
     replaced (the old row and its stored file go through the `file_deletions` outbox).
5. **Authorization**: imports need write on the target board (the import's own start record, `startRecord`, of THIS
   user, and a card made by that import: `cards (board_id, import_id, external_id)`); export links need a ready export of
   the requester and read access to each card's board. The workspace is in every `where`. The demo admin is refused on
   every write (D11). Rate limits: file links 300 requests an hour (20 links each), import files 6,000 an hour, checks 60
   an hour. No email address in any answer or in the ZIP (CSV names that look like an address become `Member`; paths
   drop `@`).
6. Strings in all 20 catalogs. UI from the kit.
7. **Migration** `20261230170000_attachment_import_key`: `attachments.import_id varchar(40)`, `attachments.import_file
   varchar(64)`, both null, and the partial unique index `attachments_import_file_key (import_id, import_file) WHERE
   import_id IS NOT NULL` (SQL only, like the other partial indexes; it also serves the per-import totals).

## Routes

| Route | Who | What |
| --- | --- | --- |
| `GET /workspaces/:id/export/:exportId/link` | the requester, admin+, Team | `{url}`: a 5-minute link to the export's JSON file |
| `POST /workspaces/:id/export/:exportId/file-links` | the requester, admin+, Team | `{ids: number[1..20]}` → `{links: [{id, url}], missing: [id]}`; 10-minute links; a file the requester cannot read is `missing` |
| `POST /workspaces/:id/import/files/check` | member+ (viewer 403) | `{files, bytes}` → `{maxFileBytes}`; 413 `import_files_too_many` / `import_files_too_big`; 507 `storage_full`; 503 `storage_unavailable` |
| `POST /boards/:id/import/files` | board write, demo refused | `{importId, ext, key, name, contentType, size}` → 201 `{attachmentId, upload}` or 200 `{attachmentId, done: true}` (already attached); 404 when the import or card is not this user's / this board's; 413 over the plan's file size or the import's 5 GB; 409 card full or 5,000 files |

Then `POST /attachments/:id/complete` (existing) finishes each file.

## UI

- `src/app/settings/files-download.tsx`: "Download with files" under a ready export: count and size, Start (save
  dialog on Chromium), progress, Cancel, Save part N, done / error, skipped list.
- `src/app/settings/import-files.tsx`: the "Attachment files (ZIP)" field, the matched / not matched summary, and the
  upload runner with its progress and skipped list; used by the Trello import (`import-export.tsx`) and the CSV/Jira/
  Lanefold import (`import-cards.tsx`), which also takes a `.zip` and then shows a board list instead of the column mapping.
- `src/app/settings/zip-browser.ts`: the fflate wrapper (read an entry, write a ZIP to a stream or to memory parts).

## Edge cases

- An export made before this item has no `id` on its files: the button says to make a new export.
- A truncated export: only the files of the cards in the JSON are downloaded (said on screen, as for the export).
- A file deleted or moved to a board the requester can no longer read between the export and the download: skipped and
  listed.
- A link that expired before its fetch started: asked once more, then skipped.
- Storage refuses a file on PUT (size or type differs): skipped and listed; its unfinished row is removed.
- The same ZIP picked again for a retried import: done files answer `done` and are not uploaded again.
- A card full (50 attachments): the file is skipped and listed.

## What not

- No server-side ZIP, no proxying bytes through `/site-api`, no new export format, no Jira XML backup, no whole-workspace
  import in one run, no checklists/custom fields/links in the Lanefold import, no CRC check of read entries (the
  platform checks the stored size and type at complete).
