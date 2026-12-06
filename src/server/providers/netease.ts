import crypto from "crypto";
import type {
  AccountStatus,
  AudioQuality,
  LyricResult,
  PlaybackSource,
  Playlist,
  ScanState,
  Song,
} from "../../shared/types";
import {
  type MusicProvider,
  type ProviderStorage,
  md5,
  num,
  parseCookieHeader,
  qrDataURL,
  readJSON,
  str,
} from "./provider";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

const EAPI_KEY = "e82ckenh8dichen8";
const EAPI_UA = "NeteaseMusic 9.0.90/5038 (iPhone; iOS 16.2; zh_CN)";
const LYRIC_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148";
const AUTH_COOKIES = ["MUSIC_U", "__csrf", "NMTID"];
const IOS_PLAYBACK_OVERRIDES = {
  os: "ios",
  appver: "9.0.90",
  osver: "16.2",
  channel: "distribution",
};

/** AES-128-ECB(PKCS7) over `path-36cd479b6b5-payload-36cd479b6b5-md5`, upper-case hex. */
export function eapiParams(apiPath: string, payload: string): string {
  const digest = md5(`nobody${apiPath}use${payload}md5forencrypt`);
  const message = `${apiPath}-36cd479b6b5-${payload}-36cd479b6b5-${digest}`;
  const cipher = crypto.createCipheriv(
    "aes-128-ecb",
    Buffer.from(EAPI_KEY),
    null,
  );
  return Buffer.concat([cipher.update(message, "utf8"), cipher.final()])
    .toString("hex")
    .toUpperCase();
}

interface NeteaseAccount {
  cookies: Record<string, string>;
  userId?: number;
  nickname?: string;
  avatar?: string;
}

function songFromNetease(item: Json): Song | undefined {
  const id = num(item?.id);
  if (!id) return undefined;
  const artists: Json[] = item.ar ?? item.artists ?? [];
  const album = item.al ?? item.album ?? {};
  const fee = num(item.fee);
  return {
    key: `netease:${id}`,
    source: "netease",
    id: String(id),
    title: str(item.name),
    artist: artists
      .map((a) => str(a?.name))
      .filter(Boolean)
      .join(" / "),
    album: str(album.name),
    duration: Math.round(num(item.dt ?? item.duration) / 1000),
    cover: album.picUrl
      ? `${str(album.picUrl).replace(/^http:/, "https:")}?param=300y300`
      : undefined,
    vip: fee === 1 || fee === 4,
  };
}

export class NeteaseProvider implements MusicProvider {
  readonly id = "netease" as const;
  readonly cookieLogin = true;
  readonly qrHint = "请使用网易云音乐 App 扫码登录";
  private account: NeteaseAccount;
  private readonly deviceId: string;
  private unikey = "";

  constructor(private readonly storage: ProviderStorage<NeteaseAccount>) {
    this.account = storage.load() ?? { cookies: {} };
    this.deviceId = storage.device("neteaseDeviceId", () =>
      (crypto.randomUUID() + crypto.randomUUID())
        .replace(/-/g, "")
        .slice(0, 52)
        .toUpperCase(),
    );
    if (this.loggedIn) void this.refreshProfile().catch(() => undefined);
  }

  private get loggedIn(): boolean {
    return !!this.account.cookies.MUSIC_U;
  }

  status(): AccountStatus {
    return {
      loggedIn: this.loggedIn,
      nickname: this.loggedIn ? this.account.nickname || "网易云音乐用户" : "",
      avatar: this.account.avatar,
    };
  }

  private save(): void {
    this.storage.save(this.loggedIn ? this.account : undefined);
  }

  // MARK: transport

