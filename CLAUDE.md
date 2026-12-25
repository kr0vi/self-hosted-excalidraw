# excalidraw-boards

Excalidraw with boards in folders saved on the server, plus an MCP endpoint for
agents. README.md is the user-facing summary; docs/ has the details.

Built on the published `@excalidraw/excalidraw` package on purpose, not on a
fork of the excalidraw repo or a third-party wrapper: an upgrade is a version
bump. Do not vendor or patch the package.

## Layout

- `src/` — the web app (Vite + React). Routes: `/` is the dashboard
  (`Dashboard.tsx`: every board as a card with an `exportToBlob` thumbnail in
  one Recently modified section, newest first; sidebar folders filter it; a
  Recent activity panel shows SSE board events live while open — no stored
  history, nothing fabricated);
  `/b/...` is `BoardView` in `App.tsx`, which mounts
  `<Excalidraw>` **once**; switching boards swaps the scene in place inside
  the same editor (`BoardSession.loadIntoEditor`: `updateScene` +
  `history.clear()`), so the toolbar and Boards sidebar (`BoardsPanel.tsx`)
  never remount or blink. `session.ts` is all sync logic for one open board.
  Leaving for the dashboard unmounts `BoardView`, whose cleanup closes the
  session as a backstop to the flush in `open()`'s dashboard navigation.
- `server/` — Express. `store.ts` (files, one write queue, events, history), `scene.ts`
  (file format, merge), `edit.ts` (what MCP tools do to a scene), `library.ts`
  (placing library icons for agents), `mcp.ts` (tool definitions), `guide.ts`
  (the drawing guide agents read), `index.ts` (routes).
- `server/convert-worker.ts` runs Excalidraw's own `convertToExcalidrawElements`
  in a worker thread, with `dom-shim.ts` faking just enough browser. The shim
  must never load in the main thread: Express and the MCP SDK would see a fake
  `window`. Node cannot import the package as published (a JSON import without
  an import attribute), so the server is bundled by `vite.server.config.ts`.

## Invariants

- **A board is a plain `.excalidraw` file.** Keep it openable on excalidraw.com:
  standard top-level shape, no extra fields. Ids are paths without the extension.
- **Merging is per element**, Excalidraw's rule: higher `version` wins, then
  lower `versionNonce`. Every change to an element must bump both (`bump()` in
  scene.ts). Deletes are tombstones (`isDeleted: true`) kept for 7 days.
- **A save never removes an element by leaving it out.** Every save is merged
  (`mergeElements`); only a newer tombstone deletes. This is the guard against
  the 0.1.4 data loss: a board the user had just left saved its unmounted,
  empty editor over three boards. Do not reintroduce a "take the save as-is"
  path. As a consequence "Open" (replace the scene from a file) is not in the
  menu: it would merge, not replace.
- **A left board is closed** (`BoardSession.close()`, called in `open()` while
  the shared editor still shows the old board, before `loadIntoEditor()` swaps
  the scene). A closed session never reads its editor (it now shows another
  board), saves from it, or reports status — that is also what makes the swap's
  `onChange` harmless: it still reaches the old session's handler and is ignored.
- **History**: before overwriting a board the store copies the old file to
  `$DATA_DIR/history/<board>/<time>.excalidraw`, at most every 10 minutes,
  newest 50 kept. Restore = copy one back over the board.
- **z-order is the fractional `index`.** Server-added elements get keys above the
  board's highest (`fractional-indexing`, the same library Excalidraw uses).
- **The Boards sidebar docks left, always pinned when open**, by CSS only
  (`app.css` mirrors Excalidraw's right sidebar (floating in its reserved
  strip) and shifts `.layer-ui__wrapper` right; the trigger is moved to the
  top-left the same way). No `Sidebar.Header` (no pin/close buttons or
  separator; the panel starts with its Dashboard row and the top-left button
  toggles it). Do not patch the package for this. `session.ts` view math
  (`viewFor`/`visibleArea`) assumes the left-hand space.
- **Viewport (zoom/pan) is server-side per-board state, not part of the file**:
  `data/viewports/<sha256(board id)>.viewport.json` (flat and hashed, so no
  folder name can clash with a sidecar) via `PUT /api/board/viewport`, returned
  by `GET /api/board` and restored on open in `session.ts` (fit-to-content only
  when none saved, or the sidecar is unreadable — any read error is "no view").
  Pan/zoom-only changes save just the sidecar — no board-file rewrite, no SSE
  event, and another tab's viewport is never applied live; a failed viewport
  save never affects the board save's status or retries its PUT. The sidecar
  moves/trashes with the board (folder moves rename each board's sidecar;
  trashes go to `trash/viewports/`) in `store.move`/`remove`, and `create`
  clears any stale sidecar.
- **Host allowlist** (`ALLOWED_HOSTS` in index.ts): requests whose Host is not
  localhost, `PUBLIC_URL`'s host or listed in `ALLOWED_HOSTS` get 403. With no
  login, this is the defence against DNS rebinding; keep it in front of every route.
- **Events**: `board` (with `by` = tab id or `mcp`, and `focus` ids for agent
  edits), `tree`, `moved`, `deleted`, over SSE at `/api/events`. A tab ignores
  its own `board` events.
- Server-side text sizes are estimates (`geometry.ts`), tuned wide. Rendering is
  still correct: Excalidraw positions text from x/y and alignment.
- **Library icons for agents**: `{ "type": "library", "name": "AWS: Lambda" }` in
  add_elements copies the item from the user's library (`library.excalidrawlib`)
  with fresh ids into one group; the largest shape takes the agent's id and
  `customData.libraryMain`, every part gets `customData.library`. Move, relabel
  and delete act on the whole icon; read_board shows it as one entry. Items of
  packs without per-item names are named from their own text.

## Checks

`npm run typecheck`, `npm test` (after `npm run build`: the converter tests use
the built worker), and `node scripts/mcp-smoke.mjs <url>/mcp` against a server.
UI changes: look at it in a browser; the editor is canvas-based and only a real
render shows layout problems. After any change to session.ts or App.tsx, switch
between boards that have content (with the pointer moving) and check the
board files afterwards: that is how the 0.1.4 data loss would have been caught.
