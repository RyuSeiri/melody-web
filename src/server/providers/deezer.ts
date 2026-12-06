import type {
  AccountStatus,
  LyricResult,
  PlaybackSource,
  QRCodeResult,
  Playlist,
  ScanState,
  Song,
} from "../../shared/types";
import { WebOAuth } from "./oauth";
import {
  type MusicProvider,
  type ProviderStorage,
  num,
  readJSON,
  str,
} from "./provider";

interface DeezerAccount {
  accessToken: string;
  nickname?: string;
  avatar?: string;
}

function track(item: any): Song {
  return {
    key: `deezer:${item.id}`,
    source: "deezer",
    id: str(item.id),
    title: str(item.title),
    artist: str(item.artist?.name),
    album: str(item.album?.title),
    duration: num(item.duration),
    cover:
      str(item.album?.cover_big) || str(item.album?.cover_medium) || undefined,
    extra: { previewUrl: str(item.preview) || undefined },
  };
}

export class DeezerProvider implements MusicProvider {
  readonly id = "deezer" as const;
  readonly cookieLogin = false;
  readonly qrHint = "请在浏览器完成 Deezer 授权";
  readonly note =
    "可播放官方提供的 30 秒试听；完整歌曲仅支持 Deezer 官方 SDK。";
  private account: DeezerAccount | undefined;
  private readonly oauth = new WebOAuth();

  constructor(private readonly storage: ProviderStorage<DeezerAccount>) {
    this.account = storage.load();
  }

  private get appId(): string {
    return process.env.DEEZER_APP_ID?.trim() ?? "";
  }

  private get appSecret(): string {
    return process.env.DEEZER_APP_SECRET?.trim() ?? "";
  }

  status(): AccountStatus {
    return {
      loggedIn: !!this.account?.accessToken,
      nickname: this.account?.nickname ?? "",
      avatar: this.account?.avatar,
    };
  }

  qrcode(): Promise<QRCodeResult> {
    if (!this.appId || !this.appSecret)
      throw new Error("未配置 DEEZER_APP_ID / DEEZER_APP_SECRET");
    return this.oauth.start((redirectUri, state) => {
      const params = new URLSearchParams({
        app_id: this.appId,
        redirect_uri: redirectUri,
        perms: "basic_access,manage_library",
        state,
      });
      return `https://connect.deezer.com/oauth/auth.php?${params}`;
    });
  }

  async poll(): Promise<ScanState> {
    const result = this.oauth.poll();
    if (result.state !== "success") return result;
    try {
      const response = await fetch(
        `https://connect.deezer.com/oauth/access_token.php?${new URLSearchParams(
          {
            app_id: this.appId,
            secret: this.appSecret,
            code: result.value.code,
            output: "json",
          },
        )}`,
      );
      const token = await readJSON(response, "Deezer 授权");
      this.account = { accessToken: str(token.access_token) };
      const profile = await this.api("user/me");
      this.account.nickname = str(profile.name) || "Deezer 用户";
      this.account.avatar =
        str(profile.picture_big) || str(profile.picture_medium) || undefined;
      this.storage.save(this.account);
      return { state: "success", nickname: this.account.nickname! };
    } catch (error) {
      return { state: "error", message: (error as Error).message };
    }
  }

  importCookie(): Promise<AccountStatus> {
    return Promise.reject(new Error("Deezer 请使用浏览器 OAuth 登录"));
  }

  logout(): void {
    this.oauth.close();
    this.account = undefined;
    this.storage.save(undefined);
  }

  async search(keyword: string, page: number): Promise<Song[]> {
    const data = await this.api("search", {
      q: keyword,
      limit: "30",
      index: String((page - 1) * 30),
    });
    return (data.data ?? []).map(track);
  }

  playback(song: Song): Promise<PlaybackSource> {
    const url = str(song.extra?.previewUrl);
    return url
      ? Promise.resolve({ url, trial: true })
      : Promise.reject(new Error("Deezer 未提供这首歌的试听地址"));
  }

  lyric(): Promise<LyricResult> {
    return Promise.resolve({});
  }

  async playlists(): Promise<Playlist[]> {
    const data = await this.api("user/me/playlists", { limit: "50" });
    return (data.data ?? []).map((item: any) => ({
      id: str(item.id),
      name: str(item.title),
      source: "deezer" as const,
      cover: str(item.picture_big) || str(item.picture_medium) || undefined,
      count: num(item.nb_tracks),
      owned: true,
    }));
  }

  async playlistSongs(playlist: Playlist): Promise<Song[]> {
    const data = await this.api(
      `playlist/${encodeURIComponent(playlist.id)}/tracks`,
      {
        limit: "50",
      },
    );
    return (data.data ?? []).map(track);
  }

  private async api(
    path: string,
    params: Record<string, string> = {},
  ): Promise<any> {
    const query = new URLSearchParams(params);
    if (this.account?.accessToken)
      query.set("access_token", this.account.accessToken);
    const response = await fetch(`https://api.deezer.com/${path}?${query}`, {
      signal: AbortSignal.timeout(15000),
    });
    const data = await readJSON(response, "Deezer");
    if (data.error)
      throw new Error(str(data.error.message) || "Deezer 请求失败");
    return data;
  }
}
