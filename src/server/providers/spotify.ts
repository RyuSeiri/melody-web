import type {
  AccountStatus,
  AudioQuality,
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

interface SpotifyAccount {
  accessToken: string;
  refreshToken?: string;
  expiresAt: number;
  nickname?: string;
  avatar?: string;
}

interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
}

const API = "https://api.spotify.com/v1";
const SCOPES = [
  "playlist-read-private",
  "playlist-read-collaborative",
  "user-library-read",
  "user-read-private",
];

function track(item: any): Song {
  return {
    key: `spotify:${item.id}`,
    source: "spotify",
    id: str(item.id),
    title: str(item.name),
    artist: (item.artists ?? []).map((a: any) => str(a.name)).join(" / "),
    album: str(item.album?.name),
    duration: Math.round(num(item.duration_ms) / 1000),
    cover: str(item.album?.images?.[0]?.url) || undefined,
    extra: { previewUrl: str(item.preview_url) || undefined },
  };
}

export class SpotifyProvider implements MusicProvider {
  readonly id = "spotify" as const;
  readonly cookieLogin = false;
  readonly qrHint = "请在浏览器完成 Spotify 授权";
  readonly note =
    "试听仅在 Spotify 提供预览地址时可用，完整播放需要官方 Web Playback SDK 与 Premium。";
  private account: SpotifyAccount | undefined;
  private readonly oauth = new WebOAuth();

  constructor(private readonly storage: ProviderStorage<SpotifyAccount>) {
    this.account = storage.load();
  }

  private get clientId(): string {
    return process.env.SPOTIFY_CLIENT_ID?.trim() ?? "";
  }

  status(): AccountStatus {
    return {
      loggedIn: !!this.account?.accessToken,
      nickname: this.account?.nickname ?? "",
      avatar: this.account?.avatar,
    };
  }

  async qrcode(): Promise<QRCodeResult> {
    if (!this.clientId)
      throw new Error(
        "未配置 SPOTIFY_CLIENT_ID，请先在启动环境中设置 Spotify Client ID",
      );
    return this.oauth.start((redirectUri, state, challenge) => {
      const params = new URLSearchParams({
        client_id: this.clientId,
        response_type: "code",
        redirect_uri: redirectUri,
        state,
        code_challenge_method: "S256",
        code_challenge: challenge,
        scope: SCOPES.join(" "),
      });
      return `https://accounts.spotify.com/authorize?${params}`;
    });
  }

  async poll(): Promise<ScanState> {
    const result = this.oauth.poll();
    if (result.state !== "success") return result;
    try {
      const token = await this.tokenRequest({
        grant_type: "authorization_code",
        code: result.value.code,
        redirect_uri: result.value.redirectUri,
        client_id: this.clientId,
        code_verifier: result.value.verifier,
      });
      this.account = {
        accessToken: token.access_token,
        refreshToken: token.refresh_token,
        expiresAt: Date.now() + token.expires_in * 1000,
      };
      const profile = await this.api("/me");
      this.account.nickname = str(profile.display_name) || str(profile.id);
      this.account.avatar = str(profile.images?.[0]?.url) || undefined;
      this.storage.save(this.account);
      return {
        state: "success",
        nickname: this.account.nickname ?? "Spotify 用户",
      };
    } catch (error) {
      return {
        state: "error",
        message: (error as Error).message,
      };
    }
  }

  importCookie(): Promise<AccountStatus> {
    return Promise.reject(new Error("Spotify 请使用浏览器 OAuth 登录"));
  }

  logout(): void {
    this.oauth.close();
    this.account = undefined;
    this.storage.save(undefined);
  }

  async search(keyword: string, page: number): Promise<Song[]> {
    const data = await this.api(
      `/search?${new URLSearchParams({
        q: keyword,
        type: "track",
        limit: "30",
        offset: String((page - 1) * 30),
      })}`,
    );
    return (data.tracks?.items ?? []).map(track);
  }

  async playback(song: Song): Promise<PlaybackSource> {
    const url = str(song.extra?.previewUrl);
    if (!url)
      throw new Error(
        "Spotify 未提供该歌曲预览；完整播放需使用官方 Web Playback SDK",
      );
    return { url, trial: true };
  }

  lyric(): Promise<LyricResult> {
    return Promise.resolve({});
  }

  async playlists(): Promise<Playlist[]> {
    const data = await this.api("/me/playlists?limit=50");
    return (data.items ?? []).map((item: any) => ({
      id: str(item.id),
      name: str(item.name),
      source: "spotify" as const,
      cover: str(item.images?.[0]?.url) || undefined,
      count: num(item.items?.total ?? item.tracks?.total),
      owned: true,
    }));
  }

  async playlistSongs(playlist: Playlist): Promise<Song[]> {
    const data = await this.api(
      `/playlists/${encodeURIComponent(playlist.id)}/items?limit=50`,
    );
    return (data.items ?? [])
      .map((item: any) => item.track ?? item.item)
      .filter((item: any) => item?.id)
      .map(track);
  }

  private async api(path: string): Promise<any> {
    const token = await this.accessToken();
    const response = await fetch(
      `${API}${path.startsWith("/") ? path : `/${path}`}`,
      {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(15000),
      },
    );
    return readJSON(response, "Spotify");
  }

  private async accessToken(): Promise<string> {
    if (!this.account?.accessToken) throw new Error("请先登录 Spotify");
    if (this.account.expiresAt - Date.now() > 60_000)
      return this.account.accessToken;
    if (!this.account.refreshToken)
      throw new Error("Spotify 登录已过期，请重新登录");
    const token = await this.tokenRequest({
      grant_type: "refresh_token",
      refresh_token: this.account.refreshToken,
      client_id: this.clientId,
    });
    this.account.accessToken = token.access_token;
    this.account.refreshToken =
      token.refresh_token ?? this.account.refreshToken;
    this.account.expiresAt = Date.now() + token.expires_in * 1000;
    this.storage.save(this.account);
    return token.access_token;
  }

  private async tokenRequest(
    params: Record<string, string>,
  ): Promise<TokenResponse> {
    const response = await fetch("https://accounts.spotify.com/api/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(params),
      signal: AbortSignal.timeout(15000),
    });
    return (await readJSON(response, "Spotify 授权")) as TokenResponse;
  }
}
