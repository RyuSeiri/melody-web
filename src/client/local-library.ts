import type { LyricResult, Song } from "../shared/types";

export const AUDIO_EXTENSIONS = new Set([
  ".mp3",
  ".flac",
  ".m4a",
  ".aac",
  ".ogg",
  ".oga",
  ".opus",
  ".wav",
  ".webm",
]);
const COVER_NAMES = ["cover.jpg", "folder.jpg", "cover.png", "front.jpg"];
const BLOCKED_PICKER_MS = 150;

// Minimal File System Access API surface (Chromium); not yet in TypeScript's DOM lib.
interface DirHandle {
  kind: "directory";
  name: string;
  values(): AsyncIterable<DirHandle | FileHandle>;
  getDirectoryHandle(name: string): Promise<DirHandle>;
  getFileHandle(name: string): Promise<FileHandle>;
  isSameEntry(other: DirHandle): Promise<boolean>;
  queryPermission?(options: { mode: "read" }): Promise<PermissionState>;
  requestPermission?(options: { mode: "read" }): Promise<PermissionState>;
}
interface FileHandle {
  kind: "file";
  name: string;
  getFile(): Promise<File>;
}
type PickerWindow = Window & {
  showDirectoryPicker?: (options?: { id?: string; mode?: "read" }) => Promise<DirHandle>;
};

interface CacheEntry {
  lastModified: number;
  size: number;
  song: Song;
}

interface Folder {
  id: string;
  handle?: DirHandle;
  /** Files picked through `<input webkitdirectory>`; lost on reload. */
  files?: Map<string, File>;
  entries: Record<string, CacheEntry>;
}

interface StoredFolder {
  id: string;
  handle: DirHandle;
  entries: Record<string, CacheEntry>;
}

const extname = (name: string): string => {
  const dot = name.lastIndexOf(".");
  return dot > name.lastIndexOf("/") && dot >= 0 ? name.slice(dot).toLowerCase() : "";
};
const dirname = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf("/")));

/** Decodes text files that may be UTF-8 (with/without BOM), UTF-16 or GBK (common for Chinese LRC). */
export function decodeText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe)
    return new TextDecoder("utf-16le").decode(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff)
    return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^\uFEFF/, "");
  } catch {
    try {
      return new TextDecoder("gbk").decode(bytes);
    } catch {
      return new TextDecoder("latin1").decode(bytes);
    }
  }
}

function formatLRCTime(ms: number): string {
  const total = Math.max(0, ms) / 1000;
  const m = Math.floor(total / 60);
  const s = total - m * 60;
  return `${String(m).padStart(2, "0")}:${s.toFixed(2).padStart(5, "0")}`;
}

/** Fills artist/title from "Artist - Title" file names when tags are missing. */
export function songFromTags(
  path: string,
  tags: { title?: string; artist?: string; album?: string; duration?: number },
): Song {
  const name = path.split("/").pop() ?? path;
  const fallbackTitle = name.slice(0, name.length - extname(name).length) || name;
  let title = tags.title?.trim() || fallbackTitle;
  let artist = tags.artist?.trim() ?? "";
  if (!artist) {
    const match = /^(.+?)\s+-\s+(.+)$/.exec(fallbackTitle);
    if (match && title === fallbackTitle) {
      artist = match[1];
      title = match[2];
    }
  }
  return {
    key: `local:${path}`,
    source: "local",
    title,
    artist: artist || "未知歌手",
    album: tags.album?.trim() || "未知专辑",
    duration: Math.round(tags.duration ?? 0),
    path,
  };
}

// MARK: IndexedDB

