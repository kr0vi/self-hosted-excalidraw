// The dashboard at `/`: every board as a card (with a generated thumbnail)
// in one Recently modified section, newest first. The sidebar folders filter
// narrows it to a folder. Clicking a card opens the board at /b/<path>.
// Styling: dashboard.css (outside <Excalidraw>, so it carries its own vars).
import { exportToBlob } from "@excalidraw/excalidraw";
import type { NonDeleted } from "@excalidraw/excalidraw/element/types";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, boardPath, nameOf, parentOf, type ServerEvent, type Tree } from "./api";
import { BoardIcon, DashboardIcon, FolderIcon, FolderOpenIcon, FolderPlusIcon, PlusIcon, SearchIcon } from "./icons";
import { type BoardNode, type FolderNode, buildTree, freeName, timeAgo } from "./tree";

const SHORTCUT_HINT = /Mac|iPhone|iPad/i.test(navigator.userAgent) ? "⌘ K" : "Ctrl K";

/** Flip a hex color's lightness (HSL): #1e1e1e ↔ near-white, pastels ↔ dark tones. */
function invertLightness(color: unknown): string {
  if (typeof color !== "string") return "#1e1e1e";
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim());
  if (!m) return color;
  let hex = m[1];
  if (hex.length === 3) hex = [...hex].map((c) => c + c).join("");
  const r = parseInt(hex.slice(0, 2), 16) / 255;
  const g = parseInt(hex.slice(2, 4), 16) / 255;
  const b = parseInt(hex.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = 1 - (max + min) / 2;
  const d = max - min;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * ((max + min) / 2) - 1));
  let h = 0;
  if (d !== 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const mm = l - c / 2;
  const [rr, gg, bb] =
    h < 60
      ? [c, x, 0]
      : h < 120
        ? [x, c, 0]
        : h < 180
          ? [0, c, x]
          : h < 240
            ? [0, x, c]
            : h < 300
              ? [x, 0, c]
              : [c, 0, x];
  const toHex = (v: number) => Math.round((v + mm) * 255).toString(16).padStart(2, "0");
  return `#${toHex(rr)}${toHex(gg)}${toHex(bb)}`;
}

/** One live activity entry (see the SSE effect in Dashboard). Session-only:
 *  there is no stored activity history in this app, so nothing is fabricated. */
type ActivityItem = { key: number; boardId?: string; title: string; text: string; by?: string; at: number };

function initialTheme(): "light" | "dark" {
  try {
    const t = localStorage.getItem("theme");
    if (t === "dark" || t === "light") return t;
  } catch {
    // fall through to the OS preference
  }
  return matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function flattenFolders(root: FolderNode): { id: string; name: string; depth: number; count: number }[] {
  const out: { id: string; name: string; depth: number; count: number }[] = [];
  const walk = (node: FolderNode, depth: number) => {
    for (const f of node.folders) {
      out.push({ id: f.id, name: f.name, depth, count: f.count });
      walk(f, depth + 1);
    }
  };
  walk(root, 0);
  return out;
}

function subtreeBoards(root: FolderNode, folderId: string): BoardNode[] {
  const find = (node: FolderNode): FolderNode | null => {
    if (node.id === folderId) return node;
    for (const f of node.folders) {
      const hit = find(f);
      if (hit) return hit;
    }
    return null;
  };
  const node = find(root);
  if (!node) return [];
  const out: BoardNode[] = [];
  const walk = (n: FolderNode) => {
    out.push(...n.boards);
    n.folders.forEach(walk);
  };
  walk(node);
  return out;
}

/** A rendered preview of a board, generated lazily when its card nears the viewport. */
function BoardCard({ board, onOpen }: { board: BoardNode; onOpen(id: string): void }) {
  const [thumb, setThumb] = useState<string | null>(null);
  const ref = useRef<HTMLAnchorElement>(null);
  const urlRef = useRef<string | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let cancelled = false;
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries[0].isIntersecting) return;
        io.disconnect();
        void (async () => {
          try {
            const loaded = await api.board(board.id);
            const live = loaded.scene.elements.filter((e): e is NonDeleted<typeof e> => !e.isDeleted);
            if (!live.length || cancelled) return;
            // Dark previews regardless of the board's saved background: invert
            // each color's lightness (black strokes become light, pastel fills
            // become dark) and export onto a dark canvas. Images are untouched.
            const blob = await exportToBlob({
              elements: live.map((e) => ({
                ...e,
                strokeColor: invertLightness(e.strokeColor),
                backgroundColor: e.backgroundColor === "transparent" ? e.backgroundColor : invertLightness(e.backgroundColor),
              })),
              appState: { exportBackground: true, viewBackgroundColor: "#121212" },
              files: loaded.scene.files,
              mimeType: "image/png",
              maxWidthOrHeight: 560,
              exportPadding: 24,
            });
            if (cancelled) return;
            const url = URL.createObjectURL(blob);
            urlRef.current = url;
            setThumb(url);
          } catch {
            // No preview (empty board, export hiccup): the placeholder tile stays.
          }
        })();
      },
      { rootMargin: "240px" },
    );
    io.observe(el);
    return () => {
      cancelled = true;
      io.disconnect();
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    };
  }, [board.id]);

  return (
    <a
      ref={ref}
      className="dash-card"
      href={boardPath(board.id)}
      title={`Updated ${new Date(board.updated).toLocaleString()}`}
      onClick={(e) => {
        // Plain left-click navigates in-app; modified clicks keep native behaviour.
        if (e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
          e.preventDefault();
          onOpen(board.id);
        }
      }}>
      <span className="dash-thumb">
        {thumb ? <img src={thumb} alt="" /> : <span className="dash-thumb-placeholder">{BoardIcon}</span>}
        <span className="dash-time">{timeAgo(board.updated)}</span>
      </span>
      <span className="dash-card-name">{board.name}</span>
      <span className="dash-card-sub">{parentOf(board.id) || "Main"}</span>
    </a>
  );
}

