import crypto from "crypto";
import QRCode from "qrcode";
import type {
  AccountStatus,
  AudioQuality,
  LyricResult,
  PlaybackSource,
  QRCodeResult,
  Playlist,
  ProviderId,
  ScanState,
  Song,
} from "../../shared/types";

/** One online music platform: account, catalog search, playback and library. */
export interface MusicProvider {
  readonly id: ProviderId;
  readonly cookieLogin: boolean;
  readonly qrHint: string;
  readonly note?: string;
  status(): AccountStatus;
  /** Returns a data URL of the login QR code image, plus an authorization link for OAuth providers. */
  qrcode(method?: string): Promise<string | QRCodeResult>;
  poll(): Promise<ScanState>;
  importCookie(cookie: string): Promise<AccountStatus>;
  logout(): void;
  search(keyword: string, page: number): Promise<Song[]>;
  playback(song: Song, quality: AudioQuality): Promise<PlaybackSource>;
  lyric(song: Song): Promise<LyricResult>;
  playlists(): Promise<Playlist[]>;
  playlistSongs(playlist: Playlist): Promise<Song[]>;
}

/** Persistence hooks handed to each provider by the server session. */
export interface ProviderStorage<T> {
  load(): T | undefined;
  save(value: T | undefined): void;
  /** Stable per-installation identifier, generated once. */
  device(name: string, generate: () => string): string;
}

export const md5 = (text: string | Buffer): string =>
  crypto.createHash("md5").update(text).digest("hex");

export function qrDataURL(content: string): Promise<string> {
  return QRCode.toDataURL(content, {
    margin: 1,
    width: 360,
    errorCorrectionLevel: "M",
  });
}

export function parseCookieHeader(header: string): Record<string, string> {
  const dict: Record<string, string> = {};
  for (const part of header.split(/;|\n/)) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (key && value) dict[key] = value;
  }
  return dict;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

/** First value under any of `names`, searching the object depth-first (current level before children). */
export function deepValue(obj: Json, names: string[]): Json {
  if (Array.isArray(obj)) {
    for (const item of obj) {
      const found = deepValue(item, names);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  if (!obj || typeof obj !== "object") return undefined;
  for (const name of names) {
    if (obj[name] !== undefined && obj[name] !== null && obj[name] !== "")
      return obj[name];
  }
  for (const child of Object.values(obj)) {
    if (child && typeof child === "object") {
      const found = deepValue(child, names);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

/** First non-empty array of objects under any of `names`, searched recursively. */
export function deepArray(obj: Json, names: string[]): Json[] {
  let result: Json[] = [];
  const walk = (value: Json): void => {
    if (result.length) return;
    if (Array.isArray(value)) {
      value.forEach(walk);
    } else if (value && typeof value === "object") {
      for (const name of names) {
        const candidate = value[name];
        if (
          Array.isArray(candidate) &&
          candidate.length &&
          typeof candidate[0] === "object"
        ) {
          result = candidate;
          return;
        }
      }
      Object.values(value).forEach(walk);
    }
  };
  walk(obj);
  return result;
}

export function str(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "bigint")
    return String(value);
  return "";
}

export function num(value: unknown): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  if (typeof value === "string") {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
}

export function httpsURL(value: unknown): string | undefined {
  let url = str(value).trim();
  if (!url) return undefined;
  if (url.startsWith("//")) url = "https:" + url;
  return url;
}

/** Encodes query parameters with `%20` for spaces (matching Foundation's URLComponents). */
export function encodeQuery(params: Record<string, string>): string {
  return Object.entries(params)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join("&");
}

export async function readJSON(
  response: Response,
  label: string,
): Promise<Json> {
  if (!response.ok)
    throw new Error(`${label}请求失败（HTTP ${response.status}）`);
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${label}响应解析失败`);
  }
}
