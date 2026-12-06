import type {
  AccountStatus,
  LyricResult,
  PlaybackSource,
  Playlist,
  ScanState,
  Song,
} from "../../shared/types";
import type { MusicProvider, ProviderStorage } from "./provider";

interface AmazonAccount {
  accessToken: string;
}

export class AmazonProvider implements MusicProvider {
  readonly id = "amazon" as const;
  readonly cookieLogin = false;
  readonly qrHint = "Amazon Music 需要受邀使用其闭测 API";
  readonly note =
    "Amazon Music Web API 当前为闭测；已获批准的应用需另外完成 Login with Amazon 接入。";

  constructor(private readonly storage: ProviderStorage<AmazonAccount>) {}

  status(): AccountStatus {
    return { loggedIn: false, nickname: "" };
  }

  private unsupported(action: string): never {
    throw new Error(
      `Amazon Music ${action}需要官方闭测 API 批准和 Login with Amazon 凭据`,
    );
  }

  qrcode(): Promise<string> {
    this.unsupported("登录");
  }

  poll(): Promise<ScanState> {
    return Promise.resolve({
      state: "error",
      message: "Amazon Music Web API 尚未开放公开申请",
    });
  }

  importCookie(): Promise<AccountStatus> {
    return Promise.reject(new Error("Amazon Music 不支持 Cookie 登录"));
  }

  logout(): void {
    this.storage.save(undefined);
  }

  search(): Promise<Song[]> {
    this.unsupported("搜索");
  }

  playback(): Promise<PlaybackSource> {
    this.unsupported("播放");
  }

  lyric(): Promise<LyricResult> {
    return Promise.resolve({});
  }

  playlists(): Promise<Playlist[]> {
    this.unsupported("歌单读取");
  }

  playlistSongs(): Promise<Song[]> {
    this.unsupported("歌单读取");
  }
}
