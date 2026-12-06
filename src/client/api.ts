import type { MelodyAPI, Song } from "../shared/types";
import { LocalLibrary } from "./local-library";

type Result = { ok: true; value: unknown } | { ok: false; error: string };

function call<T>(channel: string) {
  return async (...args: unknown[]): Promise<T> => {
    let response: Response;
    try {
      response = await fetch("/api/rpc", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ channel, args }),
      });
    } catch {
      throw new Error("无法连接到 Melody 服务器");
    }
    let result: Result;
    try {
      result = (await response.json()) as Result;
    } catch {
      throw new Error(`服务器响应无效（HTTP ${response.status}）`);
    }
    if (!result.ok) throw new Error(result.error);
    return result.value as T;
  };
}

/** Browser implementation of the Melody API: online services via `/api/rpc`, local music in-browser. */
export function createWebAPI(): MelodyAPI {
  const library = new LocalLibrary();
  const playback = call<{ url: string; trial?: boolean }>("music:playback");
  const lyric = call<{ lyric?: string; translation?: string }>("music:lyric");
  const localPath = (song: Song): string => {
    if (!song.path) throw new Error("找不到该文件");
    return song.path;
  };
  return {
    providers: call("providers"),
    music: {
      search: call("music:search"),
      playback: (song, quality) =>
        song.source === "local" ? library.playback(localPath(song)) : playback(song, quality),
      lyric: (song) => (song.source === "local" ? library.lyric(localPath(song)) : lyric(song)),
      playlists: call("music:playlists"),
      playlistSongs: call("music:playlistSongs"),
    },
    auth: {
      status: call("auth:status"),
      qrcode: call("auth:qrcode"),
      poll: call("auth:poll"),
      importCookie: call("auth:importCookie"),
      logout: call("auth:logout"),
    },
    local: {
      folders: () => library.folderIds(),
      addFolder: () => library.addFolder(),
      removeFolder: (folder) => library.removeFolder(folder),
      songs: () => library.songs(),
      rescan: () => library.rescan(),
      fileURL: (path) => library.fileURL(path),
      cover: (path) => library.cover(path),
    },
    playlists: {
      list: call("playlists:list"),
      create: call("playlists:create"),
      remove: call("playlists:remove"),
      rename: call("playlists:rename"),
      songs: call("playlists:songs"),
      addSongs: call("playlists:addSongs"),
      removeSong: call("playlists:removeSong"),
    },
    settings: {
      get: call("settings:get"),
      set: call("settings:set"),
    },
  };
}
