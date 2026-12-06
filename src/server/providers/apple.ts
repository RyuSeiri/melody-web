import type {
  AccountStatus,
  LyricResult,
  PlaybackSource,
  Playlist,
  ScanState,
  Song,
} from "../../shared/types";
import {
  type MusicProvider,
  type ProviderStorage,
  num,
  qrDataURL,
  readJSON,
  str,
} from "./provider";

interface AppleAccount {
  userToken: string;
}

function track(item: any): Song {
  const attributes = item.attributes ?? {};
  const artwork = attributes.artwork;
  return {
    key: `apple:${item.id}`,
    source: "apple",
    id: str(item.id),
    title: str(attributes.name),
    artist: str(attributes.artistName),
    album: str(attributes.albumName),
    duration: Math.round(num(attributes.durationInMillis) / 1000),
    cover: artwork
      ? str(artwork.url).replace("{w}", "300").replace("{h}", "300")
      : undefined,
  };
}

export class AppleProvider implements MusicProvider {
  readonly id = "apple" as const;
  readonly cookieLogin = false;
  readonly qrHint = "Apple Music 需要通过 MusicKit 完成用户授权";
  readonly note =
    "完整账号授权和播放需 MusicKit JS；当前版本可使用配置的开发者令牌搜索曲库。";
  private account: AppleAccount | undefined;

  constructor(private readonly storage: ProviderStorage<AppleAccount>) {
    this.account = storage.load();
  }

  status(): AccountStatus {
    return {
      loggedIn: !!this.account?.userToken,
      nickname: this.account ? "Apple Music 用户" : "",
    };
  }

  async qrcode(): Promise<string> {
    const token = process.env.APPLE_MUSIC_USER_TOKEN?.trim();
    if (!token)
      throw new Error(
        "Apple Music 用户授权尚需 MusicKit JS 集成；暂时可通过 APPLE_MUSIC_USER_TOKEN 配置",
      );
    this.account = { userToken: token };
    this.storage.save(this.account);
    return qrDataURL("https://music.apple.com/");
  }

  async poll(): Promise<ScanState> {
    return this.account?.userToken
      ? { state: "success", nickname: "Apple Music 用户" }
      : { state: "waiting" };
  }

  importCookie(): Promise<AccountStatus> {
    return Promise.reject(new Error("Apple Music 不支持 Cookie 登录"));
  }

  logout(): void {
    this.account = undefined;
    this.storage.save(undefined);
  }

  async search(keyword: string, page: number): Promise<Song[]> {
    const data = await this.api(
      `catalog/${process.env.APPLE_MUSIC_STOREFRONT ?? "cn"}/search`,
      {
        term: keyword,
        types: "songs",
        limit: "25",
        offset: String((page - 1) * 25),
      },
    );
    return (data.results?.songs?.data ?? []).map(track);
  }

  playback(): Promise<PlaybackSource> {
    return Promise.reject(
      new Error(
        "Apple Music 必须通过官方 MusicKit JS 播放，当前版本不提取音频流",
      ),
    );
  }

  lyric(): Promise<LyricResult> {
    return Promise.resolve({});
  }

  async playlists(): Promise<Playlist[]> {
    if (!this.account?.userToken)
      throw new Error("请先配置 Apple Music 用户令牌");
    const data = await this.api("me/library/playlists", { limit: "100" }, true);
    return (data.data ?? []).map((item: any) => ({
      id: str(item.id),
      name: str(item.attributes?.name),
      source: "apple" as const,
      cover:
        str(item.attributes?.artwork?.url)
          ?.replace("{w}", "300")
          .replace("{h}", "300") || undefined,
      owned: true,
    }));
  }

  async playlistSongs(playlist: Playlist): Promise<Song[]> {
    const data = await this.api(
      `me/library/playlists/${encodeURIComponent(playlist.id)}`,
      { include: "tracks" },
      true,
    );
    return (data.data?.[0]?.relationships?.tracks?.data ?? []).map(track);
  }

  private async api(
    path: string,
    params: Record<string, string>,
    user = false,
  ): Promise<any> {
    const developerToken = process.env.APPLE_MUSIC_DEVELOPER_TOKEN?.trim();
    if (!developerToken) throw new Error("未配置 APPLE_MUSIC_DEVELOPER_TOKEN");
    const headers: Record<string, string> = {
      Authorization: `Bearer ${developerToken}`,
    };
    if (user) {
      if (!this.account?.userToken)
        throw new Error("未配置 Apple Music 用户令牌");
      headers["Music-User-Token"] = this.account.userToken;
    }
    const response = await fetch(
      `https://api.music.apple.com/v1/${path}?${new URLSearchParams(params)}`,
      { headers, signal: AbortSignal.timeout(15000) },
    );
    return readJSON(response, "Apple Music");
  }
}
