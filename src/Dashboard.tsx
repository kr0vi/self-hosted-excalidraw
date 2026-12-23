// The dashboard at `/`: every board as a card (with a generated thumbnail),
// grouped by folder, plus recently modified / recently visited sections.
// Clicking a card opens the board at /b/<path>. Styling: dashboard.css
// (this page lives outside <Excalidraw>, so it carries its own theme vars).
import { exportToBlob } from "@excalidraw/excalidraw";
import type { NonDeleted } from "@excalidraw/excalidraw/element/types";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, boardPath, nameOf, parentOf, type Tree } from "./api";
import { BoardIcon, DashboardIcon, FolderIcon, FolderOpenIcon, FolderPlusIcon, PlusIcon, SearchIcon } from "./icons";
import { type BoardNode, type FolderNode, buildTree, freeName, timeAgo } from "./tree";
import { loadVisits, recordVisit } from "./visits";

const SHORTCUT_HINT = /Mac|iPhone|iPad/i.test(navigator.userAgent) ? "⌘ K" : "Ctrl K";

function initialTheme(): "light" | "dark" {
  try {
    const t = localStorage.getItem("theme");
    if (t === "dark" || t === "light") return t;
  } catch {
    // fall through to the OS preference
  }
  return matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

type Group = { id: string; label: string; boards: BoardNode[] };

function collectGroups(root: FolderNode): Group[] {
  const out: Group[] = [{ id: "", label: "Main", boards: root.boards }];
  const walk = (node: FolderNode) => {
    for (const f of node.folders) {
      out.push({ id: f.id, label: f.id, boards: f.boards });
      walk(f);
    }
  };
  walk(root);
  return out;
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
            const bg = loaded.scene.appState.viewBackgroundColor;
            const blob = await exportToBlob({
              elements: live,
              appState: { exportBackground: true, viewBackgroundColor: typeof bg === "string" ? bg : "#ffffff" },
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
  const searchRef = useRef<HTMLInputElement>(null);

  const refresh = useCallback(async () => {
    try {
      setTree(await api.tree());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    document.title = "Dashboard · Excalidraw";
    void refresh();
  }, [refresh]);

  // Keep the dashboard current while other tabs/agents change boards.
  useEffect(() => {
    const events = new EventSource("/api/events");
    let timer: ReturnType<typeof setTimeout> | undefined;
    events.onmessage = () => {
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
      recordVisit(id);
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
      recordVisit(id);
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
  const recentModified = byUpdatedDesc.slice(0, 8);
  const recentVisited = useMemo(() => {
    const visits = loadVisits();
    const byId = new Map(boards.map((b) => [b.id, b]));
    return Object.entries(visits)
      .filter(([id]) => byId.has(id))
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([id]) => byId.get(id)!);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boards]);
  const groups = useMemo(() => (root ? collectGroups(root) : []), [root]);
  const folders = useMemo(() => (root ? flattenFolders(root) : []), [root]);
  const folderBoards = useMemo(() => (root && selectedFolder ? subtreeBoards(root, selectedFolder) : []), [root, selectedFolder]);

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
              <>
                {recentModified.length > 0 && (
                  <section className="dash-section">
                    <h2>Recently modified</h2>
                    {grid(recentModified)}
                  </section>
                )}
                {recentVisited.length > 0 && (
                  <section className="dash-section">
                    <h2>Recently visited</h2>
                    {grid(recentVisited)}
                  </section>
                )}
                {groups.map(
                  (g) =>
                    g.boards.length > 0 && (
                      <section className="dash-section" key={g.id || "/"}>
                        <h2>{g.label}</h2>
                        {grid(g.boards)}
                      </section>
                    ),
                )}
              </>
            )}
          </>
        )}
      </main>
    </div>
  );
}