  private async eapi(
    path: string,
    payload: Json,
    profile: "pc" | "ios" = "pc",
    overrides: Record<string, string> = {},
  ): Promise<Json> {
    const now = Date.now();
    const cookies = this.account.cookies;
    const header: Record<string, string> =
      profile === "pc"
        ? {
            os: "pc",
            appver: "3.1.17.204416",
            osver: "Microsoft-Windows-10-Professional-build-19045-64bit",
            deviceId: this.deviceId,
            versioncode: "140",
            mobilename: "",
            buildver: String(Math.floor(now / 1000)),
            resolution: "1920x1080",
            channel: "netease",
            requestId: `${now}_${String(Math.floor(Math.random() * 10000)).padStart(4, "0")}`,
            __csrf: cookies.__csrf ?? "",
          }
        : {
            os: "ios",
            appver: "9.0.90",
            osver: "18.0",
            buildver: String(Math.floor(now / 1000)),
            channel: "distribution",
            requestId: `${now}_0000`,
            __csrf: cookies.__csrf ?? "",
          };
    if (cookies.MUSIC_U) header.MUSIC_U = cookies.MUSIC_U;
    if (profile === "pc" && cookies.NMTID) header.NMTID = cookies.NMTID;
    Object.assign(header, overrides);
    const body = JSON.stringify({ ...payload, header, e_r: false });
    const cookieHeader = Object.entries(
      profile === "pc" ? { ...cookies, ...header } : cookies,
    )
      .map(([k, v]) => `${k}=${v}`)
      .join("; ");
    const response = await fetch(
      `https://interface.music.163.com/eapi${path}`,
      {
        method: "POST",
        headers: {
          "User-Agent": profile === "pc" ? EAPI_UA : LYRIC_UA,
          Referer: "https://music.163.com",
          "Content-Type": "application/x-www-form-urlencoded",
          Cookie: cookieHeader,
        },
        body: `params=${eapiParams("/api" + path, body)}`,
        signal: AbortSignal.timeout(15000),
      },
    );
    this.absorbCookies(response);
    const json = await readJSON(response, "网易云");
    const code = num(json?.code);
    if (code === 301) throw new Error("网易云登录已失效，请重新登录");
    return json;
  }

  private absorbCookies(response: Response): void {
    let changed = false;
    for (const raw of response.headers.getSetCookie()) {
      const first = raw.split(";")[0];
      const eq = first.indexOf("=");
      if (eq <= 0) continue;
      const name = first.slice(0, eq).trim();
      const value = first.slice(eq + 1).trim();
      if (!AUTH_COOKIES.includes(name) || !value || value === '""') continue;
      if (this.account.cookies[name] !== value) {
        this.account.cookies[name] = value;
        changed = true;
      }
    }
    if (changed && this.loggedIn) this.save();
  }

  // MARK: account

  async qrcode(): Promise<string> {
    const json = await this.eapi("/login/qrcode/unikey", { type: 3 });
    this.unikey = str(json.unikey);
    if (!this.unikey) throw new Error("获取网易云二维码失败，请稍后重试");
    return qrDataURL(`https://music.163.com/login?codekey=${this.unikey}`);
  }

  async poll(): Promise<ScanState> {
    if (!this.unikey) return { state: "expired" };
    const json = await this.eapi("/login/qrcode/client/login", {
      key: this.unikey,
      type: 3,
    });
    switch (num(json.code)) {
      case 800:
        this.unikey = "";
        return { state: "expired" };
      case 801:
        return { state: "waiting" };
      case 802:
        return { state: "scanned" };
      case 803:
        this.unikey = "";
        if (!this.account.cookies.MUSIC_U)
          return {
            state: "error",
            message: "已确认登录，但未获取到网易云登录凭证",
          };
        await this.refreshProfile();
        this.save();
        return { state: "success", nickname: this.status().nickname };
      default:
        return {
          state: "error",
          message: str(json.message) || `网易云登录接口异常（${json.code}）`,
        };
    }
  }

  private async refreshProfile(): Promise<void> {
    const json = await this.eapi("/nuser/account/get", {});
    const profile = json?.profile;
    const userId = num(profile?.userId ?? json?.account?.id);
    if (!userId) throw new Error("无法读取网易云账号信息，请确认登录凭证有效");
    this.account.userId = userId;
    this.account.nickname = str(profile?.nickname) || this.account.nickname;
    this.account.avatar =
      str(profile?.avatarUrl).replace(/^http:/, "https:") ||
      this.account.avatar;
    this.save();
  }

  async importCookie(cookie: string): Promise<AccountStatus> {
    const dict = parseCookieHeader(cookie);
    if (!dict.MUSIC_U)
      throw new Error(
        "Cookie 中缺少 MUSIC_U，请在已登录的 music.163.com 页面复制完整 Cookie",
      );
    const previous = this.account;
    this.account = {
      cookies: Object.fromEntries(
        AUTH_COOKIES.filter((k) => dict[k]).map((k) => [k, dict[k]]),
      ),
    };
    try {
      await this.refreshProfile();
    } catch (error) {
      this.account = previous;
      throw error;
    }
    return this.status();
  }

  logout(): void {
    this.account = { cookies: {} };
    this.unikey = "";
    this.storage.save(undefined);
  }

  // MARK: catalog

  async search(keyword: string, page: number): Promise<Song[]> {
    const json = await this.eapi("/cloudsearch/pc", {
      s: keyword,
      type: 1,
      limit: 30,
      offset: (Math.max(page, 1) - 1) * 30,
      total: true,
    });
    return (json?.result?.songs ?? [])
      .map(songFromNetease)
      .filter((s: Song | undefined): s is Song => !!s);
  }

