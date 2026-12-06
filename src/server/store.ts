import crypto from "crypto";
import fs from "fs";
import path from "path";
import type { Playlist, ProviderId, Settings, Song } from "../shared/types";

interface LocalPlaylist {
  id: string;
  name: string;
  songs: Song[];
}

interface SealedValue {
  /** AES-256-GCM: base64 of iv(12) + tag(16) + ciphertext. */
  payload: string;
}

interface StoreData {
  settings: Settings;
  /** Per-platform login credentials, encrypted with the server secret. */
  accounts: Partial<Record<ProviderId, SealedValue>>;
  devices: Record<string, string>;
  playlists: LocalPlaylist[];
}

export const DEFAULT_SETTINGS: Settings = {
  volume: 0.8,
  quality: "exhigh",
  repeat: "list",
  searchProvider: "netease",
  theme: "dark",
  language: "en",
};

export function dataDir(): string {
  // Runtime data lives outside the traced bundle.
  return path.resolve(
    /*turbopackIgnore: true*/ process.env.MELODY_DATA_DIR?.trim() || ".data",
  );
}

let cachedKey: Buffer | undefined;

/** 32-byte key from `MELODY_SECRET`, or a generated secret persisted in the data folder. */
export function serverKey(): Buffer {
  if (cachedKey) return cachedKey;
  let secret = process.env.MELODY_SECRET?.trim();
  if (!secret) {
    const file = path.join(dataDir(), "secret.key");
    try {
      secret = fs.readFileSync(file, "utf8").trim();
    } catch {
      secret = crypto.randomBytes(32).toString("base64url");
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, secret, { mode: 0o600 });
    }
  }
  cachedKey = crypto.createHash("sha256").update(secret).digest();
  return cachedKey;
}

export function seal(json: string): SealedValue {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", serverKey(), iv);
  const encrypted = Buffer.concat([
    cipher.update(json, "utf8"),
    cipher.final(),
  ]);
  return {
    payload: Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString(
      "base64",
    ),
  };
}

export function unseal(value: SealedValue): string {
  const raw = Buffer.from(value.payload, "base64");
  const decipher = crypto.createDecipheriv(
    "aes-256-gcm",
    serverKey(),
    raw.subarray(0, 12),
  );
  decipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([
    decipher.update(raw.subarray(28)),
    decipher.final(),
  ]).toString("utf8");
}

/** Per-visitor JSON file store, written atomically. */
export class Store {
  private data: StoreData;

  constructor(private readonly file: string) {
    this.data = {
      settings: { ...DEFAULT_SETTINGS },
      accounts: {},
      devices: {},
      playlists: [],
    };
    try {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
      this.data = {
        settings: { ...DEFAULT_SETTINGS, ...parsed.settings },
        accounts: { ...parsed.accounts },
        devices: { ...parsed.devices },
        playlists: Array.isArray(parsed.playlists) ? parsed.playlists : [],
      };
    } catch {
      // new visitor or unreadable file: start from defaults
    }
  }

  private save(): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  get settings(): Settings {
    return { ...this.data.settings };
  }

  updateSettings(patch: Partial<Settings>): Settings {
    const next: Partial<Settings> = {};
    for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[]) {
      if (
        patch &&
        Object.hasOwn(patch, key) &&
        typeof patch[key] === typeof DEFAULT_SETTINGS[key]
      )
        (next as Record<string, unknown>)[key] = patch[key];
    }
    this.data.settings = { ...this.data.settings, ...next };
    this.save();
    return this.settings;
  }

  device(name: string, generate: () => string): string {
    if (!this.data.devices[name]) {
      this.data.devices[name] = generate();
      this.save();
    }
    return this.data.devices[name];
  }

  account<T>(provider: ProviderId): T | undefined {
    const stored = this.data.accounts[provider];
    if (!stored) return undefined;
    try {
      return JSON.parse(unseal(stored));
    } catch {
      return undefined;
    }
  }

  setAccount(provider: ProviderId, value: unknown): void {
    if (value === undefined) delete this.data.accounts[provider];
    else this.data.accounts[provider] = seal(JSON.stringify(value));
    this.save();
  }

  // MARK: playlists

  listPlaylists(): Playlist[] {
    return this.data.playlists.map((p) => ({
      id: p.id,
      name: p.name,
      source: "local",
      count: p.songs.length,
      cover: p.songs.find((s) => s.cover)?.cover,
      owned: true,
    }));
  }

  private playlist(id: string): LocalPlaylist {
    const found = this.data.playlists.find((p) => p.id === id);
    if (!found) throw new Error("歌单不存在");
    return found;
  }

  createPlaylist(name: string): Playlist {
    const trimmed = String(name ?? "").trim();
    if (!trimmed) throw new Error("歌单名称不能为空");
    const playlist: LocalPlaylist = {
      id: `local:${crypto.randomUUID()}`,
      name: trimmed.slice(0, 60),
      songs: [],
    };
    this.data.playlists.push(playlist);
    this.save();
    return {
      id: playlist.id,
      name: playlist.name,
      source: "local",
      count: 0,
      owned: true,
    };
  }

  renamePlaylist(id: string, name: string): void {
    const trimmed = String(name ?? "").trim();
    if (!trimmed) throw new Error("歌单名称不能为空");
    this.playlist(id).name = trimmed.slice(0, 60);
    this.save();
  }

  deletePlaylist(id: string): void {
    this.data.playlists = this.data.playlists.filter((p) => p.id !== id);
    this.save();
  }

  playlistSongs(id: string): Song[] {
    return [...this.playlist(id).songs];
  }

  /** Returns how many songs were newly added (duplicates are skipped). */
  addSongs(id: string, songs: Song[]): number {
    if (!Array.isArray(songs)) throw new Error("歌曲列表无效");
    const playlist = this.playlist(id);
    const keys = new Set(playlist.songs.map((s) => s.key));
    const fresh = songs.filter(
      (s) =>
        s && typeof s.key === "string" && !keys.has(s.key) && keys.add(s.key),
    );
    playlist.songs.push(...fresh);
    this.save();
    return fresh.length;
  }

  removeSong(id: string, key: string): void {
    const playlist = this.playlist(id);
    playlist.songs = playlist.songs.filter((s) => s.key !== key);
    this.save();
  }
}
