import {
  PROVIDER_NAMES,
  type AudioQuality,
  type PlaybackSource,
  type Playlist,
  type ProviderId,
  type ProviderInfo,
  type QRCodeResult,
  type Settings,
  type Song,
} from "../shared/types";
import type { MusicProvider } from "./providers/provider";
import type { Session } from "./session";
import { signStreamURL } from "./stream";

type Handler = (session: Session, ...args: never[]) => unknown;

const LOCAL_ONLY = "本地音乐仅在当前浏览器中可用";

function provider(session: Session, id: unknown): MusicProvider {
  if (typeof id !== "string" || !Object.hasOwn(session.providers, id))
    throw new Error("不支持的音乐平台");
  return session.providers[id as ProviderId];
}

/** Routes media through the server when the browser cannot fetch it directly. */
export function browserPlayable(
  song: Song,
  source: PlaybackSource,
): PlaybackSource {
  let url: URL;
  try {
    url = new URL(source.url);
  } catch {
    throw new Error("播放地址无效");
  }
  // QQ CDN nodes validate the Referer like the official web player.
  if (song.source === "qq")
    return {
      ...source,
      url: signStreamURL({ url: source.url, referer: "https://y.qq.com/" }),
    };
  // Plain-HTTP media would be blocked as mixed content on HTTPS deployments.
  if (url.protocol === "http:")
    return { ...source, url: signStreamURL({ url: source.url }) };
  return source;
}

const handlers: Record<string, Handler> = {
  providers: (s): ProviderInfo[] =>
    (Object.keys(PROVIDER_NAMES) as ProviderId[]).map((id) => ({
      id,
      name: PROVIDER_NAMES[id],
      cookieLogin: s.providers[id].cookieLogin,
      qrHint: s.providers[id].qrHint,
      note: s.providers[id].note,
      account: s.providers[id].status(),
    })),

  "music:search": (s, id: ProviderId, keyword: string, page: number) => {
    if (typeof keyword !== "string" || !keyword.trim()) return [];
    return provider(s, id).search(
      keyword.trim(),
      Math.max(1, Math.floor(Number(page)) || 1),
    );
  },
  "music:playback": async (s, song: Song, quality: AudioQuality) => {
    if (song?.source === "local") throw new Error(LOCAL_ONLY);
    return browserPlayable(
      song,
      await provider(s, song?.source).playback(song, quality),
    );
  },
  "music:lyric": (s, song: Song) => {
    if (song?.source === "local") throw new Error(LOCAL_ONLY);
    return provider(s, song?.source).lyric(song);
  },
  "music:playlists": (s, id: ProviderId) => provider(s, id).playlists(),
  "music:playlistSongs": (s, playlist: Playlist) =>
    provider(s, playlist?.source).playlistSongs(playlist),

  "auth:status": (s, id: ProviderId) => provider(s, id).status(),
  "auth:qrcode": async (
    s,
    id: ProviderId,
    method?: string,
  ): Promise<QRCodeResult> => {
    const result = await provider(s, id).qrcode(
      typeof method === "string" ? method : undefined,
    );
    return typeof result === "string" ? { image: result } : result;
  },
  "auth:poll": (s, id: ProviderId) => provider(s, id).poll(),
  "auth:importCookie": (s, id: ProviderId, cookie: string) =>
    provider(s, id).importCookie(String(cookie ?? "")),
  "auth:logout": (s, id: ProviderId) => provider(s, id).logout(),

  "playlists:list": (s) => s.store.listPlaylists(),
  "playlists:create": (s, name: string) => s.store.createPlaylist(name),
  "playlists:remove": (s, id: string) => s.store.deletePlaylist(id),
  "playlists:rename": (s, id: string, name: string) =>
    s.store.renamePlaylist(id, name),
  "playlists:songs": (s, id: string) => s.store.playlistSongs(id),
  "playlists:addSongs": (s, id: string, songs: Song[]) =>
    s.store.addSongs(id, songs),
  "playlists:removeSong": (s, id: string, key: string) =>
    s.store.removeSong(id, key),

  "settings:get": (s) => s.store.settings,
  "settings:set": (s, patch: Partial<Settings>) =>
    s.store.updateSettings(patch),
};

export type RPCResult =
  | { ok: true; value: unknown }
  | { ok: false; error: string };

export async function dispatch(
  session: Session,
  channel: string,
  args: unknown[],
): Promise<RPCResult> {
  if (!Object.hasOwn(handlers, channel))
    return { ok: false, error: "未知的请求" };
  try {
    const fn = handlers[channel] as (s: Session, ...a: unknown[]) => unknown;
    return { ok: true, value: (await fn(session, ...args)) ?? null };
  } catch (error) {
    return { ok: false, error: (error as Error)?.message ?? String(error) };
  }
}