const DB_NAME = "melody-web";
const FOLDERS = "folders";

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(FOLDERS, { keyPath: "id" });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function dbRequest<T>(
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await openDB();
  try {
    return await new Promise<T>((resolve, reject) => {
      const request = fn(db.transaction(FOLDERS, mode).objectStore(FOLDERS));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

type Metadata = typeof import("music-metadata");
let metadataModule: Promise<Metadata> | undefined;
const loadMetadata = (): Promise<Metadata> => (metadataModule ??= import("music-metadata"));

/** Music folders chosen in this browser; files never leave the device. */
export class LocalLibrary {
  private folders: Folder[] = [];
  private ready: Promise<void> | undefined;
  private playbackURL: string | undefined;
  private readonly coverURLs = new Map<string, string>();

  private init(): Promise<void> {
    return (this.ready ??= (async () => {
      try {
        const stored = await dbRequest<StoredFolder[]>("readonly", (s) => s.getAll());
        this.folders = stored.map((f) => ({ id: f.id, handle: f.handle, entries: f.entries ?? {} }));
      } catch {
        this.folders = [];
      }
    })());
  }

  private async persist(folder: Folder): Promise<void> {
    if (!folder.handle) return;
    const record: StoredFolder = { id: folder.id, handle: folder.handle, entries: folder.entries };
    await dbRequest("readwrite", (s) => s.put(record)).catch(() => undefined);
  }

  private uniqueId(name: string): string {
    const taken = new Set(this.folders.map((f) => f.id));
    const base = name.replace(/\//g, "_") || "Music";
    let id = base;
    for (let n = 2; taken.has(id); n++) id = `${base} (${n})`;
    return id;
  }

  async folderIds(): Promise<string[]> {
    await this.init();
    return this.folders.map((f) => f.id);
  }

  async songs(): Promise<Song[]> {
    await this.init();
    return this.sorted(this.folders.flatMap((f) => Object.values(f.entries).map((e) => e.song)));
  }

  /** Must be called from a user gesture (the browser shows a folder picker). */
  async addFolder(): Promise<Song[]> {
    const picker = (window as PickerWindow).showDirectoryPicker;
    if (picker) {
      let handle: DirHandle | undefined;
      const started = performance.now();
      try {
        handle = await picker.call(window, { id: "melody-music", mode: "read" });
      } catch (error) {
        const name = (error as DOMException)?.name;
        // A real cancel takes human time; an instant abort means the browser blocked the dialog.
        if (name === "AbortError" && performance.now() - started < BLOCKED_PICKER_MS)
          throw new Error("当前浏览器禁止打开文件夹选择器，请在 Chrome 或 Edge 中打开 Melody");
        if (name === "AbortError") return this.songs();
        // Picker unavailable here (e.g. cross-origin iframe): use the upload-style picker instead.
      }
      if (handle) return this.addHandle(handle);
    }
    return this.addPickedFiles(await pickDirectoryFiles());
  }

  private async addHandle(handle: DirHandle): Promise<Song[]> {
    await this.init();
    for (const folder of this.folders)
      if (folder.handle && (await folder.handle.isSameEntry(handle).catch(() => false)))
        return this.rescan();
    const folder: Folder = { id: this.uniqueId(handle.name), handle, entries: {} };
    this.folders.push(folder);
    await this.scanFolder(folder);
    return this.songs();
  }

  private async addPickedFiles(files: File[]): Promise<Song[]> {
    await this.init();
    if (!files.length) return this.songs();
    const root = files[0].webkitRelativePath.split("/")[0] || "Music";
    const folder: Folder = { id: this.uniqueId(root), files: new Map(), entries: {} };
    for (const file of files) {
      const rel = file.webkitRelativePath.split("/").slice(1).join("/") || file.name;
      folder.files!.set(rel, file);
    }
    this.folders.push(folder);
    await this.scanFolder(folder);
    return this.songs();
  }

  async removeFolder(id: string): Promise<Song[]> {
    await this.init();
    this.folders = this.folders.filter((f) => f.id !== id);
    await dbRequest("readwrite", (s) => s.delete(id)).catch(() => undefined);
    return this.songs();
  }

  /** Rescans folders the browser still grants access to; others keep their cached song list. */
  async rescan(): Promise<Song[]> {
    await this.init();
    for (const folder of this.folders) {
      if (folder.files || (folder.handle && (await this.permitted(folder.handle, false))))
        await this.scanFolder(folder);
    }
    return this.songs();
  }

  async playback(path: string): Promise<{ url: string }> {
    const file = await this.file(path);
    if (this.playbackURL) URL.revokeObjectURL(this.playbackURL);
    this.playbackURL = URL.createObjectURL(file);
    return { url: this.playbackURL };
  }

  async fileURL(path: string): Promise<string> {
    return URL.createObjectURL(await this.file(path));
  }

  async lyric(path: string): Promise<LyricResult> {
    const base = path.slice(0, path.length - extname(path).length);
    for (const candidate of [`${base}.lrc`, `${base}.LRC`]) {
      const file = await this.file(candidate, false).catch(() => undefined);
      if (!file) continue;
      const lyric = decodeText(new Uint8Array(await file.arrayBuffer()));
      if (lyric.trim()) return { lyric };
    }
    try {
      const { parseBlob } = await loadMetadata();
      const meta = await parseBlob(await this.file(path), { skipCovers: true });
      for (const tag of meta.common.lyrics ?? []) {
        const entry = tag as unknown as
          | { text?: string; syncText?: { text: string; timestamp?: number }[] }
          | string;
        if (typeof entry === "string") {
          if (entry.trim()) return { lyric: entry };
          continue;
        }
        if (entry.syncText?.length) {
          return {
            lyric: entry.syncText
              .map((l) => `[${formatLRCTime(l.timestamp ?? 0)}]${l.text}`)
              .join("\n"),
          };
        }
        if (entry.text?.trim()) return { lyric: entry.text };
      }
    } catch {
      // no embedded lyrics
    }
    return {};
  }

  async cover(path: string): Promise<string | null> {
    const cached = this.coverURLs.get(path);
    if (cached) return cached;
    let blob: Blob | undefined;
    try {
      const { parseBlob } = await loadMetadata();
      const meta = await parseBlob(await this.file(path), { duration: false });
      const picture = meta.common.picture?.[0];
      if (picture) blob = new Blob([new Uint8Array(picture.data)], { type: picture.format });
    } catch {
      // fall back to folder art
    }
    if (!blob) {
      const dir = dirname(path);
      for (const name of COVER_NAMES) {
        blob = await this.file(dir ? `${dir}/${name}` : name, false).catch(() => undefined);
        if (blob) break;
      }
    }
    if (!blob) return null;
    // Keep a small number of artwork URLs alive for the media session.
    if (this.coverURLs.size >= 20) {
      const [oldest, url] = this.coverURLs.entries().next().value!;
      URL.revokeObjectURL(url);
      this.coverURLs.delete(oldest);
    }
    const url = URL.createObjectURL(blob);
    this.coverURLs.set(path, url);
    return url;
  }

  private async permitted(handle: DirHandle, request: boolean): Promise<boolean> {
    if (!handle.queryPermission) return true;
    if ((await handle.queryPermission({ mode: "read" })) === "granted") return true;
    if (!request || !handle.requestPermission) return false;
    try {
      return (await handle.requestPermission({ mode: "read" })) === "granted";
    } catch {
      return false;
    }
  }

  /** Resolves `<folder id>/<relative path>` to a File, asking for folder access again if needed. */
  private async file(path: string, ask = true): Promise<File> {
    await this.init();
    const folder = this.folders.find((f) => path.startsWith(`${f.id}/`));
    if (!folder) throw new Error("文件不在音乐库文件夹中，请重新添加该文件夹");
    const rel = path.slice(folder.id.length + 1);
    if (folder.files) {
      const file = folder.files.get(rel);
      if (!file) throw new Error("找不到该文件");
      return file;
    }
    if (!(await this.permitted(folder.handle!, ask)))
      throw new Error("需要重新授权访问音乐文件夹，请点击“重新扫描”");
    const parts = rel.split("/");
    let dir = folder.handle!;
    for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part);
    return (await dir.getFileHandle(parts[parts.length - 1])).getFile();
  }

  private async scanFolder(folder: Folder): Promise<void> {
    const files: { rel: string; get: () => Promise<File> }[] = [];
    if (folder.files) {
      for (const [rel, file] of folder.files)
        if (AUDIO_EXTENSIONS.has(extname(rel))) files.push({ rel, get: async () => file });
    } else {
      await walk(folder.handle!, "", files);
    }
    const next: Record<string, CacheEntry> = {};
    let index = 0;
    const worker = async (): Promise<void> => {
      while (index < files.length) {
        const { rel, get } = files[index++];
        try {
          const file = await get();
          const cached = folder.entries[rel];
          next[rel] =
            cached && cached.lastModified === file.lastModified && cached.size === file.size
              ? cached
              : {
                  lastModified: file.lastModified,
                  size: file.size,
                  song: await readSong(`${folder.id}/${rel}`, file),
                };
        } catch {
          // unreadable file: skip
        }
      }
    };
    await Promise.all(Array.from({ length: 6 }, worker));
    folder.entries = next;
    await this.persist(folder);
  }

  private sorted(songs: Song[]): Song[] {
    return [...songs].sort(
      (a, b) =>
        a.artist.localeCompare(b.artist, "zh") ||
        a.album.localeCompare(b.album, "zh") ||
        a.title.localeCompare(b.title, "zh"),
    );
  }
}

async function walk(
  dir: DirHandle,
  prefix: string,
  out: { rel: string; get: () => Promise<File> }[],
): Promise<void> {
  for await (const entry of dir.values()) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.kind === "directory") {
      await walk(entry, rel, out).catch(() => undefined);
    } else if (AUDIO_EXTENSIONS.has(extname(entry.name))) {
      out.push({ rel, get: () => entry.getFile() });
    }
  }
}

async function readSong(path: string, file: File): Promise<Song> {
  try {
    const { parseBlob } = await loadMetadata();
    const meta = await parseBlob(file, { duration: false, skipCovers: true });
    return songFromTags(path, {
      title: meta.common.title,
      artist: meta.common.artists?.join(" / ") || meta.common.artist,
      album: meta.common.album,
      duration: meta.format.duration,
    });
  } catch {
    return songFromTags(path, {});
  }
}

/** Fallback for browsers without the File System Access API. */
function pickDirectoryFiles(): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.setAttribute("webkitdirectory", "");
    input.addEventListener("change", () => resolve([...(input.files ?? [])]));
    input.addEventListener("cancel", () => resolve([]));
    input.click();
  });
}
