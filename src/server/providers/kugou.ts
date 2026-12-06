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
  deepArray,
  deepValue,
  encodeQuery,
  md5,
  num,
  qrDataURL,
  readJSON,
  str,
} from "./provider";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

const GATEWAY = "https://gateway.kugou.com";
const LOGIN_BASE = "https://login-user.kugou.com";
const APPID = "3116";
const CLIENTVER = "11440";
const UPSTREAM_APPID = "1005";
const UPSTREAM_CLIENTVER = "20489";
const UPSTREAM_SALT = "OIlwieks28dk2k092lksi2UIkp";
const ANDROID_KEY = "LnT6xpN3khm36zse0QzvmgTZ3waWdRSA";
const WEB_KEY = "NVPh5oo715z5DIWAeQlhMDsWXXQV4hwt";
const PLAY_SALT = "kgcloudv2";
const ANDROID_UA = "Android15-1070-11440-46-0-DiscoveryDRADProtocol-wifi";
const BROWSER_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";
const KG_HEADERS = {
  "kg-rc": "1",
  "kg-thash": "5d816a0",
  "kg-rec": "1",
  "kg-rf": "B9EDA08A64250DEFFBCADDEE00F8F25F",
};

type Credentials = Record<string, string>;

const sortedPairs = (params: Record<string, string>): string =>
  Object.keys(params)
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join("");

export const kugouSign = {
  android: (params: Record<string, string>, body = ""): string =>
    md5(`${ANDROID_KEY}${sortedPairs(params)}${body}${ANDROID_KEY}`),
  upstream: (params: Record<string, string>, body = ""): string =>
    md5(`${UPSTREAM_SALT}${sortedPairs(params)}${body}${UPSTREAM_SALT}`),
  web: (params: Record<string, string>): string =>
    md5(`${WEB_KEY}${sortedPairs(params)}${WEB_KEY}`),
};

/** First 15 hex digits of md5(seed) as a decimal string. */
export function kugouMid(seed: string): string {
  return BigInt("0x" + md5(seed).slice(0, 15)).toString();
}

