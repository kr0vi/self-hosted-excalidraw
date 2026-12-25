<div align="center">

# Excalidraw Boards

**A self-hosted Excalidraw workspace: a dashboard of every board, boards in folders saved as plain files on your server, and an MCP endpoint so your AI agent can draw on them live.**

[![CI](https://github.com/kr0vi/self-hosted-excalidraw/actions/workflows/ci.yml/badge.svg)](https://github.com/kr0vi/self-hosted-excalidraw/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

</div>

The [Excalidraw](https://excalidraw.com) editor you know, with three things it doesn't do on its own:

- **Dashboard.** `/` lists every board as a card with a live-rendered preview, newest first. Search (`Ctrl+K`) and filter by folder from the sidebar; click a card to open it.
- **Boards.** As many boards as you like, in nested folders, saved on your server as plain `.excalidraw` files. Nothing lives in browser storage, and there is nothing to export.
- **MCP.** An endpoint that lets Claude Code, Cursor, VS Code or any other MCP client read and draw on your boards. A board you have open updates live while the agent draws.

## Quick start

```sh
git clone https://github.com/kr0vi/self-hosted-excalidraw.git
cd self-hosted-excalidraw
docker compose up -d --build
```

Then open **http://localhost:3000** — the dashboard shows every board; click one (or create a new board) and start drawing. Boards are saved in `./data/boards`.

> [!WARNING]
> There is no login. Anyone who can reach the port can read and edit every board. Keep it on your machine or a private network (Tailscale, WireGuard, a VPN). See [self-hosting](docs/self-hosting.md).

<details>
<summary>Without Docker</summary>

Node.js 22 or newer:

```sh
npm install
npm run build
npm start            # http://localhost:3000, boards in ./data
```

For development with hot reload (UI on :5173, API/MCP on :3000):

```sh
npm run dev
```

</details>

## Dashboard & boards

- **Dashboard (`/`)** — every board as a card with a dark rendered preview and its last-edited time, in one *Recently modified* list (newest first). The sidebar has quick search (`Ctrl+K`), a folder filter and folder creation. Cards highlight on hover; click to open.
- **Boards sidebar** (top-left button in the editor, always pinned when open — the canvas UI shifts aside for it): **Dashboard** row back to `/`, search boards (`Ctrl+K`, Enter opens the first match), then your folders and boards as rows with preview thumbnails. Double-click to rename, drag onto a folder to move, right-click / `⋯` for the rest. Deleted boards go to `data/trash/`, not into the void.
- **Board name** sits top-left next to the menu button — click it to rename the board inline.
- **Switching boards is instant:** the editor mounts once and boards swap in place inside it — the toolbar and sidebar never blink or remount; only the content changes.
- **Where you left it:** zoom and pan are remembered per board on the server (`data/viewports/`) and restored exactly when you reopen it. A board with no saved view opens fitted to its content.
- **Autosave** half a second after you stop drawing (at most three seconds during continuous drawing), and on board switch / tab hide. Every board has its own URL, like `/b/Work/Architecture`.
- **Plain files.** `data/boards/Work/Architecture.excalidraw` is exactly what Excalidraw's "Save to disk" writes: open it on excalidraw.com, keep it in git, back it up with `rsync`.
- **Safe to share.** Two tabs, or you and an agent, can edit the same board: changes merge per element, and a save can never drop elements. Earlier versions are kept in `data/history/`.
- **Your shape library** is stored on the server too, so it follows you to every device.

More in [docs/boards.md](docs/boards.md).

## Let your agent draw

![An agent draws a checkout flow on an open board, then adds a cache and recolours a box](docs/images/agent-live.gif)

Add the MCP server to your client. For Claude Code:

```sh
claude mcp add --transport http excalidraw http://localhost:3000/mcp
```

For Cursor, VS Code and others, see [docs/mcp.md](docs/mcp.md#connect-a-client). Then ask:

> *Draw our checkout flow on a new board "Architecture/Checkout flow".*

| Tools | What they do |
|---|---|
| `list_boards`, `read_board` | See which boards exist and what is on one |
| `create_board`, `add_elements` | Draw: shapes with labels, arrows that attach to shapes |
| `update_elements`, `delete_elements` | Move, restyle, relabel or remove elements |
| `search_library` | Find icons in your library (AWS, system design, …) to place by name |
| `move_board`, `drawing_guide` | Rename or move a board; the format guide agents read first |

Agents send ordinary Excalidraw elements with two shortcuts: a `label` on any shape, and arrows that name the shapes they connect. The server routes and binds them, using Excalidraw's own converter:

```json
[
  { "type": "rectangle", "id": "api", "x": 0, "y": 0, "width": 180, "height": 80, "label": "Orders API" },
  { "type": "ellipse", "id": "db", "x": 300, "y": 0, "width": 160, "height": 80, "label": "Postgres" },
  { "type": "arrow", "start": { "id": "api" }, "end": { "id": "db" }, "label": "insert" }
]
```

More in [docs/mcp.md](docs/mcp.md).

## Configuration

| Variable | Default | What it does |
|---|---|---|
| `PORT` | `3000` | Port the server listens on |
| `DATA_DIR` | `./data` (`/data` in Docker) | Boards, viewports, trash, history and the library |
| `PUBLIC_URL` | `http://localhost:$PORT` | URL you open the app at (board links in MCP results) |
| `ALLOWED_HOSTS` | — | Extra host names the server answers to (DNS-rebinding guard) |

## Development

```sh
npm run dev        # UI on :5173 with hot reload, API/MCP on :3000
npm run typecheck
npm run build      # production build (client + server)
npm test           # unit tests (after build: converter tests use the built worker)
node scripts/mcp-smoke.mjs http://localhost:3000/mcp
```

See [docs/development.md](docs/development.md) for how the code is laid out.

## Docs

- [Boards](docs/boards.md): dashboard, folders, autosave, merging, history, trash and the library
- [MCP](docs/mcp.md): connecting clients, the tools, the element format, library icons
- [Self-hosting](docs/self-hosting.md): Docker, reverse proxies, security, backups, configuration
- [Development](docs/development.md): code layout, running locally, tests

## Credits

Forked from [yashagw/excalidraw-boards](https://github.com/yashagw/excalidraw-boards) (MIT — see [LICENSE](LICENSE), copyright Yash Agarwal). Built on [Excalidraw](https://github.com/excalidraw/excalidraw): the editor is the official `@excalidraw/excalidraw` package, not a fork. The drawing guide agents read is adapted from the official [excalidraw-mcp](https://github.com/excalidraw/excalidraw-mcp). Both are MIT licensed, and so is this project.
