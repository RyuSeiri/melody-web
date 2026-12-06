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
  qrDataURL,
  str,
} from "./provider";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

const API = "https://bd-api.kuwo.cn";
const LYRIC = "https://mlyric.kuwo.cn";
const QR_LIFETIME_MS = 5 * 60 * 1000;

/** `URLSearchParams`-style encoding (space → `+`), which the signature is computed over. */
export function bodianFormEncode(items: [string, string][]): string {
  const encode = (value: string) =>
    value
      .split(" ")
      .map((part) =>
        encodeURIComponent(part).replace(
          /[!'()~]/g,
          (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase(),
        ),
      )
      .join("+");
  return items.map(([k, v]) => `${encode(k)}=${encode(v)}`).join("&");
}

/** md5("kuwotest" + sorted ASCII alphanumerics of the query [+ md5(body + "kuwotest")] + path). */
export function bodianSign(path: string, query: string, body = ""): string {
  let seed =
    "kuwotest" +
    [...query]
      .filter((c) => /[A-Za-z0-9]/.test(c))
      .sort()
      .join("");
  if (body) seed += md5(body + "kuwotest");
  return md5(seed + path);
}

function cover(value: unknown): string | undefined {
  let text = str(value);
  if (!text) return undefined;
  if (/^http:\/\/[\w-]+\.kuwo\.cn\//.test(text))
    text = "https://" + text.slice(7);
  return text;
}

function idString(value: unknown): string | undefined {
  const text = str(value);
  return /^[1-9]\d{0,19}$/.test(text) ? text : undefined;
}

export function songFromBodian(item: Json): Song | undefined {
  const id = idString(item?.id);
  if (!id) return undefined;
  const artists: Json[] = Array.isArray(item.artists)
    ? item.artists
    : [{ name: item.artist }];
  const freeSign = str(item.freeSign) || str(item.fsig);
  return {
    key: `bodian:${id}`,
    source: "bodian",
    id,
    title: str(item.songName) || str(item.name),
    artist:
      artists
        .map((a) => str(a?.name))
        .filter(Boolean)
        .join(" / ") || str(item.artist),
    album: str(item.album),
    duration: Math.max(0, num(item.duration)),
    cover: cover(item.albumPic),
    vip: num(item.payInfo?.paytype) > 0,
    extra: { freeSign: freeSign || undefined },
  };
}

/** Kuwo lyrics: `<a,b>` word tags are dropped; a repeated timestamp carries that line's translation. */
export function parseBodianLyric(content: string): LyricResult {
  const lrc: string[] = [];
  const translation: string[] = [];
  const seen = new Set<number>();
  for (const raw of content.split(/\r?\n/)) {
    const line = raw.trim();
    const head = /^\[(\d+):(\d+(?:\.\d+)?)\]/.exec(line);
    if (!head) continue;
    const start =
      parseInt(head[1], 10) * 60000 + Math.round(parseFloat(head[2]) * 1000);
    const plain = line.slice(head[0].length).replace(/<-?\d+,-?\d+>/g, "");
    if (seen.has(start)) {
      if (plain.trim()) translation.push(head[0] + plain);
      continue;
    }
    seen.add(start);
    lrc.push(head[0] + plain);
  }
  return {
    lyric: lrc.join("\n") || undefined,
    translation: translation.join("\n") || undefined,
  };
}

interface BodianAccount {
  userid: string;
  token: string;
  nickname?: string;
  avatar?: string;
}

export class BodianProvider implements MusicProvider {
  readonly id = "bodian" as const;
  readonly cookieLogin = false;
  readonly qrHint = "请使用波点音乐 App 扫码登录";
  private account: BodianAccount | undefined;
  private readonly deviceId: string;
  private qr: { key: string; expiresAt: number } | undefined;

  constructor(private readonly storage: ProviderStorage<BodianAccount>) {
    this.account = storage.load();
    this.deviceId = storage.device("bodianDeviceId", () =>
      crypto.randomBytes(16).toString("hex"),
    );
  }

  status(): AccountStatus {
    return {
      loggedIn: !!this.account,
      nickname: this.account
        ? this.account.nickname || `波点用户 ${this.account.userid}`
        : "",
      avatar: this.account?.avatar,
    };
  }

  private async call(
    path: string,
    opts: {
      params?: [string, string][];
      body?: Json;
      method?: string;
      signed?: boolean;
      anonymous?: boolean;
      lyric?: boolean;
    } = {},
  ): Promise<Json> {
    const account = opts.anonymous ? undefined : this.account;
    const method = opts.method ?? "GET";
    const query: [string, string][] = [
      ...(opts.params ?? []),
      ["uid", account?.userid ?? "-1"],
      ["token", account?.token ?? ""],
    ];
    const bodyText =
      opts.body && method !== "GET" ? JSON.stringify(sortKeys(opts.body)) : "";
    if (opts.signed) {
      query.push(["timestamp", String(Date.now())]);
      query.push(["sign", bodianSign(path, bodianFormEncode(query), bodyText)]);
    }
    const headers: Record<string, string> = {
      "User-Agent": "Dart/3.3 (dart:io)",
      plat: "win",
      channel: "W1",
      ver: "1.1.7",
      svrver: "13",
      "api-ver": "application/json",
      brand: "Windows",
      net: "wifi",
      devid: this.deviceId,
      qimei36: this.deviceId,
      "Content-Type": "application/json",
    };
    if (account) {
      headers.uid = account.userid;
      headers.token = account.token;
    }
    const response = await fetch(
      `${opts.lyric ? LYRIC : API}${path}?${bodianFormEncode(query)}`,
      {
        method,
        headers,
        body: bodyText || undefined,
        signal: AbortSignal.timeout(15000),
      },
    );
    if (response.status === 401) {
      if (account) this.expire();
      throw new Error("波点音乐登录已失效，请重新登录");
    }
    if (!response.ok)
      throw new Error(`波点音乐请求失败（HTTP ${response.status}）`);
    const json: Json = await response.json().catch(() => null);
    if (!json) throw new Error("波点音乐响应解析失败");
    const code = num(json.code);
    if (code === 200) return json;
    if (code === 407)
      throw new Error(
        str(json.msg) || "由于版权保护，该资源仅限中国大陆地区使用",
      );
    if (code === 11012) {
      if (account) this.expire();
      throw new Error("需要登录波点音乐");
    }
    if (code === 20018) throw new Error("暂无播放权限");
    const error = new Error(
      str(json.msg) || `波点音乐接口错误（${code}）`,
    ) as Error & { code?: number };
    error.code = code;
    throw error;
  }

  private async data(
    path: string,
    params: [string, string][] = [],
  ): Promise<Json> {
    return (await this.call(`/api/${path}`, { params })).data ?? {};
  }

  private expire(): void {
    this.account = undefined;
    this.storage.save(undefined);
  }

  // MARK: account

  async qrcode(): Promise<string> {
    const json = await this.call("/api/ucenter/login/qrCode", {
      signed: true,
      anonymous: true,
    });
    const key = str(json?.data?.qrCode);
    if (!key) throw new Error("获取波点二维码失败，请稍后重试");
    this.qr = { key, expiresAt: Date.now() + QR_LIFETIME_MS };
    return qrDataURL(
      `https://bodian-oia.kuwo.cn/bodian/download.html?pageName=login_pc&pt=3&id=${encodeURIComponent(key)}`,
    );
  }

  async poll(): Promise<ScanState> {
    const qr = this.qr;
    if (!qr || qr.expiresAt <= Date.now()) {
      this.qr = undefined;
      return { state: "expired" };
    }
    const json = await this.call("/api/ucenter/login/qrCodeStatus", {
      params: [["qrCode", qr.key]],
      signed: true,
      anonymous: true,
    });
    switch (num(json?.data?.status)) {
      case 1:
        return { state: "waiting" };
      case 2:
        this.qr = undefined;
        return { state: "expired" };
      case 3:
        break;
      default:
        return { state: "error", message: "波点登录接口异常，请重试" };
    }
    let login: Json;
    try {
      login =
        (
          await this.call("/api/ucenter/users/login", {
            body: { authType: 10, qrCode: qr.key },
            method: "POST",
            signed: true,
            anonymous: true,
          })
        ).data ?? {};
    } catch (error) {
      if ((error as { code?: number }).code === 11027)
        return { state: "scanned" };
      throw error;
    }
    const user = login.userInfo ?? login.user ?? {};
    const ids = [login.id, login.uid, user.id, user.uid]
      .map(idString)
      .filter(Boolean);
    const token = str(login.token).trim();
    if (!ids.length || ids.some((v) => v !== ids[0]) || !token) {
      return { state: "error", message: "波点登录返回的账号信息无效，请重试" };
    }
    this.qr = undefined;
    this.account = {
      userid: ids[0]!,
      token,
      nickname: str(user.nickname) || undefined,
      avatar: cover(user.headImg ?? user.avatarUrl),
    };
    this.storage.save(this.account);
    return { state: "success", nickname: this.status().nickname };
  }

  async importCookie(): Promise<AccountStatus> {
    throw new Error("波点音乐仅支持扫码登录");
  }

  logout(): void {
    this.account = undefined;
    this.qr = undefined;
    this.storage.save(undefined);
  }

  // MARK: catalog

  async search(keyword: string, page: number): Promise<Song[]> {
    const trimmed = keyword.trim();
    if (!trimmed || trimmed.length > 500) return [];
    const data = await this.data("search/music/list", [
      ["keyword", trimmed],
      ["correct", "1"],
      ["pn", String(Math.max(page, 1) - 1)],
      ["rn", "30"],
    ]);
    return (data.resultList ?? [])
      .map(songFromBodian)
      .filter((s: Song | undefined): s is Song => !!s);
  }

  async playback(song: Song, quality: AudioQuality): Promise<PlaybackSource> {
    const id = song.id ?? "";
    const freeSign = str(song.extra?.freeSign).slice(0, 4096);
    const right = (
      await this.call("/api/play/music/v2/checkRight", {
        params: [
          ["musicId", id],
          ["freeSign", freeSign],
        ],
        signed: true,
      })
    ).data;
    const status = right?.status;
    if (num(status) === 3) throw new Error("该歌曲仅支持试听，需要波点会员");
    if (status === undefined || status === null || num(status) === 7) {
      throw new Error(
        this.account ? "当前账号无法播放该歌曲" : "需要登录波点音乐后播放",
      );
    }
    const [format, br] =
      quality === "standard"
        ? ["mp3", "128kmp3"]
        : quality === "exhigh"
          ? ["mp3", "320kmp3"]
          : ["flac", "2000kflac"];
    const audio =
      (
        await this.call("/api/play/music/v2/audioUrl", {
          params: [
            ["devId", this.deviceId],
            ["musicId", id],
            ["format", format],
            ["br", br],
            ["freeSign", freeSign],
          ],
          signed: true,
        })
      ).data ?? {};
    const url = str(audio.audioHttpsUrl) || str(audio.audioUrl);
    if (!/^https?:\/\/[^/@]+\//i.test(url))
      throw new Error("波点音乐未返回有效的播放地址");
    return { url };
  }

  async lyric(song: Song): Promise<LyricResult> {
    const query = `type=lyric&req=2&lrcx=1&rid=${song.id}&songname=&artist=&corp=kuwo&fromchannel=bodian`;
    const json = await this.call("/mobi.s", {
      params: [
        ["f", "bodian"],
        ["q", Buffer.from(query).toString("base64")],
      ],
      anonymous: true,
      lyric: true,
    });
    const content = str(json?.data?.content);
    return content
      ? parseBodianLyric(Buffer.from(content, "base64").toString("utf8"))
      : {};
  }

  // MARK: library

  private async allPages(
    path: string,
    extra: [string, string][],
    field: string,
    firstPage: number,
    maxItems = 2000,
  ): Promise<Json[]> {
    const rows: Json[] = [];
    for (let page = firstPage; rows.length < maxItems; page++) {
      const data = await this.data(path, [
        ...extra,
        ["pn", String(page)],
        ["rn", "100"],
      ]);
      const batch: Json[] = data.resultList ?? data[field] ?? [];
      rows.push(...batch);
      const total = data.total === undefined ? undefined : num(data.total);
      const fetched = (page - firstPage + 1) * 100;
      if (
        !batch.length ||
        (total !== undefined ? fetched >= total : batch.length < 100)
      )
        break;
    }
    return rows;
  }

  private toPlaylist(
    item: Json,
    source: number,
    owned: boolean,
    name?: string,
  ): Playlist | undefined {
    const id = idString(item?.id);
    if (!id) return undefined;
    return {
      id: `bodian:${id}`,
      name: name ?? str(item.name),
      source: "bodian",
      cover: cover(item.pic),
      count: num(item.musicCount ?? item.musicCnt),
      owned,
      extra: { playlistId: id, listSource: source },
    };
  }

  async playlists(): Promise<Playlist[]> {
    if (!this.account) return [];
    const uid = this.account.userid;
    const user: [string, string][] = [
      ["userId", uid],
      ["fromUid", uid],
    ];
    const [fond, own, collected] = await Promise.all([
      this.data("service/playlist/fond", user).catch(() => ({})),
      this.data("service/playlist/userCreate", user),
      this.allPages("service/collect/4/list", user, "playLists", 1, 1000).catch(
        () => [],
      ),
    ]);
    const lists: Playlist[] = [];
    const liked =
      fond?.id !== undefined
        ? this.toPlaylist(fond, 5, true, "我喜欢")
        : undefined;
    if (liked) lists.push(liked);
    for (const row of own.playLists ?? []) {
      const item = this.toPlaylist(row, 5, true);
      if (item) lists.push(item);
    }
    const ids = new Set(lists.map((p) => p.id));
    for (const row of collected) {
      if (num(row.sourceType) === 6) continue;
      const item = this.toPlaylist(row, num(row.sourceType) || 4, false);
      if (item && !ids.has(item.id)) lists.push(item);
    }
    return lists;
  }

  async playlistSongs(playlist: Playlist): Promise<Song[]> {
    const id =
      str(playlist.extra?.playlistId) || playlist.id.replace(/^bodian:/, "");
    const source = String(num(playlist.extra?.listSource) || 4);
    const rows = await this.allPages(
      `service/playlist/${id}/musicList`,
      [["source", source]],
      "list",
      1,
    );
    return rows.map(songFromBodian).filter((s): s is Song => !!s);
  }
}

/** Swift serializes request bodies with sorted keys; the signature covers those exact bytes. */
function sortKeys(value: Json): Json {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, sortKeys(value[k])]),
    );
  }
  return value;
}