function clean(value: string): string {
  return value
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/\.(mp3|flac|m4a|aac|ogg|wav)$/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

const first = (...values: unknown[]): string =>
  values.map((v) => clean(str(v))).find(Boolean) ?? "";

/** Normalizes complete-search, cloud-list and legacy track rows into a Song. */
export function songFromKugou(raw: Json): Song | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const trans = raw.trans_param ?? raw.transParam ?? {};
  const authors: Json[] = raw.singerinfo ?? raw.authors ?? [];
  const authorNames = authors
    .map((a) => first(a?.name, a?.author_name, a?.singername))
    .filter(Boolean)
    .join(" / ");
  const hashes: Record<string, string> = {};
  const qualityHashes: [string, unknown][] = [
    [
      "standard",
      raw["128hash"] ??
        raw.hash ??
        raw.Hash ??
        raw.file_hash ??
        raw.FileHash ??
        trans.ogg_128_hash,
    ],
    [
      "exhigh",
      raw["320hash"] ?? raw.HQFileHash ?? raw.HQHash ?? trans.ogg_320_hash,
    ],
    [
      "lossless",
      raw.sqhash ??
        raw.SQFileHash ??
        raw.flac_hash ??
        raw.SQHash ??
        trans.sqhash,
    ],
  ];
  for (const [key, value] of qualityHashes)
    if (str(value)) hashes[key] = str(value);
  const hash =
    str(
      raw.FileHash ?? raw.Hash ?? raw.hash ?? raw.file_hash ?? raw.audio_hash,
    ) ||
    hashes.exhigh ||
    hashes.standard ||
    hashes.lossless ||
    "";
  const albumAudioId = str(
    raw.AlbumAudioID ??
      raw.MixSongID ??
      raw.album_audio_id ??
      raw.albumAudioId ??
      raw.audio_id ??
      raw.mixsongid ??
      raw.songid,
  );

  let title = first(
    raw.SongName,
    raw.OriSongName,
    raw.songname,
    raw.song_name,
    raw.name,
    raw.title,
  );
  let artist =
    first(
      raw.SingerName,
      raw.singername,
      raw.singer_name,
      raw.author_name,
      raw.singer,
      raw.artist,
    ) || authorNames;
  const filename = first(raw.FileName, raw.filename);
  if (filename) {
    const parts = filename.split(" - ");
    if (parts.length >= 2) {
      if (!artist) artist = clean(parts[0]);
      if (!title || title === filename)
        title = clean(parts.slice(1).join(" - "));
    } else if (!title) {
      title = filename;
    }
  }
  if (!title || (!hash && !albumAudioId)) return undefined;
  const cover = str(
    raw.Image ??
      raw.ImageUrl ??
      raw.AlbumImg ??
      raw.album_sizable_cover ??
      raw.sizable_cover ??
      raw.pic ??
      raw.img ??
      raw.image ??
      raw.cover ??
      trans.union_cover,
  )
    .replace("{size}", "300")
    .replace(/^http:\/\//, "https://");
  const durRaw = num(
    raw.Duration ??
      raw.duration ??
      raw.timelength ??
      raw.time_length ??
      raw.timelen ??
      raw.timeLen ??
      raw.interval,
  );
  const privilege = num(raw.Privilege ?? raw.privilege);
  const payType = num(raw.PayType ?? raw.pay_type);
  return {
    key: `kugou:${(hash || albumAudioId).toLowerCase()}`,
    source: "kugou",
    id: hash.toUpperCase(),
    title,
    artist: artist || "未知歌手",
    album: first(
      raw.AlbumName,
      raw.album_name,
      raw.albumname,
      raw.albuminfo?.name,
      typeof raw.album === "string" ? raw.album : "",
    ),
    duration: Math.round(durRaw > 1000 ? durRaw / 1000 : durRaw),
    cover: cover || undefined,
    vip: privilege >= 9 || payType === 3,
    extra: {
      albumAudioId: albumAudioId || undefined,
      albumId:
        str(raw.AlbumID ?? raw.album_id ?? raw.albumid ?? raw.albumId) ||
        undefined,
      hashStandard: hashes.standard,
      hashExhigh: hashes.exhigh,
      hashLossless: hashes.lossless,
    },
  };
}

function playbackURL(json: Json): string {
  const file =
    json?.data && typeof json.data === "object" && !Array.isArray(json.data)
      ? json.data
      : json;
  for (const key of [
    "play_url",
    "url",
    "src",
    "play_backup_url",
    "backup_url",
  ]) {
    const values = Array.isArray(file?.[key]) ? file[key] : [file?.[key]];
    for (const value of values) {
      const text = str(value);
      if (/^https?:\/\/[^/]+/i.test(text)) return text;
    }
  }
  return "";
}

function refusalMessage(json: Json, signedIn: boolean): string {
  const data = json?.data && typeof json.data === "object" ? json.data : json;
  const code = num(json?.error_code ?? json?.errcode ?? data?.error_code);
  if (code === 20018)
    return signedIn ? "酷狗登录已失效，请重新登录" : "需要登录酷狗会员账号";
  if (code === 20028)
    return signedIn
      ? "账号触发了酷狗安全验证，请稍后再试"
      : "酷狗要求登录后播放，请先扫码登录";
  const gates = (
    (data?.fail_process ?? json?.fail_process ?? []) as unknown[]
  ).map((g) => String(g).toLowerCase());
  if (gates.some((g) => g.includes("vip") || g.includes("pkg")))
    return signedIn
      ? "当前账号没有播放权限，需要酷狗会员"
      : "需要登录酷狗会员账号";
  if (gates.some((g) => g.includes("buy"))) return "需要购买单曲或专辑";
  const status = num(json?.status ?? data?.status);
  if (status === 2)
    return signedIn
      ? "当前账号没有播放权限，需要酷狗会员"
      : "需要登录酷狗会员账号";
  if (status === 3) return "暂无版权";
  return code ? `播放请求被拒绝（${code}）` : "没有返回播放地址";
}

export class KugouProvider implements MusicProvider {
  readonly id = "kugou" as const;
  readonly cookieLogin = false;
  readonly qrHint = "请使用酷狗音乐 App 扫码登录";
  private auth: Credentials;
  private qrKey = "";

  constructor(private readonly storage: ProviderStorage<Credentials>) {
    this.auth = storage.load() ?? {};
    const guid = storage.device("kugouGuid", () =>
      crypto.randomUUID().toUpperCase(),
    );
    this.auth.KUGOU_API_GUID ??= guid;
    this.auth.KUGOU_API_MID ??= kugouMid(guid);
  }

  private get userId(): string {
    return (this.auth.userid ?? "").replace(/\D/g, "");
  }

  private get token(): string {
    return this.auth.token ?? "";
  }

  private get loggedIn(): boolean {
    return !!this.userId && !!this.token;
  }

  private get mid(): string {
    return this.auth.KUGOU_API_MID;
  }

  private get dfid(): string {
    return this.auth.dfid || "-";
  }

  private get cookieHeader(): string {
    const items: [string, string][] = [
      ["userid", this.userId],
      ["token", this.token],
      ["KUGOU_API_MID", this.mid],
      ["dfid", this.dfid],
    ];
    const vip = num(this.auth.vipType);
    if (vip > 0) items.push(["vipType", String(vip)], ["viptype", String(vip)]);
    return items
      .filter(([, v]) => v)
      .map(([k, v]) => `${k}=${v}`)
      .join("; ");
  }

  status(): AccountStatus {
    return {
      loggedIn: this.loggedIn,
      nickname: this.loggedIn
        ? this.auth.nickname || `酷狗音乐用户 ${this.userId}`
        : "",
      avatar: this.auth.avatar?.replace(/^http:\/\//, "https://") || undefined,
    };
  }

  // MARK: transport

  private async send(
    base: string,
    path: string,
    method: string,
    params: Record<string, string>,
    body: string | undefined,
    headers: Record<string, string>,
  ): Promise<Json> {
    const response = await fetch(`${base}${path}?${encodeQuery(params)}`, {
      method,
      headers,
      body: method === "GET" ? undefined : body,
      signal: AbortSignal.timeout(18000),
    });
    if (!response.ok)
      throw new Error(`酷狗请求失败（HTTP ${response.status}）`);
    const text = (await response.text())
      .replace("<!--KG_TAG_RES_START-->", "")
      .replace("<!--KG_TAG_RES_END-->", "")
      .trim();
    try {
      return JSON.parse(text);
    } catch {
      return {};
    }
  }

  private baseParams(
    appid = APPID,
    clientver = CLIENTVER,
  ): Record<string, string> {
    const params: Record<string, string> = {
      dfid: this.dfid,
      mid: this.mid,
      uuid: "-",
      appid,
      clientver,
      clienttime: String(Math.floor(Date.now() / 1000)),
    };
    if (this.loggedIn) {
      params.token = this.token;
      params.userid = this.userId;
    }
    return params;
  }

  private headers(
    clienttime: string,
    extra: Record<string, string> = {},
  ): Record<string, string> {
    const headers: Record<string, string> = {
      "User-Agent": ANDROID_UA,
      ...KG_HEADERS,
      dfid: this.dfid,
      mid: this.mid,
      clienttime,
    };
    if (this.cookieHeader) headers.Cookie = this.cookieHeader;
    return { ...headers, ...extra };
  }

  /** The app's own 3116/11440 client profile (login, account playlists). */
  private gateway(
    path: string,
    opts: {
      base?: string;
      method?: string;
      web?: boolean;
      params?: Record<string, string>;
      data?: Json;
      headers?: Record<string, string>;
    },
  ): Promise<Json> {
    const params = { ...this.baseParams(), ...opts.params };
    const body =
      opts.data === undefined ? undefined : JSON.stringify(opts.data);
    params.signature = opts.web
      ? kugouSign.web(params)
      : kugouSign.android(params, body ?? "");
    const headers = this.headers(
      params.clienttime,
      body
        ? { "Content-Type": "application/json", ...opts.headers }
        : opts.headers,
    );
    return this.send(
      opts.base ?? GATEWAY,
      path,
      opts.method ?? "GET",
      params,
      body,
      headers,
    );
  }

  /** KuGouMusicApi's standard 1005/20489 profile (search, public lists). */
  private upstream(
    path: string,
    params: Record<string, string>,
    headers: Record<string, string> = {},
  ): Promise<Json> {
    const final = {
      ...this.baseParams(UPSTREAM_APPID, UPSTREAM_CLIENTVER),
      ...params,
    };
    final.signature = kugouSign.upstream(final);
    return this.send(
      GATEWAY,
      path,
      "GET",
      final,
      undefined,
      this.headers(final.clienttime, headers),
    );
  }

  // MARK: account

  async qrcode(): Promise<string> {
    const json = await this.gateway("/v2/qrcode", {
      base: LOGIN_BASE,
      web: true,
      params: {
        appid: "1001",
        type: "1",
        plat: "4",
        qrcode_txt: `https://h5.kugou.com/apps/loginQRCode/html/index.html?appid=${APPID}&`,
        srcappid: "2919",
      },
      headers: { "User-Agent": BROWSER_UA, "x-router": "login-user.kugou.com" },
    });
    this.qrKey = str(deepValue(json, ["qrcode", "key"]));
    if (!this.qrKey) throw new Error("酷狗二维码生成失败，请稍后重试");
    return qrDataURL(
      `https://h5.kugou.com/apps/loginQRCode/html/index.html?qrcode=${encodeURIComponent(this.qrKey)}`,
    );
  }

  async poll(): Promise<ScanState> {
    if (!this.qrKey) return { state: "expired" };
    const json = await this.gateway("/v2/get_userinfo_qrcode", {
      base: LOGIN_BASE,
      web: true,
      params: { plat: "4", appid: APPID, srcappid: "2919", qrcode: this.qrKey },
      headers: { "User-Agent": BROWSER_UA, "x-router": "login-user.kugou.com" },
    });
    const dataStatus = json?.data?.status;
    const status = num(dataStatus ?? deepValue(json, ["status"]));
    const token = str(deepValue(json, ["token", "user_token", "access_token"]));
    const userId = str(
      deepValue(json, ["userid", "user_id", "uid", "kugooid", "kugouid"]),
    ).replace(/\D/g, "");
    if (!token || !userId) {
      if (status === 2) return { state: "scanned" };
      // data.status: 0 expired, 1 waiting, 2 scanned, 4 confirmed.
      if (status === 3 || (dataStatus !== undefined && status === 0)) {
        this.qrKey = "";
        return { state: "expired" };
      }
      return { state: "waiting" };
    }
    this.qrKey = "";
    const nickname = str(
      deepValue(json, ["nickname", "nick", "username", "user_name", "uname"]),
    );
    this.auth = {
      ...this.auth,
      userid: userId,
      token,
      nickname: nickname
        ? decodeURIComponentSafe(nickname)
        : `酷狗音乐用户 ${userId}`,
      avatar: str(
        deepValue(json, [
          "pic",
          "avatar",
          "img",
          "headpic",
          "user_pic",
          "userpic",
        ]),
      ),
      vipType: String(
        num(
          deepValue(json, [
            "vip_type",
            "vipType",
            "viptype",
            "is_vip",
            "isvip",
          ]),
        ),
      ),
    };
    this.storage.save(this.auth);
    return { state: "success", nickname: this.status().nickname };
  }

  async importCookie(): Promise<AccountStatus> {
    throw new Error("酷狗音乐仅支持扫码登录");
  }

  logout(): void {
    const { KUGOU_API_GUID, KUGOU_API_MID } = this.auth;
    this.auth = { KUGOU_API_GUID, KUGOU_API_MID };
    this.qrKey = "";
    this.storage.save(undefined);
  }

  // MARK: catalog

  async search(keyword: string, page: number): Promise<Song[]> {
    const json = await this.upstream(
      "/v2/search/song",
      {
        privilegefilter: "0",
        area_code: "1",
        dopicfull: "1",
        iscorrection: "1",
        keyword,
        nocollect: "0",
        page: String(Math.max(page, 1)),
        pagesize: "30",
        platform: "AndroidFilter",
      },
      { "x-router": "complexsearch.kugou.com" },
    ).catch(() => null);
    let songs = deepArray(json, ["lists", "info", "songs", "song", "list"])
      .map(songFromKugou)
      .filter((s): s is Song => !!s);
    if (!songs.length) {
      const response = await fetch(
        `https://songsearch.kugou.com/song_search_v2?${encodeQuery({ keyword, page: String(Math.max(page, 1)), pagesize: "30" })}`,
        {
          headers: { "User-Agent": BROWSER_UA },
          signal: AbortSignal.timeout(15000),
        },
      );
      const legacy = await readJSON(response, "酷狗搜索");
      songs = deepArray(legacy, ["lists", "info", "songs", "song", "list"])
        .map(songFromKugou)
        .filter((s): s is Song => !!s);
    }
    const seen = new Set<string>();
    return songs.filter((s) => !seen.has(s.key) && seen.add(s.key));
  }

  private hashCandidates(song: Song, quality: AudioQuality): string[] {
    const e = song.extra ?? {};
    const order =
      quality === "lossless"
        ? [e.hashLossless, e.hashExhigh, e.hashStandard]
        : quality === "exhigh"
          ? [e.hashExhigh, e.hashStandard]
          : [e.hashStandard];
    return [
      ...new Set(
        [...order, song.id, e.hashStandard]
          .map((h) => str(h).toUpperCase())
          .filter(Boolean),
      ),
    ];
  }

  private v5Params(
    hash: string,
    song: Song,
    quality: AudioQuality,
    concept: boolean,
  ): Record<string, string> {
    const fileHash = hash.toLowerCase();
    const appid = concept ? "3116" : "1005";
    const keySalt = concept
      ? "185672dd44712f60bb1736df5a377e82"
      : "57ae12eb6890223e355ccfcb74edf70d";
    const params: Record<string, string> = {
      mid: this.mid,
      dfid: this.dfid,
      uuid: "-",
      clienttime: String(Math.floor(Date.now() / 1000)),
    };
    if (this.loggedIn) {
      params.userid = this.userId;
      params.token = this.token;
    }
    Object.assign(params, {
      appid,
      album_id: str(song.extra?.albumId) || "0",
      area_code: "1",
      hash: fileHash,
      ssa_flag: "is_fromtrack",
      version: "11430",
      quality:
        quality === "lossless" ? "flac" : quality === "exhigh" ? "320" : "128",
      IsFreePart: "0",
      behavior: "play",
      pid: concept ? "411" : "2",
      pidversion: "3001",
      cmd: "26",
      page_id: concept ? "967177915" : "151369488",
      ppage_id: concept
        ? "356753938,823673182,967485191"
        : "463467626,350369493,788954147",
      cdnBackup: "1",
      module: "",
      clientver: "11430",
      key: md5(`${fileHash}${keySalt}${appid}${this.mid}${this.userId || "0"}`),
      album_audio_id: /^\d+$/.test(str(song.extra?.albumAudioId))
        ? str(song.extra?.albumAudioId)
        : "0",
    });
    const salt = concept ? ANDROID_KEY : UPSTREAM_SALT;
    params.signature = md5(`${salt}${sortedPairs(params)}${salt}`);
    return params;
  }

  async playback(song: Song, quality: AudioQuality): Promise<PlaybackSource> {
    const hashes = this.hashCandidates(song, quality);
    if (!hashes.length) throw new Error("歌曲缺少文件标识，请重新搜索后播放");
    let refusal = "";
    for (const hash of hashes) {
      for (const concept of this.loggedIn ? [true, false] : [false]) {
        const params = this.v5Params(hash, song, quality, concept);
        const json = await this.send(
          GATEWAY,
          "/v5/url",
          "GET",
          params,
          undefined,
          {
            "x-router": "trackercdn.kugou.com",
            "User-Agent": ANDROID_UA,
            mid: params.mid,
            dfid: params.dfid,
            clienttime: params.clienttime,
            "kg-rc": "1",
            "kg-thash": "5d816a0",
          },
        ).catch(() => null);
        const url = json ? playbackURL(json) : "";
        if (url) return { url };
        if (json && !refusal) refusal = refusalMessage(json, this.loggedIn);
      }
      // Legacy tracker profile; still serves some recordings the v5 gateway refuses.
      const userid = this.userId || "0";
      const legacy = await this.send(
        "https://trackercdn.kugou.com",
        "/i/v2/",
        "GET",
        {
          cmd: "26",
          hash,
          behavior: "play",
          appid: APPID,
          pid: "2",
          mid: this.mid,
          userid,
          version: CLIENTVER,
          vipType: String(num(this.auth.vipType)),
          token: this.token || "0",
          key: md5(`${hash}${PLAY_SALT}${APPID}${this.mid}${userid}`),
          ...(song.extra?.albumAudioId
            ? { album_audio_id: str(song.extra.albumAudioId) }
            : {}),
          ...(song.extra?.albumId ? { album_id: str(song.extra.albumId) } : {}),
        },
        undefined,
        { "User-Agent": ANDROID_UA, Cookie: this.cookieHeader },
      ).catch(() => null);
      const legacyURL = legacy ? playbackURL(legacy) : "";
      if (legacyURL) return { url: legacyURL };
      // Web player channel: some sessions get an authorized address here when the mobile tracker refuses.
      const web = await this.send(
        "https://wwwapi.kugou.com",
        "/yy/index.php",
        "GET",
        {
          r: "play/getdata",
          hash,
          appid: "1014",
          platid: "4",
          mid: this.mid,
          dfid: this.dfid,
          userid,
          token: this.token,
          ...(song.extra?.albumId ? { album_id: str(song.extra.albumId) } : {}),
          ...(song.extra?.albumAudioId
            ? { album_audio_id: str(song.extra.albumAudioId) }
            : {}),
        },
        undefined,
        {
          "User-Agent": BROWSER_UA,
          Referer: "https://www.kugou.com/",
          Cookie: this.cookieHeader,
        },
      ).catch(() => null);
      const webURL = web ? playbackURL(web) : "";
      if (webURL) return { url: webURL };
    }
    throw new Error(refusal || "没有返回播放地址");
  }

  async lyric(song: Song): Promise<LyricResult> {
    const hashes = this.hashCandidates(song, "standard");
    const attempts = [
      ...hashes.map((hash) => ({ hash, keyword: "" })),
      { hash: "", keyword: `${song.title} ${song.artist}` },
    ];
    for (const { hash, keyword } of attempts) {
      for (const path of ["/v1/search", "/search"]) {
        const query = encodeQuery({
          ver: "1",
          man: "no",
          client: "android",
          appid: UPSTREAM_APPID,
          clientver: UPSTREAM_CLIENTVER,
          hash,
          album_audio_id: str(song.extra?.albumAudioId) || "0",
          keyword,
          duration: String(Math.round(song.duration * 1000)),
          lrctxt: "1",
        });
        const search = await fetch(`https://lyrics.kugou.com${path}?${query}`, {
          headers: { "User-Agent": ANDROID_UA },
          signal: AbortSignal.timeout(12000),
        })
          .then((r) => readJSON(r, "酷狗歌词"))
          .catch(() => null);
        const candidates: Json[] =
          search?.candidates ?? search?.data?.candidates ?? [];
        for (const candidate of candidates.slice(0, 5)) {
          if (candidate?.id === undefined || candidate?.accesskey === undefined)
            continue;
          const download = await fetch(
            `https://lyrics.kugou.com/download?${encodeQuery({
              ver: "1",
              client: "android",
              id: str(candidate.id),
              accesskey: str(candidate.accesskey),
              fmt: "lrc",
              charset: "utf8",
            })}`,
            {
              headers: { "User-Agent": ANDROID_UA },
              signal: AbortSignal.timeout(12000),
            },
          )
            .then((r) => readJSON(r, "酷狗歌词"))
            .catch(() => null);
          const text = download?.content
            ? Buffer.from(str(download.content), "base64")
                .toString("utf8")
                .replace(/^\uFEFF/, "")
            : "";
          if (text.trim()) return { lyric: text };
        }
      }
    }
    return {};
  }

  // MARK: library

  async playlists(): Promise<Playlist[]> {
    if (!this.loggedIn) return [];
    const json = await this.gateway("/v7/get_all_list", {
      method: "POST",
      params: {
        total_ver: "979",
        type: "2",
        page: "1",
        pagesize: "200",
        userid: this.userId,
        token: this.token,
      },
      data: {
        total_ver: 979,
        type: 2,
        page: 1,
        pagesize: 200,
        userid: Number(this.userId),
        token: this.token,
      },
      headers: { "x-router": "cloudlist.service.kugou.com" },
    });
    const code = num(deepValue(json, ["error_code", "errcode", "code"]));
    if ((code !== 0 && code !== 200) || num(json?.status) === 0) {
      throw new Error("酷狗歌单读取失败，请重新登录后重试");
    }
    const seen = new Set<string>();
    const result: Playlist[] = [];
    for (const raw of deepArray(json, [
      "info",
      "lists",
      "list",
      "listinfo",
      "collection_list",
      "playlist",
    ])) {
      const id = num(raw.listid ?? raw.id ?? raw.specialid);
      if (!id || seen.has(String(id))) continue;
      seen.add(String(id));
      const subscribed = num(raw.type) === 1;
      result.push({
        id: `kugou:${id}`,
        name: str(raw.name ?? raw.listname ?? raw.specialname) || "酷狗歌单",
        source: "kugou",
        cover:
          str(raw.pic ?? raw.img ?? raw.cover ?? raw.sizable_cover)
            .replace("{size}", "240")
            .replace(/^http:\/\//, "https://") || undefined,
        count: num(
          raw.count ??
            raw.song_count ??
            raw.total ??
            raw.file_count ??
            raw.songcount,
        ),
        owned: !subscribed,
        extra: {
          listId: id,
          createGid: str(raw.list_create_gid ?? raw.create_gid) || undefined,
        },
      });
    }
    return result;
  }

  async playlistSongs(playlist: Playlist): Promise<Song[]> {
    const gid = str(playlist.extra?.createGid);
    if (!playlist.owned && gid.startsWith("collection_"))
      return this.publicPlaylistSongs(gid);
    return this.cloudPlaylistSongs(
      num(playlist.extra?.listId) || num(playlist.id.replace(/^kugou:/, "")),
    );
  }

  private async publicPlaylistSongs(globalID: string): Promise<Song[]> {
    const rows: Json[] = [];
    while (rows.length < 10000) {
      const json = await this.upstream(
        "/pubsongs/v2/get_other_list_file_nofilt",
        {
          global_collection_id: globalID,
          begin_idx: String(rows.length),
          pagesize: "200",
          area_code: "1",
          plat: "1",
          type: "1",
          mode: "1",
          personal_switch: "1",
          extend_fields: "abtags,hot_cmt,popularization",
        },
      );
      const page: Json[] = json?.data?.songs ?? [];
      if (!page.length) break;
      rows.push(...page);
      const total = num(json?.data?.count);
      if (total > 0 ? rows.length >= total : page.length < 200) break;
    }
    return rows.map(songFromKugou).filter((s): s is Song => !!s);
  }

  private async cloudPlaylistSongs(listID: number): Promise<Song[]> {
    if (!this.loggedIn) return [];
    const rows: Json[] = [];
    for (let page = 1; page <= 50; page++) {
      const data = {
        listid: String(listID),
        page,
        pagesize: 200,
        area_code: 1,
        show_relate_goods: 0,
        allplatform: 1,
        show_cover: 1,
        type: 0,
        userid: Number(this.userId),
        token: this.token,
      };
      const json = await this.gateway("/v4/get_list_all_file", {
        method: "POST",
        params: { listid: String(listID), page: String(page), pagesize: "200" },
        data,
        headers: { "x-router": "cloudlist.service.kugou.com" },
      });
      const batch = deepArray(json, [
        "songs",
        "songlist",
        "list",
        "info",
        "files",
      ]);
      rows.push(...batch);
      if (batch.length < 200) break;
    }
    rows.sort(
      (a, b) =>
        num(a.fsort ?? a.sort ?? a.position) -
        num(b.fsort ?? b.sort ?? b.position),
    );
    return rows.map(songFromKugou).filter((s): s is Song => !!s);
  }
}

function decodeURIComponentSafe(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
