import type {
  AudioQuality,
  LyricResult,
  PlaybackSource,
  Playlist,
  Song,
} from "../../shared/types";
import type { QQAuth } from "./auth";
import {
  ANONYMOUS_COOKIE,
  Json,
  MUSICU,
  UA_FIREFOX,
  decodeHTMLEntities,
  getJSON,
  integer,
  musicu,
  text,
} from "./http";

export const LIKED_PLAYLIST_ID = "qq:liked";
const LIKED_COVER = "https://y.gtimg.cn/mediastyle/global/img/cover_like.png";

const CDN_FALLBACKS = [
  "https://isure.stream.qqmusic.qq.com/",
  "https://dl.stream.qqmusic.qq.com/",
  "https://ws.stream.qqmusic.qq.com/",
  "https://streamoc.music.tc.qq.com/",
];

export function albumCover(
  mid: string | undefined,
  size = "300x300",
): string | undefined {
  return mid
    ? `https://y.gtimg.cn/music/photo_new/T002R${size}M000${mid}.jpg`
    : undefined;
}

export function normalizeImageURL(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  let value = raw.trim().replace(/\\\//g, "/");
  if (!value || value.startsWith("data:image")) return undefined;
  if (value.startsWith("http://")) value = "https://" + value.slice(7);
  else if (value.startsWith("//")) value = "https:" + value;
  else if (value.startsWith("/")) value = "https://y.gtimg.cn" + value;
  else if (!value.startsWith("https://"))
    value = "https://y.gtimg.cn/" + value.replace(/^\/+|\/+$/g, "");
  return value;
}

/** Normalizes the song shapes returned by the various QQ endpoints. */
export function songFromQQ(raw: Json): Song | undefined {
  const item = unwrapSong(raw);
  const mid = text(item.songmid ?? item.mid);
  const id = integer(item.songid ?? item.id);
  if (!mid) return undefined;
  const singers: Json[] = Array.isArray(item.singer)
    ? item.singer
    : Array.isArray(item.songer)
      ? item.songer
      : [];
  const album = item.album && typeof item.album === "object" ? item.album : {};
  const albumMid = text(album.mid ?? item.albummid ?? item.albumMID);
  const file = item.file ?? {};
  const pay = item.pay ?? {};
  return {
    key: `qq:${mid}`,
    source: "qq",
    id: mid,
    title: text(item.songname ?? item.name ?? item.title),
    artist: singers
      .map((s) => text(s.name))
      .filter(Boolean)
      .join(" / "),
    album: text(album.name ?? item.albumname ?? item.albumName),
    duration: integer(item.interval),
    cover: albumCover(albumMid || undefined),
    vip: integer(item.fee ?? pay.pay_play ?? pay.payplay) === 1,
    extra: {
      songId: id || undefined,
      mediaMid:
        text(file.media_mid ?? item.strMediaMid ?? item.media_mid) || undefined,
    },
  };
}

function unwrapSong(item: Json): Json {
  if (!item || typeof item !== "object") return {};
  if (
    item.songmid !== undefined ||
    item.mid !== undefined ||
    item.songname !== undefined
  )
    return item;
  for (const key of [
    "songInfo",
    "songinfo",
    "track_info",
    "trackInfo",
    "data",
    "song",
  ]) {
    const nested = item[key];
    if (nested && typeof nested === "object") {
      const unwrapped = unwrapSong(nested);
      if (
        unwrapped.songmid !== undefined ||
        unwrapped.mid !== undefined ||
        unwrapped.songname !== undefined
      ) {
        return unwrapped;
      }
    }
  }
  return item;
}

/** Finds the first non-empty array under one of the given keys anywhere in `json`. */
function findArray(json: Json, keys: string[]): Json[] {
  let result: Json[] = [];
  const walk = (value: Json): void => {
    if (result.length) return;
    if (Array.isArray(value)) {
      value.forEach(walk);
    } else if (value && typeof value === "object") {
      for (const key of keys) {
        if (Array.isArray(value[key]) && value[key].length) {
          result = value[key];
          return;
        }
      }
      Object.values(value).forEach(walk);
    }
  };
  walk(json);
  return result;
}

function playlistFromQQ(item: Json): Playlist | undefined {
  const name = text(
    item.dirName ??
      item.diss_name ??
      item.dissname ??
      item.name ??
      item.title ??
      item.dissName,
  ).trim();
  const dirid = integer(item.dirid ?? item.dirId);
  const dissid = integer(item.dissid ?? item.diss_id ?? item.dissId);
  const tid = integer(item.tid);
  const count = integer(
    item.songNum ??
      item.song_cnt ??
      item.songnum ??
      item.total_song_num ??
      item.song_count,
  );
  if (
    dirid === 201 ||
    (dirid === 0 && ["我喜欢", "我的喜欢", "喜欢的音乐"].includes(name))
  ) {
    return {
      id: LIKED_PLAYLIST_ID,
      name: "我的喜欢",
      source: "qq",
      cover: LIKED_COVER,
      count,
      owned: true,
    };
  }
  if (dissid === 0 && tid === 0 && dirid > 0) return undefined;
  const id =
    dissid > 0 ? dissid : tid > 0 ? tid : dirid > 0 ? dirid : integer(item.id);
  if (id <= 0 || !name) return undefined;
  const cover = [
    "diss_cover",
    "dir_pic_url",
    "logo",
    "albumPicUrl",
    "bigpicUrl",
    "picUrl",
    "picurl",
    "pic_url",
    "cover",
    "cover_url",
    "headurl",
    "imgurl",
  ]
    .map((k) => normalizeImageURL(item[k]))
    .find(Boolean);
  return { id: `qq:${id}`, name, source: "qq", cover, count };
}

export function decodeQQLyric(value: unknown): string | undefined {
  if (typeof value !== "string" || !value) return undefined;
  let decoded = value;
  if (!/\[\d{1,3}:\d{2}/.test(decoded)) {
    try {
      const b64 = Buffer.from(value, "base64").toString("utf8");
      if (/\[\d{1,3}:\d{2}/.test(b64)) decoded = b64;
    } catch {
      // not base64
    }
  }
  decoded = decodeHTMLEntities(decoded);
  return /\[\d{1,3}:\d{2}/.test(decoded) ? decoded : undefined;
}

export function fallbackBRs(quality: AudioQuality): string[] {
  const preferred =
    quality === "standard" ? "M500" : quality === "lossless" ? "F000" : "M800";
  return [...new Set([preferred, "F000", "M800", "M500", "C400"])];
}

export function cdnBases(sips: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of [...sips, ...CDN_FALLBACKS]) {
    let base = raw.trim();
    if (!base) continue;
    if (!/^https?:\/\//.test(base)) base = "https://" + base;
    if (base.startsWith("http://")) {
      // Domain nodes use HTTPS; IP nodes have mismatched certificates and must stay HTTP.
      const host = new URL(base).hostname;
      if (!/^[\d.:]+$/.test(host)) base = "https://" + base.slice(7);
    }
    if (!base.endsWith("/")) base += "/";
    if (!seen.has(base.toLowerCase())) {
      seen.add(base.toLowerCase());
      result.push(base);
    }
  }
  return result;
}

type ProbeKind = "playable" | "forbidden" | "indeterminate";

async function probe(url: string, signal: AbortSignal): Promise<ProbeKind> {
  try {
    const response = await fetch(url, {
      headers: {
        Range: "bytes=0-2047",
        "User-Agent": UA_FIREFOX,
        Referer: "https://y.qq.com/",
        Origin: "https://y.qq.com",
      },
      signal: AbortSignal.any([signal, AbortSignal.timeout(6000)]),
    });
    void response.body?.cancel().catch(() => undefined);
    if ([403, 404, 410, 451].includes(response.status)) return "forbidden";
    if (response.status !== 200 && response.status !== 206)
      return "indeterminate";
    const type = (response.headers.get("content-type") ?? "").toLowerCase();
    if (type.includes("text/html") || type.includes("application/json"))
      return "forbidden";
    return "playable";
  } catch {
    return "indeterminate";
  }
}

/** Resolves with the first playable candidate; `undefined` when none confirmed. */
async function raceProbes(
  candidates: string[],
): Promise<{ winner?: string; forbidden: Set<string> }> {
  const controller = new AbortController();
  const forbidden = new Set<string>();
  return new Promise((resolve) => {
    let pending = candidates.length;
    if (!pending) resolve({ forbidden });
    for (const url of candidates) {
      void probe(url, controller.signal).then((kind) => {
        if (kind === "playable") {
          controller.abort();
          resolve({ winner: url, forbidden });
          return;
        }
        if (kind === "forbidden") forbidden.add(url);
        if (--pending === 0) resolve({ forbidden });
      });
    }
  });
}

export class QQMusicAPI {
  constructor(
    private readonly auth: QQAuth,
    private readonly deviceGuid: () => string,
  ) {}

  async searchSongs(keyword: string, page = 1, limit = 30): Promise<Song[]> {
    const url = new URL("https://c.y.qq.com/soso/fcgi-bin/search_for_qq_cp");
    url.search = new URLSearchParams({
      format: "json",
      w: keyword,
      n: String(limit),
      p: String(Math.max(page, 1)),
      t: "0",
    }).toString();
    const json = await getJSON(url.toString(), {
      referer: "https://y.qq.com/portal/player.html",
    });
    const list: Json[] = json?.data?.song?.list ?? [];
    return list.map(songFromQQ).filter((s): s is Song => !!s);
  }

  async lyric(song: Song): Promise<LyricResult> {
    const mid = song.id ?? "";
    const json = await getJSON(
      `https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?songmid=${encodeURIComponent(mid)}&format=json&nobase64=1&g_tk=5381`,
      { referer: "https://y.qq.com/portal/player.html" },
    );
    return {
      lyric: decodeQQLyric(json.lyric),
      translation: decodeQQLyric(json.trans),
    };
  }

  private async mediaMid(song: Song): Promise<string> {
    const provided = text(song.extra?.mediaMid);
    if (provided) return provided;
    const mid = song.id!;
    try {
      const json = await musicu(
        {
          comm: {
            ct: 24,
            cv: 0,
            uin: this.auth.isLoggedIn ? this.auth.uin : "0",
          },
          songinfo: {
            module: "music.pf_song_detail_svr",
            method: "get_song_detail_yqq",
            param: { song_mid: mid },
          },
        },
        { cookie: this.auth.isLoggedIn ? this.auth.cookieHeader : "" },
      );
      return text(json?.songinfo?.data?.track_info?.file?.media_mid) || mid;
    } catch {
      return mid;
    }
  }

  async playback(song: Song, quality: AudioQuality): Promise<PlaybackSource> {
    if (!song.id) throw new Error("缺少 QQ 音乐歌曲标识");
    const mediaMid = await this.mediaMid(song);
    let refusal = "";
    let failures = 0;
    for (const br of fallbackBRs(quality)) {
      try {
        const url = await this.vkey(song.id, mediaMid, br);
        if (url) return { url };
        refusal = "无可用播放地址";
      } catch (error) {
        refusal = (error as Error).message;
        if (++failures >= 2) break;
      }
    }
    if (!this.auth.isLoggedIn && song.vip)
      throw new Error("该歌曲需要登录 QQ 音乐会员后播放");
    throw new Error(
      this.auth.isLoggedIn
        ? `无法获取播放地址（${refusal}），可能需要会员或版权受限`
        : `无法获取播放地址（${refusal}），登录 QQ 音乐后再试`,
    );
  }

  private async vkey(
    songmid: string,
    mediaMid: string,
    br: string,
  ): Promise<string | undefined> {
    const ext =
      br.startsWith("F") || br === "RS01"
        ? "flac"
        : br.startsWith("C")
          ? "m4a"
          : "mp3";
    const filenames = [
      ...new Set([
        `${br}${songmid}${mediaMid}.${ext}`,
        `${br}${mediaMid}.${ext}`,
        `${br}${songmid}${songmid}.${ext}`,
        `${br}${songmid}.${ext}`,
      ]),
    ];
    const loggedIn = this.auth.isLoggedIn;
    const uin = loggedIn ? this.auth.uin : "0";
    const loginKey = loggedIn ? this.auth.loginKey : "";
    const guid = this.deviceGuid();
    const comm: Json = {
      uin: integer(uin),
      format: "json",
      ct: loginKey ? 19 : 24,
      cv: 0,
      g_tk: this.auth.gtk,
    };
    if (loginKey) comm.authst = loginKey;
    const payload = {
      comm,
      req: {
        module: "CDN.SrfCdnDispatchServer",
        method: "GetCdnDispatch",
        param: { guid, calltype: 0, userip: "" },
      },
      req_0: {
        module: "vkey.GetVkeyServer",
        method: "CgiGetVkey",
        param: {
          filename: filenames,
          guid,
          songmid: filenames.map(() => songmid),
          songtype: filenames.map(() => 0),
          uin,
          loginflag: loggedIn ? 1 : 0,
          platform: "20",
        },
      },
    };
    const url = `${MUSICU}?format=json&data=${encodeURIComponent(JSON.stringify(payload))}`;
    const json = await getJSON(url, {
      userAgent: UA_FIREFOX,
      cookie: loggedIn ? this.auth.cookieHeader : ANONYMOUS_COOKIE,
      headers: { Origin: "https://y.qq.com" },
      timeoutMs: 8000,
    });
    const req = json?.req_0;
    for (const code of [integer(json?.code), integer(req?.code)]) {
      if (code !== 0) throw new Error(`QQ 拒绝请求（${code}）`);
    }
    const infos: Json[] = req?.data?.midurlinfo ?? [];
    const purls = infos.map((i) => text(i.purl)).filter(Boolean);
    if (!purls.length) return undefined;
    const bases = cdnBases(Array.isArray(req.data.sip) ? req.data.sip : []);
    const candidates: string[] = [];
    for (const purl of purls) {
      if (purl.startsWith("http")) {
        candidates.push(purl);
        continue;
      }
      const suffix = purl.replace(/^\//, "");
      for (const base of bases) candidates.push(base + suffix);
    }
    const race = await raceProbes(candidates);
    if (race.winner) return race.winner;
    // No node confirmed (timeouts, Range unsupported): hand the first non-refused address to the player.
    return candidates.find((c) => !race.forbidden.has(c));
  }

  // MARK: playlists

  async userPlaylists(): Promise<Playlist[]> {
    const auth = this.auth;
    if (!auth.isLoggedIn) return [];
    const cookies = [
      ...new Set(
        [auth.playlistCookieHeader, auth.cookieHeader].filter(Boolean),
      ),
    ];
    const uins = auth.identityCandidates.filter((u) => u !== "0");
    const result: Playlist[] = [];
    const seen = new Set<string>();
    const append = (item: Json, owned: boolean): void => {
      const playlist = playlistFromQQ(item);
      if (!playlist || seen.has(playlist.id)) return;
      const label = playlist.name + " " + text(item.hostname);
      if (
        label.toLowerCase().includes("qzone") ||
        label.includes("空间") ||
        label.includes("背景音乐")
      )
        return;
      seen.add(playlist.id);
      playlist.owned = playlist.owned ?? owned;
      result.push(playlist);
    };

    let createdLoaded = false;
    for (const uin of uins) {
      const url = `https://c.y.qq.com/rsc/fcgi-bin/fcg_user_created_diss?hostUin=0&hostuin=${uin}&sin=0&size=200&g_tk=${auth.gtk}&loginUin=${uin}&format=json&inCharset=utf8&outCharset=utf-8&notice=0&platform=yqq.json&needNewCode=0`;
      for (const cookie of cookies) {
        const json = await getJSON(url, {
          referer: "https://y.qq.com/portal/profile.html",
          cookie,
        }).catch(() => null);
        const list: Json[] = json?.data?.disslist ?? json?.disslist ?? [];
        if (list.length) {
          list.forEach((i) => append(i, true));
          createdLoaded = true;
          break;
        }
      }
      if (createdLoaded) break;
    }

    let collectedLoaded = false;
    for (const uin of uins) {
      const url = `https://c.y.qq.com/fav/fcgi-bin/fcg_get_profile_order_asset.fcg?ct=20&cid=205360956&userid=${uin}&reqtype=3&sin=0&ein=80&g_tk=${auth.gtk}`;
      for (const cookie of cookies) {
        const json = await getJSON(url, {
          referer: "https://y.qq.com/portal/profile.html",
          cookie,
        }).catch(() => null);
        const list: Json[] = json?.data?.cdlist ?? json?.cdlist ?? [];
        if (list.length) {
          list.forEach((i) => append(i, false));
          collectedLoaded = true;
          break;
        }
      }
      if (collectedLoaded) break;
    }

    // Official GetUserPlaylist (order 1=created, 2=collected) for accounts the legacy endpoints miss.
    for (const [order, loaded] of [
      [1, createdLoaded],
      [2, collectedLoaded],
    ] as const) {
      if (loaded) continue;
      for (const uin of [...auth.identityCandidates, "0"]) {
        const n = integer(uin);
        const payload = {
          comm: { ct: 24, cv: 0, uin: n, g_tk: auth.gtk, platform: "yqq" },
          req_1: {
            module: "music.musichallSong.PlayListDataServer",
            method: "GetUserPlaylist",
            param: { uin: n, sin: 0, size: 200, order },
          },
        };
        let found = false;
        for (const cookie of cookies) {
          const json = await musicu(payload, {
            cookie,
            timeoutMs: 15000,
          }).catch(() => null);
          const list = json
            ? findArray(json, [
                "playlist",
                "v_playlist",
                "disslist",
                "list",
                "cdlist",
              ])
            : [];
          if (list.length) {
            list.forEach((i) => append(i, order === 1));
            found = true;
            break;
          }
        }
        if (found) break;
      }
    }

    if (!seen.has(LIKED_PLAYLIST_ID)) {
      result.unshift({
        id: LIKED_PLAYLIST_ID,
        name: "我的喜欢",
        source: "qq",
        cover: LIKED_COVER,
        owned: true,
      });
    }
    const liked = (p: Playlist) => p.id === LIKED_PLAYLIST_ID;
    return result.sort((a, b) => Number(liked(b)) - Number(liked(a)));
  }

  async playlistSongs({ id }: Playlist): Promise<Song[]> {
    if (id === LIKED_PLAYLIST_ID) return this.favoriteSongs();
    const listID = integer(id.replace(/^qq:/, ""));
    if (listID <= 0) return [];
    const cookie = this.auth.isLoggedIn ? this.auth.playlistCookieHeader : "";
    const uins = this.auth.isLoggedIn ? this.auth.identityCandidates : ["0"];
    return this.dissSongs(listID, cookie, uins);
  }

  /** fcg_ucc_getcdinfo_byids_cp with paging (QQ returns at most ~300 songs per request). */
  private async dissSongs(
    listID: number,
    cookie: string,
    uins: string[],
  ): Promise<Song[]> {
    const pageSize = 300;
    for (const uin of uins) {
      const songs: Song[] = [];
      const seen = new Set<string>();
      let begin = 0;
      for (let page = 0; page < 50; page++) {
        const url = `https://c.y.qq.com/qzone/fcg-bin/fcg_ucc_getcdinfo_byids_cp.fcg?type=1&json=1&utf8=1&onlysong=0&new_format=1&disstid=${listID}&loginUin=${uin}&hostUin=0&song_begin=${begin}&song_num=${pageSize}&format=json&inCharset=utf8&outCharset=utf-8&notice=0&platform=yqq.json&needNewCode=0`;
        const json = await getJSON(url, {
          referer: "https://y.qq.com/n/yqq/playlist",
          cookie: cookie || ANONYMOUS_COOKIE,
        }).catch(() => null);
        const list: Json[] = json?.cdlist?.[0]?.songlist ?? [];
        const fresh = list
          .map(songFromQQ)
          .filter((s): s is Song => !!s && !seen.has(s.key));
        fresh.forEach((s) => seen.add(s.key));
        songs.push(...fresh);
        if (list.length < pageSize || !fresh.length) break;
        begin += list.length;
      }
      if (songs.length) return songs;
    }
    // Fallback: musicu GetPlaylistDetail.
    for (const uin of uins) {
      const payload = {
        comm: {
          ct: 24,
          cv: 0,
          uin: integer(uin),
          g_tk: this.auth.gtk,
          platform: "yqq",
        },
        req_1: {
          module: "music.playlist.PlayListDataServer",
          method: "GetPlaylistDetail",
          param: {
            id: listID,
            uin: integer(uin),
            song_begin: 0,
            song_num: 1000,
          },
        },
      };
      const json = await musicu(payload, { cookie, timeoutMs: 15000 }).catch(
        () => null,
      );
      const songs = (json?.req_1?.data?.songlist ?? [])
        .map(songFromQQ)
        .filter((s: Song | undefined): s is Song => !!s);
      if (songs.length) return songs;
    }
    return [];
  }

  async favoriteSongs(): Promise<Song[]> {
    const auth = this.auth;
    if (!auth.isLoggedIn) return [];
    const cookies = [
      ...new Set(
        [auth.playlistCookieHeader, auth.cookieHeader].filter(Boolean),
      ),
    ];

    // Primary path: 201 favorites map → real dissid, then detail with loginUin=0 + full cookie.
    const favURL = `https://c.y.qq.com/splcloud/fcgi-bin/fcg_musiclist_getmyfav.fcg?dirid=201&dirinfo=1&g_tk=${auth.gtk}&format=json&utf8=1`;
    const fav = await getJSON(favURL, {
      referer: "https://y.qq.com/n/yqq/playlist",
      cookie: auth.cookieHeader,
    }).catch(() => null);
    const mapID = fav ? likedMapID(fav) : undefined;
    if (mapID) {
      const songs = await this.dissSongs(mapID, auth.cookieHeader, ["0"]);
      if (songs.length) return songs;
    }

    // Official CgiGetDiss dirid=201.
    const pageSize = 300;
    for (const cookie of cookies) {
      const songs: Song[] = [];
      const seen = new Set<string>();
      let begin = 0;
      for (let page = 0; page < 50; page++) {
        const payload = {
          comm: {
            ct: 24,
            cv: 0,
            uin: auth.playlistUin,
            g_tk: auth.gtk,
            platform: "yqq",
          },
          req_1: {
            module: "music.srfDissInfo.DissInfo",
            method: "CgiGetDiss",
            param: {
              new_format: 1,
              disstid: 201,
              dirid: 201,
              song_begin: begin,
              song_num: pageSize,
              enc_host_uin: auth.playlistUin,
              onlysonglist: 0,
              userinfo: 1,
            },
          },
        };
        const json = await musicu(payload, { cookie, timeoutMs: 20000 }).catch(
          () => null,
        );
        if (!json) break;
        const raw = findArray(json, [
          "songlist",
          "songList",
          "song_list",
          "tracks",
          "tracklist",
        ]);
        const fresh = raw
          .map(songFromQQ)
          .filter((s): s is Song => !!s && !seen.has(s.key));
        fresh.forEach((s) => seen.add(s.key));
        songs.push(...fresh);
        if (raw.length < pageSize || !fresh.length) break;
        begin += raw.length;
      }
      if (songs.length) return songs;
    }

    // Some sessions return the song list directly from getmyfav.
    for (const uin of auth.identityCandidates) {
      const url = `https://c.y.qq.com/splcloud/fcgi-bin/fcg_musiclist_getmyfav.fcg?dirid=201&dirinfo=1&uin=${uin}&loginUin=${uin}&hostUin=0&g_tk=${auth.gtk}&format=json&utf8=1`;
      for (const cookie of cookies) {
        const json = await getJSON(url, {
          referer: "https://y.qq.com/n/ryqq_v2/profile/create",
          cookie,
        }).catch(() => null);
        const songs = json
          ? findArray(json, [
              "songlist",
              "songList",
              "song_list",
              "tracks",
              "tracklist",
            ])
              .map(songFromQQ)
              .filter((s): s is Song => !!s)
          : [];
        if (songs.length) return songs;
      }
    }
    return [];
  }
}

function likedMapID(json: Json): number | undefined {
  const data = json?.data ?? {};
  for (const value of [
    json.map,
    json.mapid,
    json.id,
    data.map,
    data.mapid,
    data.id,
  ]) {
    if (value && typeof value === "object") {
      const preferred = integer(value["201"]);
      if (preferred > 0) return preferred;
      const any = Object.values(value)
        .map(integer)
        .find((n) => n > 0);
      if (any) return any;
    } else {
      const n = integer(value);
      if (n > 0) return n;
    }
  }
  return undefined;
}