  async playback(song: Song, quality: AudioQuality): Promise<PlaybackSource> {
    const levels =
      quality === "lossless"
        ? ["lossless", "exhigh", "standard"]
        : quality === "exhigh"
          ? ["exhigh", "standard"]
          : ["standard"];
    let trial: PlaybackSource | undefined;
    let lastCode = 0;
    let lastMessage = "";
    for (const level of levels) {
      const payload = { ids: `[${song.id}]`, level, encodeType: "flac" };
      // The desktop profile intermittently answers -460 for playable tiers; start with the iOS profile like the Swift client.
      let json = await this.eapi(
        "/song/enhance/player/url/v1",
        payload,
        "pc",
        IOS_PLAYBACK_OVERRIDES,
      );
      if (num(json?.code) === -460)
        json = await this.eapi("/song/enhance/player/url/v1", payload);
      const item = json?.data?.[0];
      lastCode = num(item?.code ?? json?.code);
      lastMessage = str(json?.message);
      const url = str(item?.url);
      if (!url) continue;
      if (item.freeTrialInfo) {
        trial ??= { url, trial: true };
        continue;
      }
      return { url };
    }
    if (trial) return trial;
    if (lastCode === -460)
      throw new Error(
        `网易云拒绝了请求：${lastMessage || "网络环境存在风险"}（中国大陆以外的网络通常无法播放）`,
      );
    if (!this.loggedIn) throw new Error("暂无播放地址，登录网易云音乐后再试");
    throw new Error(
      song.vip
        ? "该歌曲需要网易云黑胶会员或单独购买"
        : `暂无版权或无法获取播放地址（${lastCode}）`,
    );
  }

  async lyric(song: Song): Promise<LyricResult> {
    let json: Json;
    try {
      json = await this.eapi(
        "/song/lyric/v1",
        {
          id: song.id,
          cp: false,
          tv: 0,
          lv: 0,
          rv: 0,
          kv: 0,
          yv: 0,
          ytv: 0,
          yrv: 0,
        },
        "ios",
      );
    } catch {
      json = await this.eapi(
        "/song/lyric",
        { id: song.id, tv: -1, lv: -1, rv: -1, kv: -1, _nmclfl: 1 },
        "ios",
      );
    }
    return {
      lyric: str(json?.lrc?.lyric) || undefined,
      translation: str(json?.tlyric?.lyric) || undefined,
    };
  }

  // MARK: library

  async playlists(): Promise<Playlist[]> {
    if (!this.loggedIn) return [];
    if (!this.account.userId) await this.refreshProfile();
    const uid = this.account.userId!;
    const json = await this.eapi("/user/playlist", {
      uid,
      limit: 1000,
      offset: 0,
      includeVideo: true,
    });
    const rows: Json[] = json?.playlist ?? [];
    return rows
      .map((row): Playlist => {
        const liked = num(row.specialType) === 5;
        return {
          id: `netease:${row.id}`,
          name: liked ? "我喜欢的音乐" : str(row.name),
          source: "netease",
          cover: row.coverImgUrl
            ? `${str(row.coverImgUrl).replace(/^http:/, "https:")}?param=300y300`
            : undefined,
          count: num(row.trackCount),
          owned: num(row.creator?.userId) === uid,
        };
      })
      .sort(
        (a, b) =>
          Number(b.name === "我喜欢的音乐") -
            Number(a.name === "我喜欢的音乐") ||
          Number(!!b.owned) - Number(!!a.owned),
      );
  }

  async playlistSongs(playlist: Playlist): Promise<Song[]> {
    const id = playlist.id.replace(/^netease:/, "");
    const detail = await this.eapi("/v6/playlist/detail", {
      id,
      n: 100000,
      s: 8,
    });
    if (num(detail?.code) !== 200 && !detail?.playlist)
      throw new Error(str(detail?.message) || "歌单读取失败");
    const ids: number[] = (detail?.playlist?.trackIds ?? [])
      .map((t: Json) => num(t?.id))
      .filter(Boolean);
    const known = new Map<number, Json>(
      (detail?.playlist?.tracks ?? []).map((t: Json) => [num(t.id), t]),
    );
    const missing = ids.filter((tid) => !known.has(tid));
    for (let i = 0; i < missing.length; i += 500) {
      const batch = missing.slice(i, i + 500);
      const json = await this.eapi("/v3/song/detail", {
        c: JSON.stringify(batch.map((tid) => ({ id: tid }))),
      });
      for (const song of json?.songs ?? []) known.set(num(song.id), song);
    }
    const order = ids.length ? ids : [...known.keys()];
    return order
      .map((tid) => songFromNetease(known.get(tid)))
      .filter((s): s is Song => !!s);
  }
}