export function Dashboard({ onOpenBoard }: { onOpenBoard(id: string): void }) {
  const [theme] = useState(initialTheme);
  const [tree, setTree] = useState<Tree | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [selectedFolder, setSelectedFolder] = useState<string | null>(null);
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [folderDraft, setFolderDraft] = useState("");
  const [tipVisible, setTipVisible] = useState(true);
  const [activity, setActivity] = useState<ActivityItem[]>([]);
  const searchRef = useRef<HTMLInputElement>(null);
  const activitySeq = useRef(0);
  /** Board ids as of the last tree fetch: distinguishes created from edited. */
  const knownBoardIds = useRef<Set<string> | null>(null);

  const refresh = useCallback(async () => {
    try {
      const t = await api.tree();
      setTree(t);
      knownBoardIds.current = new Set(t.boards.map((b) => b.id));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    document.title = "Dashboard · Excalidraw";
    void refresh();
  }, [refresh]);

  // Keep the dashboard current while other tabs/agents change boards, and
  // record those changes (live only) in the Recent activity panel. Edit
  // saves for the same board coalesce into one entry, moved to the top.
  useEffect(() => {
    const events = new EventSource("/api/events");
    let timer: ReturnType<typeof setTimeout> | undefined;
    const record = (e: ServerEvent) => {
      const at = Date.now();
      const known = knownBoardIds.current;
      if (e.type === "board") {
        if (known && !known.has(e.id)) {
          known.add(e.id);
          setActivity((prev) => [{ key: ++activitySeq.current, boardId: e.id, title: nameOf(e.id), text: "created", by: e.by === "mcp" ? "via MCP" : undefined, at }, ...prev].slice(0, 50));
        } else {
          setActivity((prev) => [
            { key: ++activitySeq.current, boardId: e.id, title: nameOf(e.id), text: "edited", by: e.by === "mcp" ? "via MCP" : "in another tab", at },
            ...prev.filter((a) => !(a.boardId === e.id && a.text === "edited")),
          ].slice(0, 50));
        }
      } else if (e.type === "moved") {
        if (e.kind === "board") {
          known?.delete(e.from);
          known?.add(e.to);
        }
        setActivity((prev) =>
          [
            {
              key: ++activitySeq.current,
              boardId: e.kind === "board" ? e.to : undefined,
              title: nameOf(e.to),
              text: e.kind === "board" ? (parentOf(e.from) === parentOf(e.to) ? "renamed" : "moved") : "folder moved",
              at,
            },
            ...prev,
          ].slice(0, 50),
        );
      } else if (e.type === "deleted") {
        if (e.kind === "board") known?.delete(e.id);
        setActivity((prev) =>
          [{ key: ++activitySeq.current, title: nameOf(e.id), text: e.kind === "board" ? "deleted" : "folder deleted", at }, ...prev].slice(0, 50),
        );
      }
    };
    events.onmessage = (msg) => {
      try {
        record(JSON.parse(msg.data) as ServerEvent);
      } catch {
        // not an activity event we understand: the refresh below still runs
      }
      clearTimeout(timer);
      timer = setTimeout(() => void refresh(), 400);
    };
    return () => {
      clearTimeout(timer);
      events.close();
    };
  }, [refresh]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
      }
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);

  const openBoard = useCallback(
    (id: string) => {
      onOpenBoard(id);
    },
    [onOpenBoard],
  );

  const createBoard = useCallback(async () => {
    if (!tree) return;
    const folder = selectedFolder ?? "";
    const taken = tree.boards.filter((b) => parentOf(b.id) === folder).map((b) => nameOf(b.id));
    try {
      const { id } = await api.createBoard(folder, freeName("Untitled", taken));
      onOpenBoard(id);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [tree, selectedFolder, onOpenBoard]);

  const commitFolder = useCallback(async () => {
    const name = folderDraft.trim();
    setCreatingFolder(false);
    setFolderDraft("");
    if (!name) return;
    try {
      const { id } = await api.createFolder("", name);
      setSelectedFolder(id);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [folderDraft, refresh]);

  const root = useMemo(() => (tree ? buildTree(tree) : null), [tree]);
  const boards: BoardNode[] = useMemo(
    () => (tree ? tree.boards.map((b) => ({ id: b.id, name: nameOf(b.id), updated: b.updated })) : []),
    [tree],
  );
  const byUpdatedDesc = useMemo(() => [...boards].sort((a, b) => b.updated - a.updated), [boards]);
  const folders = useMemo(() => (root ? flattenFolders(root) : []), [root]);
  const folderBoards = useMemo(() => (root && selectedFolder ? subtreeBoards(root, selectedFolder) : []), [root, selectedFolder]);

  const activityGroups = useMemo(() => {
    const groups = new Map<string, { label: string; items: ActivityItem[] }>();
    const today = new Date().toDateString();
    const yesterday = new Date(Date.now() - 86_400_000).toDateString();
    for (const a of activity) {
      const d = new Date(a.at);
      const key = d.toDateString();
      const label = key === today ? "Today" : key === yesterday ? "Yesterday" : d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
      const group = groups.get(key) ?? { label, items: [] };
      group.items.push(a);
      groups.set(key, group);
    }
    return [...groups.values()];
  }, [activity]);

  const needle = query.trim().toLowerCase();
  const results = useMemo(
    () => (needle ? byUpdatedDesc.filter((b) => b.id.toLowerCase().includes(needle)) : []),
    [needle, byUpdatedDesc],
  );

  const grid = (list: BoardNode[]) => (
    <div className="dash-grid">
      {list.map((b) => (
        <BoardCard key={b.id} board={b} onOpen={openBoard} />
      ))}
    </div>
  );

  const heading = needle ? `Results for “${query.trim()}”` : selectedFolder ? selectedFolder : "Dashboard";

  return (
    <div className="dashboard" data-theme={theme}>
      <aside className="dash-sidebar">
        <div className="dash-brand">
          <span className="dash-brand-tile">{DashboardIcon}</span>
          <span className="dash-brand-name">Boards</span>
        </div>
        <div className="dash-searchrow">
          <label className="dash-search">
            {SearchIcon}
            <input
              ref={searchRef}
              value={query}
              placeholder="Quick search"
              aria-label="Search boards"
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") setQuery("");
                if (e.key === "Enter" && results[0]) openBoard(results[0].id);
              }}
            />
            <kbd className="dash-kbd">{SHORTCUT_HINT}</kbd>
          </label>
        </div>
        <nav className="dash-nav">
          <button type="button" className={`dash-navrow${!selectedFolder && !needle ? " is-active" : ""}`} onClick={() => setSelectedFolder(null)}>
            {DashboardIcon}
            <span>Dashboard</span>
          </button>
        </nav>
        <div className="dash-folders-head">
          <span>Folders</span>
          <button
            type="button"
            className="dash-icon-btn dash-icon-btn-primary"
            title="New folder"
            aria-label="New folder"
            onClick={() => {
              setCreatingFolder(true);
              setFolderDraft(freeName("New folder", folders.map((f) => f.name)));
            }}>
            {PlusIcon}
          </button>
        </div>
        {creatingFolder && (
          <input
            className="dash-folder-input"
            value={folderDraft}
            aria-label="Folder name"
            autoFocus
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => setFolderDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void commitFolder();
              if (e.key === "Escape") {
                setCreatingFolder(false);
                setFolderDraft("");
              }
            }}
            onBlur={() => {
              if (creatingFolder) void commitFolder();
            }}
          />
        )}
        <div className="dash-folders-list">
          <button
            type="button"
            className={`dash-folder-row${selectedFolder === null ? " is-active" : ""}`}
            onClick={() => setSelectedFolder(null)}>
            <span className="dash-folder-icon">{FolderOpenIcon}</span>
            <span className="dash-folder-name">All boards</span>
            <span className="dash-folder-count">{boards.length || ""}</span>
          </button>
          {folders.map((f) => (
            <button
              key={f.id}
              type="button"
              className={`dash-folder-row${selectedFolder === f.id ? " is-active" : ""}`}
              style={{ paddingLeft: `${12 + f.depth * 14}px` }}
              onClick={() => setSelectedFolder(f.id)}>
              <span className="dash-folder-icon">{selectedFolder === f.id ? FolderOpenIcon : FolderIcon}</span>
              <span className="dash-folder-name">{f.name}</span>
              <span className="dash-folder-count">{f.count || ""}</span>
            </button>
          ))}
        </div>
        <div className="dash-sidebar-foot">
          {tree ? `${boards.length} board${boards.length === 1 ? "" : "s"} · ${folders.length} folder${folders.length === 1 ? "" : "s"}` : ""}
        </div>
      </aside>

      <main className="dash-main">
        <header className="dash-header">
          <span className="dash-header-icon">{DashboardIcon}</span>
          <h1>{heading}</h1>
          <button type="button" className="dash-btn-primary" onClick={() => void createBoard()}>
            {PlusIcon}
            <span>New board</span>
          </button>
        </header>

        {error && <div className="dash-error" role="alert">{error}</div>}

        {!tree && !error && <p className="dash-loading">Loading…</p>}

        {tree && (
          <>
            {tipVisible && !needle && !selectedFolder && (
              <div className="dash-tip">
                <span>
                  <strong>Tip:</strong> Let your AI assistant draw for you — connect an MCP client to this server’s <code>/mcp</code> endpoint.
                </span>
                <button type="button" className="dash-tip-close" aria-label="Dismiss tip" onClick={() => setTipVisible(false)}>
                  ×
                </button>
              </div>
            )}

            {needle ? (
              <section className="dash-section">
                {results.length ? (
                  grid(results)
                ) : (
                  <p className="dash-empty">No board matches “{query.trim()}”.</p>
                )}
              </section>
            ) : selectedFolder ? (
              <section className="dash-section">
                {folderBoards.length ? (
                  grid(folderBoards)
                ) : (
                  <div className="dash-emptybox">
                    <p>No boards in this folder yet.</p>
                    <button type="button" className="dash-btn-primary" onClick={() => void createBoard()}>
                      {PlusIcon}
                      <span>New board here</span>
                    </button>
                  </div>
                )}
              </section>
            ) : boards.length === 0 ? (
              <div className="dash-emptybox">
                <span className="dash-empty-icon">{BoardIcon}</span>
                <h2>No boards yet</h2>
                <p>Create your first board to start drawing — or ask your agent to.</p>
                <button type="button" className="dash-btn-primary" onClick={() => void createBoard()}>
                  {PlusIcon}
                  <span>New board</span>
                </button>
              </div>
            ) : (
              <section className="dash-section">
                <h2>Recently modified</h2>
                {grid(byUpdatedDesc)}
              </section>
            )}
          </>
        )}
      </main>

      <aside className="dash-activity" aria-label="Recent activity">
        <h2>Recent activity</h2>
        {activityGroups.length === 0 ? (
          <p className="dash-activity-empty">Nothing yet — board changes made while this page is open will show up here.</p>
        ) : (
          activityGroups.map((g) => (
            <div className="dash-activity-group" key={g.label}>
              <h3>{g.label}</h3>
              <div className="dash-activity-list">
                {g.items.map((a) => (
                  <div className="dash-activity-item" key={a.key}>
                    <p className="dash-activity-text">
                      <span className="dash-activity-title">{a.title}</span> {a.text}
                    </p>
                    <p className="dash-activity-meta">
                      {a.by ? `${a.by} · ` : ""}
                      {timeAgo(a.at)}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          ))
        )}
      </aside>
    </div>
  );
}
