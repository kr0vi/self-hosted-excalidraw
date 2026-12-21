// Boards are plain .excalidraw files in nested folders. Every write goes through
// one queue, so a browser save, an MCP edit and a move can never interleave.
import { createHash, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import path from "node:path";
import { HttpError } from "./errors.ts";
import { BOARD_EXT, parentOf } from "./paths.ts";
import { type Element, type Scene, emptyScene, mergeElements, parseScene, prune, serializeScene } from "./scene.ts";

export type Kind = "board" | "folder";

export type StoreEvent =
  | { type: "board"; id: string; etag: string; by: string; focus?: string[] }
  | { type: "tree" }
  | { type: "moved"; kind: Kind; from: string; to: string }
  | { type: "deleted"; kind: Kind; id: string };

export type Tree = {
  folders: string[];
  boards: { id: string; updated: number; size: number }[];
};

export type SaveInput = {
  elements: Element[];
  appState?: Record<string, unknown>;
  files?: Scene["files"];
};

/** Where the user left a board (zoom/pan). Kept server-side per board, outside
 *  the .excalidraw file, so the file stays a plain Excalidraw scene. */
export type Viewport = { zoom: number; scrollX: number; scrollY: number };

export function isViewport(value: unknown): value is Viewport {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.zoom === "number" &&
    Number.isFinite(v.zoom) &&
    v.zoom > 0 &&
    typeof v.scrollX === "number" &&
    Number.isFinite(v.scrollX) &&
    typeof v.scrollY === "number" &&
    Number.isFinite(v.scrollY)
  );
}

const VIEWPORT_EXT = ".viewport.json";

// Before a board is overwritten, its previous version is copied to history/<board>/,
// at most once per SNAPSHOT_EVERY_MS, keeping the newest HISTORY_KEEP. A safety net
// for a bad write: restore by copying a snapshot back over the board.
const SNAPSHOT_EVERY_MS = 10 * 60 * 1000;
const HISTORY_KEEP = 50;

const etagOf = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);

export class Store {
  readonly events = new EventEmitter();
  readonly boardsDir: string;
  readonly trashDir: string;
  readonly libraryFile: string;
  readonly historyDir: string;
  readonly viewportsDir: string;
  readonly source: string;
  private queue: Promise<unknown> = Promise.resolve();
  private lastSnapshot = new Map<string, number>();

  constructor(dataDir: string, source: string) {
    this.boardsDir = path.join(dataDir, "boards");
    this.trashDir = path.join(dataDir, "trash");
    this.historyDir = path.join(dataDir, "history");
    this.viewportsDir = path.join(dataDir, "viewports");
    this.libraryFile = path.join(dataDir, "library.excalidrawlib");
    this.source = source;
    this.events.setMaxListeners(0);
  }

  async init() {
    await fs.mkdir(this.boardsDir, { recursive: true });
    await fs.mkdir(this.trashDir, { recursive: true });
    await fs.mkdir(this.viewportsDir, { recursive: true });
  }

  private file(id: string) {
    return path.join(this.boardsDir, ...id.split("/")) + BOARD_EXT;
  }

  private dir(id: string) {
    return id ? path.join(this.boardsDir, ...id.split("/")) : this.boardsDir;
  }

  // Flat, named by a hash of the board id: a folder's name can then never
  // clash with a viewport file (a folder "A.viewport.json" beside board "A"
  // used to make viewports/A.viewport.json a directory).
  private viewportFile(id: string) {
    return path.join(this.viewportsDir, createHash("sha256").update(id).digest("hex") + VIEWPORT_EXT);
  }

  /** Every board id at or under a board/folder, captured before a move/trash renames the tree. */
  private async boardIdsUnder(kind: Kind, id: string): Promise<string[]> {
    if (kind === "board") return [id];
    const out: string[] = [];
    const walk = async (dirId: string) => {
      for (const entry of await fs.readdir(this.dir(dirId), { withFileTypes: true })) {
        if (entry.name.startsWith(".")) continue;
        const child = dirId ? `${dirId}/${entry.name}` : entry.name;
        if (entry.isDirectory()) await walk(child);
        else if (entry.isFile() && entry.name.endsWith(BOARD_EXT)) out.push(child.slice(0, -BOARD_EXT.length));
      }
    };
    await walk(id);
    return out;
  }

  /** Rename one board's viewport sidecar (best effort: it is only a view). Any stale
   *  file at the destination is cleared first, so a recreated board never resurrects it. */
  private async moveViewport(from: string, to: string) {
    const dst = this.viewportFile(to);
    try {
      await fs.rm(dst, { force: true });
      await fs.rename(this.viewportFile(from), dst);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") console.error(`moving viewport of "${from}" failed:`, err);
    }
  }

  private emit(event: StoreEvent) {
    this.events.emit("event", event);
  }

  private serial<T>(op: () => Promise<T>): Promise<T> {
    const run = this.queue.then(op, op);
    this.queue = run.catch(() => {});
    return run;
  }

