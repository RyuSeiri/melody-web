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

interface YouTubeAccount {
  accessToken: string;
  refreshToken?: string;
  expiresAt: number;
  nickname?: string;
  avatar?: string;
}

function durationSeconds(value: string): number {
  const match = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(value);
  if (!match) return 0;
  return num(match[1]) * 3600 + num(match[2]) * 60 + num(match[3]);
}

function video(item: any): Song {
  return {
    key: `youtube:${item.id?.videoId ?? item.id}`,
    source: "youtube",
    id: str(item.id?.videoId ?? item.id),
    title: str(item.snippet?.title),
    artist: str(item.snippet?.channelTitle),
    album: str(item.snippet?.album) || "YouTube Music",
    duration: durationSeconds(str(item.contentDetails?.duration)),
    cover:
      str(item.snippet?.thumbnails?.high?.url) ||
      str(item.snippet?.thumbnails?.medium?.url) ||
      undefined,
  };
}

export class YouTubeProvider implements MusicProvider {
  readonly id = "youtube" as const;
  readonly cookieLogin = false;
  readonly qrHint = "请在浏览器完成 Google 授权";
  readonly note =
    "YouTube 官方仅支持 IFrame 播放，当前版本提供搜索和歌单，不直接提取音频流。";
  private account: YouTubeAccount | undefined;
  private readonly oauth = new WebOAuth();

  constructor(private readonly storage: ProviderStorage<YouTubeAccount>) {
    this.account = storage.load();
  }

  private get clientId(): string {
    return process.env.YOUTUBE_OAUTH_CLIENT_ID?.trim() ?? "";
  }

  private get clientSecret(): string {
    return process.env.YOUTUBE_OAUTH_CLIENT_SECRET?.trim() ?? "";
  }

  private get apiKey(): string {
    return process.env.YOUTUBE_API_KEY?.trim() ?? "";
  }

  status(): AccountStatus {
    return {
      loggedIn: !!this.account?.accessToken,
      nickname: this.account?.nickname ?? "",
      avatar: this.account?.avatar,
    };
  }

  async qrcode(): Promise<QRCodeResult> {
    if (!this.clientId || !this.clientSecret)
      throw new Error(
        "未配置 YOUTUBE_OAUTH_CLIENT_ID / YOUTUBE_OAUTH_CLIENT_SECRET",
      );
    return this.oauth.start((redirectUri, state, challenge) => {
      const params = new URLSearchParams({
        client_id: this.clientId,
        redirect_uri: redirectUri,
        response_type: "code",
        state,
        code_challenge: challenge,
        code_challenge_method: "S256",
        scope:
          "openid email profile https://www.googleapis.com/auth/youtube.readonly",
        access_type: "offline",
        prompt: "consent",
      });
      return `https://accounts.google.com/o/oauth2/v2/auth?${params}`;
    });
  }

  async poll(): Promise<ScanState> {
    const result = this.oauth.poll();
    if (result.state !== "success") return result;
    try {
      const token = await this.exchange(
        result.value.code,
        result.value.redirectUri,
        result.value.verifier,
      );
      this.account = {
        accessToken: str(token.access_token),
        refreshToken: str(token.refresh_token) || undefined,
        expiresAt: Date.now() + num(token.expires_in) * 1000,
      };
      const profile = await fetch(
        "https://openidconnect.googleapis.com/v1/userinfo",
        {
          headers: { Authorization: `Bearer ${this.account.accessToken}` },
        },
      ).then((response) => readJSON(response, "Google 账户"));
      this.account.nickname = str(profile.name) || "Google 用户";
      this.account.avatar = str(profile.picture) || undefined;
      this.storage.save(this.account);
      return { state: "success", nickname: this.account.nickname! };
    } catch (error) {
      return { state: "error", message: (error as Error).message };
    }
  }

  importCookie(): Promise<AccountStatus> {
    return Promise.reject(new Error("YouTube Music 请使用 Google OAuth 登录"));
  }

  logout(): void {
    this.oauth.close();
    this.account = undefined;
    this.storage.save(undefined);
  }

