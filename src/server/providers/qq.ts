import type {
  AccountStatus,
  AudioQuality,
  LyricResult,
  PlaybackSource,
  Playlist,
  ScanState,
  Song,
} from "../../shared/types";
import { QQAuth, type PersistedAccount } from "../qq/auth";
import { QQMusicAPI } from "../qq/api";
import type { MusicProvider, ProviderStorage } from "./provider";

export class QQProvider implements MusicProvider {
  readonly id = "qq" as const;
  readonly cookieLogin = true;
  readonly qrHint = "请使用手机 QQ 或微信扫码登录";
  private readonly auth: QQAuth;
  private readonly api: QQMusicAPI;

  constructor(storage: ProviderStorage<PersistedAccount>) {
    this.auth = new QQAuth(storage.load(), (account) => storage.save(account));
    const guid = storage.device("qqGuid", () =>
      String(100000000 + Math.floor(Math.random() * 900000000)),
    );
    this.api = new QQMusicAPI(this.auth, () => guid);
    void this.auth.fetchProfile().catch(() => undefined);
  }

  status(): AccountStatus {
    return this.auth.status();
  }

  async qrcode(method = "qq"): Promise<string> {
    if (method === "wechat") return this.auth.fetchWeChatQRCode();
    return `data:image/png;base64,${(await this.auth.fetchQRCode()).toString("base64")}`;
  }

  poll(): Promise<ScanState> {
    return this.auth.poll();
  }

  async importCookie(cookie: string): Promise<AccountStatus> {
    this.auth.importCookieHeader(cookie);
    await this.auth.fetchProfile();
    return this.auth.status();
  }

  logout(): void {
    this.auth.logout();
  }

  search(keyword: string, page: number): Promise<Song[]> {
    return this.api.searchSongs(keyword, page);
  }

  playback(song: Song, quality: AudioQuality): Promise<PlaybackSource> {
    return this.api.playback(song, quality);
  }

  lyric(song: Song): Promise<LyricResult> {
    return this.api.lyric(song);
  }

  playlists(): Promise<Playlist[]> {
    return this.api.userPlaylists();
  }

  playlistSongs(playlist: Playlist): Promise<Song[]> {
    return this.api.playlistSongs(playlist);
  }
}