  private async snapshot(id: string) {
    const now = Date.now();
    if (now - (this.lastSnapshot.get(id) ?? 0) < SNAPSHOT_EVERY_MS) return;
    const dir = path.join(this.historyDir, ...id.split("/"));
    try {
      await fs.mkdir(dir, { recursive: true });
      await fs.copyFile(this.file(id), path.join(dir, `${new Date(now).toISOString().replace(/[:.]/g, "-")}${BOARD_EXT}`));
      this.lastSnapshot.set(id, now);
      const old = (await fs.readdir(dir)).filter((f) => f.endsWith(BOARD_EXT)).sort();
      for (const f of old.slice(0, -HISTORY_KEEP)) await fs.rm(path.join(dir, f));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") console.error(`history snapshot of "${id}" failed:`, err);
    }
  }

  async tree(): Promise<Tree> {
    const tree: Tree = { folders: [], boards: [] };
    const walk = async (dirId: string) => {
      const entries = await fs.readdir(this.dir(dirId), { withFileTypes: true });
      for (const entry of entries) {
        if (entry.name.startsWith(".")) continue;
        const id = dirId ? `${dirId}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          tree.folders.push(id);
          await walk(id);
        } else if (entry.isFile() && entry.name.endsWith(BOARD_EXT)) {
          const stat = await fs.stat(path.join(this.dir(dirId), entry.name));
          tree.boards.push({ id: id.slice(0, -BOARD_EXT.length), updated: stat.mtimeMs, size: stat.size });
        }
      }
    };
    await walk("");
    return tree;
  }

  async exists(id: string): Promise<boolean> {
    return fs.stat(this.file(id)).then(
      (s) => s.isFile(),
      () => false,
    );
  }

  async read(id: string): Promise<{ scene: Scene; etag: string }> {
    let text: string;
    try {
      text = await fs.readFile(this.file(id), "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") throw new HttpError(404, `no board "${id}"`);
      throw err;
    }
    return { scene: parseScene(text), etag: etagOf(text) };
  }

  /** The saved zoom/pan for a board, or null if none was ever saved. Any read
   *  problem (missing, corrupt, unreadable) is treated as none: the client then
   *  fits the content, as before — a broken sidecar must never stop a board opening. */
  async readViewport(id: string): Promise<Viewport | null> {
    try {
      const data: unknown = JSON.parse(await fs.readFile(this.viewportFile(id), "utf8"));
      return isViewport(data) ? { zoom: data.zoom, scrollX: data.scrollX, scrollY: data.scrollY } : null;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") console.error(`reading viewport of "${id}" failed:`, err);
      return null;
    }
  }

  /** Remember where the user left a board. Viewport only: the .excalidraw file,
   *  its history and other tabs are untouched (no event is emitted). */
  saveViewport(id: string, viewport: Viewport): Promise<void> {
    return this.serial(async () => {
      if (!isViewport(viewport)) throw new HttpError(400, "viewport must be { zoom, scrollX, scrollY } numbers, zoom > 0");
      if (!(await this.exists(id))) throw new HttpError(404, `no board "${id}"`);
      const target = this.viewportFile(id);
      await fs.mkdir(path.dirname(target), { recursive: true });
      const tmp = path.join(path.dirname(target), `.${path.basename(target)}.${randomUUID()}.tmp`);
      try {
        await fs.writeFile(tmp, JSON.stringify({ zoom: viewport.zoom, scrollX: viewport.scrollX, scrollY: viewport.scrollY }));
        await fs.rename(tmp, target);
      } catch (err) {
        await fs.rm(tmp, { force: true }).catch(() => {});
        throw err;
      }
    });
  }

  private async write(id: string, scene: Scene): Promise<string> {
    const text = serializeScene(scene);
    const target = this.file(id);
    await this.snapshot(id);
    // Write a hidden temp file next to the target, then rename: a reader sees the old file or the new one, never half.
    const tmp = path.join(path.dirname(target), `.${path.basename(target)}.${randomUUID()}.tmp`);
    try {
      await fs.writeFile(tmp, text);
      await fs.rename(tmp, target);
    } catch (err) {
      await fs.rm(tmp, { force: true }).catch(() => {});
      throw err;
    }
    return etagOf(text);
  }

  create(id: string, by: string, scene: Scene = emptyScene(this.source)): Promise<{ etag: string }> {
    return this.serial(async () => {
      if (await this.exists(id)) throw new HttpError(409, `a board named "${id}" already exists`);
      await fs.mkdir(this.dir(parentOf(id)), { recursive: true });
      // A new board starts with no saved view, even if a stale sidecar was left behind.
      await fs.rm(this.viewportFile(id), { force: true }).catch((err) => console.error(`clearing stale viewport of "${id}" failed:`, err));
      const etag = await this.write(id, scene);
      this.emit({ type: "tree" });
      this.emit({ type: "board", id, etag, by });
      return { etag };
    });
  }

  /** A browser save, merged per element. Returns the merged scene when it differs from what the browser sent. */
  save(id: string, input: SaveInput, by: string): Promise<{ etag: string; merged: Scene | null }> {
    return this.serial(async () => {
      const current = await this.read(id);
      const { elements, tookStored } = mergeElements(current.scene.elements, input.elements);
      const next = prune({
        ...current.scene,
        source: this.source,
        elements,
        appState: input.appState ?? current.scene.appState,
        files: { ...current.scene.files, ...input.files },
      });
      const etag = await this.write(id, next);
      if (etag !== current.etag) this.emit({ type: "board", id, etag, by });
      return { etag, merged: tookStored ? next : null };
    });
  }

  /** A read-modify-write of one board (the MCP tools use this). */
  update<T>(
    id: string,
    by: string,
    edit: (scene: Scene) => Promise<{ scene: Scene; result: T; focus?: string[] }>,
  ): Promise<{ etag: string; scene: Scene; result: T }> {
    return this.serial(async () => {
      const current = await this.read(id);
      const { scene, result, focus } = await edit(current.scene);
      const next = prune({ ...scene, source: this.source });
      const etag = await this.write(id, next);
      if (etag !== current.etag) this.emit({ type: "board", id, etag, by, focus });
      return { etag, scene: next, result };
    });
  }

  createFolder(id: string): Promise<void> {
    return this.serial(async () => {
      const dir = this.dir(id);
      const exists = await fs.stat(dir).then(
        () => true,
        () => false,
      );
      if (exists) throw new HttpError(409, `a folder named "${id}" already exists`);
      await fs.mkdir(dir, { recursive: true });
      this.emit({ type: "tree" });
    });
  }

  move(kind: Kind, from: string, to: string): Promise<void> {
    return this.serial(async () => {
      if (from === to) return;
      if (kind === "folder" && (to + "/").startsWith(from + "/")) {
        throw new HttpError(400, "a folder cannot be moved into itself");
      }
      const src = kind === "board" ? this.file(from) : this.dir(from);
      const dst = kind === "board" ? this.file(to) : this.dir(to);
      await fs.stat(src).catch(() => {
        throw new HttpError(404, `no ${kind} "${from}"`);
      });
      const taken = await fs.stat(dst).then(
        () => true,
        () => false,
      );
      // On a case-insensitive disk (macOS) a rename that only changes case finds itself.
      if (taken && from.toLowerCase() !== to.toLowerCase()) {
        throw new HttpError(409, `a ${kind} named "${to}" already exists`);
      }
      const boards = await this.boardIdsUnder(kind, from); // before the tree itself moves
      await fs.mkdir(path.dirname(dst), { recursive: true });
      await fs.rename(src, dst);
      // Each saved viewport follows its board (best effort: it is only a view). With
      // flat hashed filenames a folder move renames every board's sidecar individually.
      for (const oldId of boards) {
        await this.moveViewport(oldId, kind === "board" ? to : to + oldId.slice(from.length));
      }
      this.emit({ type: "moved", kind, from, to });
      this.emit({ type: "tree" });
    });
  }

  /** Deleting moves the board or folder into trash/, named with the time it was deleted. */
  remove(kind: Kind, id: string): Promise<void> {
    return this.serial(async () => {
      const src = kind === "board" ? this.file(id) : this.dir(id);
      await fs.stat(src).catch(() => {
        throw new HttpError(404, `no ${kind} "${id}"`);
      });
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      const name = `${stamp} ${id.replaceAll("/", " ∕ ")}${kind === "board" ? BOARD_EXT : ""}`;
      const boards = await this.boardIdsUnder(kind, id); // before the tree itself moves
      await fs.rename(src, path.join(this.trashDir, name));
      // Trash the saved viewports with the boards, under trash/viewports/ (their own
      // namespaced folder, so a trashed folder can never collide with its own views).
      // Best effort: a missing sidecar is normal, and creates no folder by itself.
      for (const boardId of boards) {
        const vsrc = this.viewportFile(boardId);
        try {
          await fs.stat(vsrc);
        } catch {
          continue;
        }
        const vdst = path.join(this.trashDir, "viewports", `${stamp} ${boardId.replaceAll("/", " ∕ ")}${VIEWPORT_EXT}`);
        try {
          await fs.mkdir(path.dirname(vdst), { recursive: true });
          await fs.rename(vsrc, vdst);
        } catch (err) {
          console.error(`trashing viewport of "${boardId}" failed:`, err);
        }
      }
      this.emit({ type: "deleted", kind, id });
      this.emit({ type: "tree" });
    });
  }

  async readLibrary(): Promise<unknown[]> {
    try {
      const data = JSON.parse(await fs.readFile(this.libraryFile, "utf8"));
      return Array.isArray(data.libraryItems) ? data.libraryItems : [];
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw err;
    }
  }

  writeLibrary(libraryItems: unknown[]): Promise<void> {
    return this.serial(async () => {
      const text = JSON.stringify({ type: "excalidrawlib", version: 2, source: this.source, libraryItems }, null, 2);
      const tmp = `${this.libraryFile}.${randomUUID()}.tmp`;
      await fs.writeFile(tmp, text);
      await fs.rename(tmp, this.libraryFile);
    });
  }
}