  async search(keyword: string, page: number): Promise<Song[]> {
    if (!this.apiKey) throw new Error("未配置 YOUTUBE_API_KEY");
    const results = await this.publicApi("search", {
      q: keyword,
      type: "video",
      videoCategoryId: "10",
      maxResults: "30",
      pageToken: page > 1 ? this.pageToken(keyword, page) : "",
    });
    const ids = (results.items ?? [])
      .map((item: any) => str(item.id?.videoId))
      .filter(Boolean);
    return this.videoDetails(ids);
  }

  playback(): Promise<PlaybackSource> {
    return Promise.reject(
      new Error(
        "YouTube 要求通过官方 IFrame Player 播放，当前版本不支持直接音频播放",
      ),
    );
  }

  lyric(): Promise<LyricResult> {
    return Promise.resolve({});
  }

  async playlists(): Promise<Playlist[]> {
    const data = await this.privateApi("playlists", {
      mine: "true",
      part: "snippet,contentDetails",
      maxResults: "50",
    });
    return (data.items ?? []).map((item: any) => ({
      id: str(item.id),
      name: str(item.snippet?.title),
      source: "youtube" as const,
      cover: str(item.snippet?.thumbnails?.high?.url) || undefined,
      count: num(item.contentDetails?.itemCount),
      owned: true,
    }));
  }

  async playlistSongs(playlist: Playlist): Promise<Song[]> {
    const data = await this.privateApi("playlistItems", {
      playlistId: playlist.id,
      part: "snippet,contentDetails",
      maxResults: "50",
    });
    const ids = (data.items ?? [])
      .map((item: any) => str(item.contentDetails?.videoId))
      .filter(Boolean);
    return this.videoDetails(ids);
  }

  private pageTokens = new Map<string, string>();

  private pageToken(keyword: string, page: number): string {
    if (page > 2) throw new Error("YouTube 搜索每次最多加载 60 条结果");
    return this.pageTokens.get(keyword) ?? "";
  }

  private async videoDetails(ids: string[]): Promise<Song[]> {
    if (!ids.length) return [];
    const data = await this.publicApi("videos", {
      id: ids.join(","),
      part: "snippet,contentDetails",
    });
    return (data.items ?? []).map(video);
  }

  private async publicApi(
    resource: string,
    params: Record<string, string>,
  ): Promise<any> {
    if (!this.apiKey) throw new Error("未配置 YOUTUBE_API_KEY");
    const query = new URLSearchParams({ ...params, key: this.apiKey });
    const response = await fetch(
      `https://www.googleapis.com/youtube/v3/${resource}?${query}`,
      { signal: AbortSignal.timeout(15000) },
    );
    const data = await readJSON(response, "YouTube");
    if (str(query.get("q")) && data.nextPageToken)
      this.pageTokens.set(str(query.get("q")), str(data.nextPageToken));
    return data;
  }

  private async privateApi(
    resource: string,
    params: Record<string, string>,
  ): Promise<any> {
    const token = await this.accessToken();
    const response = await fetch(
      `https://www.googleapis.com/youtube/v3/${resource}?${new URLSearchParams(params)}`,
      {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(15000),
      },
    );
    return readJSON(response, "YouTube");
  }

  private async accessToken(): Promise<string> {
    if (!this.account?.accessToken) throw new Error("请先登录 YouTube Music");
    if (this.account.expiresAt - Date.now() > 60_000)
      return this.account.accessToken;
    if (!this.account.refreshToken)
      throw new Error("Google 登录已过期，请重新登录");
    const token = await this.exchange(
      undefined,
      undefined,
      undefined,
      this.account.refreshToken,
    );
    this.account.accessToken = str(token.access_token);
    this.account.expiresAt = Date.now() + num(token.expires_in) * 1000;
    this.storage.save(this.account);
    return this.account.accessToken;
  }

  private async exchange(
    code?: string,
    redirectUri?: string,
    verifier?: string,
    refreshToken?: string,
  ): Promise<any> {
    const params = new URLSearchParams({
      client_id: this.clientId,
      client_secret: this.clientSecret,
    });
    if (refreshToken) {
      params.set("grant_type", "refresh_token");
      params.set("refresh_token", refreshToken);
    } else {
      params.set("grant_type", "authorization_code");
      params.set("code", code!);
      params.set("redirect_uri", redirectUri!);
      params.set("code_verifier", verifier!);
    }
    const response = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: params,
    });
    return readJSON(response, "Google 授权");
  }
}
