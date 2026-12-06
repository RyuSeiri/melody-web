export type ProviderId =
  | "qq"
  | "netease"
  | "kugou"
  | "bodian"
  | "spotify"
  | "amazon"
  | "apple"
  | "youtube"
  | "deezer";
export type SongSource = ProviderId | "local";

export const PROVIDER_NAMES: Record<ProviderId, string> = {
  netease: "网易云音乐",
  qq: "QQ 音乐",
  kugou: "酷狗音乐",
  bodian: "波点音乐",
  spotify: "Spotify",
  amazon: "Amazon Music",
  apple: "Apple Music",
  youtube: "YouTube Music",
  deezer: "Deezer",
};

export type Extra = Record<string, string | number | boolean | undefined>;

export interface Song {
  /** Stable identity: `<source>:<platform id>` or `local:<path>`. */
  key: string;
  source: SongSource;
  /** Platform track identifier (QQ songmid, NetEase id, Kugou hash, Bodian music id). */
  id?: string;
  title: string;
  artist: string;
  album: string;
  /** Seconds. */
  duration: number;
  cover?: string;
  /** Requires a paid membership on its platform. */
  vip?: boolean;
  path?: string;
  /** Platform-specific fields needed for playback (e.g. QQ media mid, Kugou quality hashes). */
  extra?: Extra;
}

export interface Playlist {
  id: string;
  name: string;
  source: SongSource;
  cover?: string;
  count?: number;
  owned?: boolean;
  extra?: Extra;
}

export type AudioQuality = "standard" | "exhigh" | "lossless";

export interface PlaybackSource {
  url: string;
  /** Only a preview clip is available (e.g. NetEase free trial). */
  trial?: boolean;
}

export interface LyricResult {
  lyric?: string;
  translation?: string;
}

export interface AccountStatus {
  loggedIn: boolean;
  nickname: string;
  avatar?: string;
}

export interface ProviderInfo {
  id: ProviderId;
  name: string;
  /** Supports pasting browser cookies as an alternative login. */
  cookieLogin: boolean;
  /** Which app should scan the QR code. */
  qrHint: string;
  /** Human-readable setup or capability limitation. */
  note?: string;
  account: AccountStatus;
}

export interface QRCodeResult {
  /** Data URL of the QR code image. */
  image: string;
  /** OAuth authorization page to open in a new browser tab. */
  url?: string;
}

export type ScanState =
  | { state: "waiting" }
  | { state: "scanned" }
  | { state: "expired" }
  | { state: "success"; nickname: string }
  | { state: "error"; message: string };

export type RepeatMode = "list" | "one" | "shuffle";
export type Theme = "system" | "dark" | "light" | "ocean" | "forest";
export type Language = "zh-CN" | "en" | "ja";

export interface Settings {
  volume: number;
  quality: AudioQuality;
  repeat: RepeatMode;
  searchProvider: ProviderId;
  theme: Theme;
  language: Language;
}

/** API used by the UI: online services go through the server, local music stays in the browser. */
export interface MelodyAPI {
  providers(): Promise<ProviderInfo[]>;
  music: {
    search(
      provider: ProviderId,
      keyword: string,
      page: number,
    ): Promise<Song[]>;
    playback(song: Song, quality: AudioQuality): Promise<PlaybackSource>;
    lyric(song: Song): Promise<LyricResult>;
    playlists(provider: ProviderId): Promise<Playlist[]>;
    playlistSongs(playlist: Playlist): Promise<Song[]>;
  };
  auth: {
    status(provider: ProviderId): Promise<AccountStatus>;
    qrcode(provider: ProviderId, method?: string): Promise<QRCodeResult>;
    poll(provider: ProviderId): Promise<ScanState>;
    importCookie(provider: ProviderId, cookie: string): Promise<AccountStatus>;
    logout(provider: ProviderId): Promise<void>;
  };
  /** Folder identifiers are display names (unique within the browser profile). */
  local: {
    folders(): Promise<string[]>;
    addFolder(): Promise<Song[]>;
    removeFolder(folder: string): Promise<Song[]>;
    songs(): Promise<Song[]>;
    rescan(): Promise<Song[]>;
    fileURL(path: string): Promise<string>;
    cover(path: string): Promise<string | null>;
  };
  playlists: {
    list(): Promise<Playlist[]>;
    create(name: string): Promise<Playlist>;
    remove(id: string): Promise<void>;
    rename(id: string, name: string): Promise<void>;
    songs(id: string): Promise<Song[]>;
    addSongs(id: string, songs: Song[]): Promise<number>;
    removeSong(id: string, key: string): Promise<void>;
  };
  settings: {
    get(): Promise<Settings>;
    set(patch: Partial<Settings>): Promise<Settings>;
  };
}
