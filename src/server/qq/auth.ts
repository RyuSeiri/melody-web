import crypto from "crypto";

// Flow: ptqrshow → ptqrlogin polling → check_sig redirects → graph.qq.com OAuth code
//       → musicu QQConnectLogin.LoginServer.QQLogin → musickey.
import type { AccountStatus, ScanState } from "../../shared/types";
import {
  CookieJar,
  Json,
  MUSICU,
  UA_CHROME,
  getJSON,
  integer,
  musicu,
  qqHash,
  text,
} from "./http";

export interface PersistedAccount {
  cookies: Record<string, string>;
  nickname: string;
}

export function parseWeChatQRResponse(body: string): {
  code?: string;
  loginCode?: string;
} {
  return {
    code: /window\.wx_errcode\s*=\s*(\d+)/.exec(body)?.[1],
    loginCode: /window\.wx_code\s*=\s*['"]([^'"]*)['"]/.exec(body)?.[1],
  };
}

const MUSIC_KEY_NAMES = ["musickey", "qqmusic_key", "qm_keyst", "music_key"];

export class QQAuth {
  private cookies: Record<string, string> = {};
  private nickname = "";
  private qrsig = "";
  private wechatUUID = "";
  private wechatLast = "";
  private loginMethod: "qq" | "wechat" = "qq";
  private generation = 0;
  private jar = new CookieJar();

  constructor(
    initial: PersistedAccount | undefined,
    private readonly persist: (account: PersistedAccount | undefined) => void,
  ) {
    if (initial && Object.keys(initial.cookies).length > 0) {
      this.cookies = { ...initial.cookies };
      this.nickname = initial.nickname;
    }
  }

  get isLoggedIn(): boolean {
    return (
      Object.keys(this.cookies).length > 0 &&
      QQAuth.hasUsableID(QQAuth.accountID(this.cookies))
    );
  }

  status(): AccountStatus {
    return {
      loggedIn: this.isLoggedIn,
      nickname: this.isLoggedIn
        ? this.nickname || QQAuth.fallbackNickname(this.cookies)
        : "",
      avatar: this.cookies.logo,
    };
  }

  get uin(): string {
    return QQAuth.normalizeUIN(QQAuth.accountID(this.cookies));
  }

  get isWeChatLogin(): boolean {
    return QQAuth.hasUsableID(this.cookies.wxuin) || !!this.cookies.wxopenid;
  }

  get playlistUin(): string {
    const c = this.cookies;
    if (
      this.isWeChatLogin &&
      !QQAuth.hasUsableID(c.p_uin) &&
      !QQAuth.hasUsableID(c.pt2gguin)
    ) {
      return QQAuth.normalizeUIN(c.wxuin ?? "0");
    }
    for (const key of ["uin", "p_uin", "pt2gguin"]) {
      if (QQAuth.hasUsableID(c[key])) return QQAuth.normalizeUIN(c[key]);
    }
    return "0";
  }

  get identityCandidates(): string[] {
    const c = this.cookies;
    const values = [c.p_uin, c.pt2gguin, c.uin, c.wxuin, this.playlistUin, "0"];
    const result: string[] = [];
    for (const v of values) {
      if (!v || !(QQAuth.hasUsableID(v) || v === "0")) continue;
      const n = QQAuth.normalizeUIN(v);
      if (!result.includes(n)) result.push(n);
    }
    return result;
  }

  get gtk(): number {
    const c = this.cookies;
    const key =
      c.qqmusic_key ?? c.qm_keyst ?? c.wxskey ?? c.p_skey ?? c.skey ?? "";
    return key ? qqHash(key, 5381) : 5381;
  }

  /** `authst` for vkey requests. */
  get loginKey(): string {
    const c = this.cookies;
    return (
      c.qm_keyst ??
      c.qqmusic_key ??
      c.music_key ??
      c.wxskey ??
      c.musickey ??
      c.p_skey ??
      ""
    );
  }

  get cookieHeader(): string {
    return this.makeCookieHeader(true);
  }

  /** Without the `uin=wxuin` compatibility pair, for WeChat-login playlist APIs. */
  get playlistCookieHeader(): string {
    return this.makeCookieHeader(false);
  }

  private makeCookieHeader(compatibilityUIN: boolean): string {
    const order = [
      "uin",
      "wxuin",
      "p_uin",
      "wxopenid",
      "qm_keyst",
      "qqmusic_key",
      "music_key",
      "wxskey",
      "wx_skey",
      "musickey",
      "p_skey",
      "skey",
      "pt4_token",
    ];
    const pairs = order
      .filter((k) => this.cookies[k])
      .map((k) => `${k}=${this.cookies[k]}`);
    if (
      compatibilityUIN &&
      !QQAuth.hasUsableID(this.cookies.uin) &&
      this.cookies.wxuin
    ) {
      pairs.unshift(`uin=${this.cookies.wxuin}`);
    }
    return pairs.join("; ");
  }

  logout(): void {
    this.generation++;
    this.cookies = {};
    this.nickname = "";
    this.qrsig = "";
    this.jar = new CookieJar();
    this.persist(undefined);
  }

  /** Import a cookie string copied from a logged-in y.qq.com browser session. */
  importCookieHeader(header: string): AccountStatus {
    const dict: Record<string, string> = {};
    for (const part of header.split(";")) {
      const eq = part.indexOf("=");
      if (eq <= 0) continue;
      const key = part.slice(0, eq).trim();
      const value = part.slice(eq + 1).trim();
      if (key && value) dict[key] = value;
    }
    if (!QQAuth.hasUsableID(QQAuth.accountID(dict))) {
      throw new Error(
        "未读取到 QQ/微信账号标识，请确认 Cookie 来自已登录的 y.qq.com",
      );
    }
    const credentialKeys = [
      "p_skey",
      "skey",
      "qqmusic_key",
      "qm_keyst",
      "music_key",
      "wxskey",
      "wx_skey",
      "musickey",
    ];
    if (!credentialKeys.some((k) => dict[k])) {
      throw new Error(
        "已读取到账号，但缺少 QQ 音乐登录凭证（如 qqmusic_key），请重新登录网页后复制",
      );
    }
    this.cookies = dict;
    this.nickname = QQAuth.fallbackNickname(dict);
    this.save();
    return this.status();
  }

  // MARK: QR login

  async fetchQRCode(): Promise<Buffer> {
    this.loginMethod = "qq";
    this.wechatUUID = "";
    this.wechatLast = "";
    this.generation++;
    this.qrsig = "";
    this.jar = new CookieJar();
    const url = new URL("https://ssl.ptlogin2.qq.com/ptqrshow");
    url.search = new URLSearchParams({
      appid: "716027609",
      e: "2",
      l: "M",
      s: "3",
      d: "72",
      v: "4",
      t: Math.random().toFixed(6),
      daid: "383",
      pt_3rd_aid: "100497308",
    }).toString();
    const response = await fetch(url, {
      headers: {
        "User-Agent": UA_CHROME,
        Referer: "https://xui.ptlogin2.qq.com/",
      },
      signal: AbortSignal.timeout(15000),
    });
    this.jar.collect(response, url);
    const qrsig = this.jar.cookies.find((c) => c.name === "qrsig")?.value;
    if (!qrsig) throw new Error("获取 QQ 二维码失败，请检查网络后重试");
    this.qrsig = qrsig;
    return Buffer.from(await response.arrayBuffer());
  }

  async fetchWeChatQRCode(): Promise<string> {
    this.generation++;
    this.loginMethod = "wechat";
    this.qrsig = "";
    this.wechatUUID = "";
    this.wechatLast = "";
    this.jar = new CookieJar();
    const redirectUri =
      "https://y.qq.com/portal/wx_redirect.html?login_type=2&surl=https%3A%2F%2Fy.qq.com%2F";
    const url = new URL("https://open.weixin.qq.com/connect/qrconnect");
    url.search = new URLSearchParams({
      appid: "wx48db31d50e334801",
      redirect_uri: redirectUri,
      response_type: "code",
      scope: "snsapi_login",
      state: `melody-${crypto.randomUUID()}`,
      href: "https://y.qq.com/mediastyle/music_v17/src/css/popup_wechat.css#wechat_redirect",
    }).toString();
    const response = await fetch(url, {
      headers: {
        "User-Agent": UA_CHROME,
        Referer: "https://y.qq.com/",
      },
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok)
      throw new Error(`获取微信二维码失败（HTTP ${response.status}）`);
    const html = await response.text();
    const uuid = /\/connect\/qrcode\/([A-Za-z0-9_-]+)/.exec(html)?.[1];
    if (!uuid) throw new Error("微信二维码解析失败，请刷新后重试");
    this.wechatUUID = uuid;
    return `https://open.weixin.qq.com/connect/qrcode/${uuid}`;
  }

  async poll(): Promise<ScanState> {
    if (this.loginMethod === "wechat") return this.pollWeChat();
    if (!this.qrsig) return { state: "expired" };
    const generation = this.generation;
    const url = new URL("https://ssl.ptlogin2.qq.com/ptqrlogin");
    url.search = new URLSearchParams({
      u1: "https://graph.qq.com/oauth2.0/login_jump",
      ptqrtoken: String(qqHash(this.qrsig, 0)),
      ptredirect: "0",
      h: "1",
      t: "1",
      g: "1",
      from_ui: "1",
      ptlang: "2052",
      action: `0-0-${Date.now()}`,
      js_ver: "22080914",
      js_type: "1",
      login_sig: "",
      pt_uistyle: "40",
      aid: "716027609",
      daid: "383",
      pt_3rd_aid: "100497308",
      o1vId: "49283d5cbb01a744d46314da4608d929",
    }).toString();
    const response = await fetch(url, {
      headers: {
        "User-Agent": UA_CHROME,
        Referer: "https://xui.ptlogin2.qq.com/",
        Cookie: `qrsig=${this.qrsig}`,
      },
      signal: AbortSignal.timeout(15000),
    });
    this.checkGeneration(generation);
    this.jar.collect(response, url);
    const parsed = parsePTUI(await response.text());
    if (!parsed) return { state: "error", message: "QQ 登录接口异常，请重试" };
    switch (parsed.code) {
      case "0": {
        if (!parsed.url)
          return { state: "error", message: "登录成功但凭证获取失败" };
        try {
          await this.completeOAuth(parsed.url, generation);
        } catch (error) {
          return { state: "error", message: (error as Error).message };
        }
        this.checkGeneration(generation);
        this.nickname =
          usableNickname(parsed.nickname) ??
          QQAuth.fallbackNickname(this.cookies);
        this.save();
        void this.fetchProfile();
        return { state: "success", nickname: this.nickname };
      }
      case "65":
      case "68":
        return { state: "expired" };
      case "67":
        return { state: "scanned" };
      default:
        return { state: "waiting" };
    }
  }

  private async pollWeChat(): Promise<ScanState> {
    if (!this.wechatUUID) return { state: "expired" };
    const generation = this.generation;
    const url = new URL("https://long.open.weixin.qq.com/connect/l/qrconnect");
    const params = new URLSearchParams({
      uuid: this.wechatUUID,
      _: String(Date.now()),
    });
    if (this.wechatLast) params.set("last", this.wechatLast);
    url.search = params.toString();
    const response = await fetch(url, {
      headers: {
        "User-Agent": UA_CHROME,
        Referer: "https://open.weixin.qq.com/",
      },
      signal: AbortSignal.timeout(12000),
    });
    this.checkGeneration(generation);
    const body = await response.text();
    const { code, loginCode } = parseWeChatQRResponse(body);
    switch (code) {
      case "404":
        this.wechatLast = "404";
        return { state: "scanned" };
      case "403":
        this.wechatLast = "403";
        return { state: "waiting" };
      case "408":
        this.wechatLast = "";
        return { state: "waiting" };
      case "402":
      case undefined:
        return { state: "expired" };
      case "500":
        return {
          state: "error",
          message: "微信登录服务暂时异常，请刷新二维码后重试",
        };
      case "405": {
        if (!loginCode)
          return { state: "error", message: "微信已确认，但未取得登录凭证" };
        try {
          await this.completeWeChatOAuth(loginCode, generation);
        } catch (error) {
          return { state: "error", message: (error as Error).message };
        }
        this.checkGeneration(generation);
        this.nickname = QQAuth.fallbackNickname(this.cookies);
        this.save();
        void this.fetchProfile();
        return { state: "success", nickname: this.nickname };
      }
      default:
        return { state: "waiting" };
    }
  }

  private async completeWeChatOAuth(
    code: string,
    generation: number,
  ): Promise<void> {
    const loginURL = new URL(MUSICU);
    const response = await fetch(loginURL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": UA_CHROME,
        Referer: "https://y.qq.com/portal/wx_redirect.html",
        Origin: "https://y.qq.com",
      },
      body: JSON.stringify({
        comm: {
          g_tk: 5381,
          platform: "yqq",
          ct: 24,
          cv: 0,
          tmeLoginType: "1",
          tmeAppID: "qqmusic",
        },
        req: {
          module: "music.login.LoginServer",
          method: "Login",
          param: {
            strAppid: "wx48db31d50e334801",
            code,
          },
        },
      }),
      signal: AbortSignal.timeout(15000),
    });
    this.checkGeneration(generation);
    if (!response.ok)
      throw new Error(
        `微信授权已完成，但 QQ 音乐登录失败（HTTP ${response.status}）`,
      );
    this.jar.collect(response, loginURL);
    this.absorbJar();
    const json: Json = await response.json().catch(() => null);
    const req = json?.req;
    if (integer(json?.code) !== 0 || integer(req?.code) !== 0)
      throw new Error("QQ 音乐未接受微信登录结果，请重新扫码");
    const data = req?.data ?? {};
    for (const key of [
      "str_musicid",
      "musicid",
      "wxopenid",
      "wxuin",
      "openid",
      "unionid",
      "wxskey",
      "qqmusic_key",
      "qm_keyst",
      "musickey",
      "refresh_token",
      "refresh_key",
      "encryptUin",
    ]) {
      const value = text(data[key]);
      if (value) this.cookies[key] = value;
    }
    if (integer(data.musicid) > 0 && !this.cookies.str_musicid)
      this.cookies.str_musicid = text(data.musicid);
    const musicKey =
      this.cookies.qm_keyst ??
      this.cookies.qqmusic_key ??
      this.cookies.musickey ??
      this.cookies.wxskey;
    if (musicKey) {
      this.cookies.qm_keyst = this.cookies.qm_keyst ?? musicKey;
      this.cookies.qqmusic_key = this.cookies.qqmusic_key ?? musicKey;
    }
    if (!this.isLoggedIn)
      throw new Error("微信已授权，但未取得 QQ 音乐登录凭证，请重新扫码");
  }

  private checkGeneration(generation: number): void {
    if (generation !== this.generation) throw new Error("登录已取消");
  }

  private absorbJar(): void {
    for (const c of this.jar.cookies) this.cookies[c.name] = c.value;
  }

  private async completeOAuth(
    redirectURL: string,
    generation: number,
  ): Promise<void> {
    let current = redirectURL;
    for (let i = 0; i < 6; i++) {
      this.checkGeneration(generation);
      const url = new URL(current);
      if (!isQQURL(url)) throw new Error("QQ 登录跳转地址无效，请重新扫码");
      const isCheckSig = url.pathname === "/check_sig";
      let cookie = this.jar.header(url, isCheckSig ? ["qrsig"] : []);
      if (isCheckSig)
        cookie = [cookie, `qrsig=${this.qrsig}`].filter(Boolean).join("; ");
      const response = await fetch(url, {
        redirect: "manual",
        headers: {
          "User-Agent": UA_CHROME,
          Referer: "https://xui.ptlogin2.qq.com/",
          Cookie: cookie,
        },
        signal: AbortSignal.timeout(15000),
      });
      this.jar.collect(response, url);
      if (response.status >= 400)
        throw new Error("QQ 扫码已确认，但登录会话建立失败，请重新扫码");
      const location = response.headers.get("location");
      if (response.status < 300 || response.status > 399 || !location) break;
      current = new URL(location, url).toString();
    }
    this.absorbJar();

    const authURL = new URL("https://graph.qq.com/oauth2.0/authorize");
    const graphCookies = this.jar.matching(authURL);
    const graphKey =
      graphCookies.find((c) => c.name === "p_skey")?.value ??
      graphCookies.find((c) => c.name === "skey")?.value ??
      "";
    if (!graphKey)
      throw new Error("QQ 扫码已确认，但未取得授权会话，请重新扫码");
    const form = new URLSearchParams({
      response_type: "code",
      client_id: "100497308",
      redirect_uri:
        "https://y.qq.com/portal/wx_redirect.html?login_type=1&surl=https://y.qq.com/",
      scope: "all",
      state: "state",
      switch: "",
      from_ptlogin: "1",
      src: "1",
      update_auth: "1",
      openapi: "80901010_1030",
      g_tk: String(qqHash(graphKey, 5381)),
      auth_time: String(Date.now()),
      ui: "DFEC5395-9E69-4D3E-96A6-300BB770874D",
    });
    const authResponse = await fetch(authURL, {
      method: "POST",
      redirect: "manual",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent": UA_CHROME,
        Referer: "https://graph.qq.com/",
        Cookie: this.jar.header(authURL),
      },
      body: form.toString(),
      signal: AbortSignal.timeout(15000),
    });
    this.checkGeneration(generation);
    this.jar.collect(authResponse, authURL);
    const location = authResponse.headers.get("location");
    const callback = location ? new URL(location, authURL) : undefined;
    const code =
      callback && isQQURL(callback) ? callback.searchParams.get("code") : null;
    if (!code)
      throw new Error(
        `QQ 授权未返回凭证（HTTP ${authResponse.status}），请重新扫码`,
      );

    const loginURL = new URL(MUSICU);
    const loginResponse = await fetch(loginURL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": UA_CHROME,
        Referer: "https://y.qq.com/",
        Cookie: this.jar.header(loginURL),
      },
      body: JSON.stringify({
        comm: { g_tk: 5381, platform: "yqq", ct: 24, cv: 0 },
        req: {
          module: "QQConnectLogin.LoginServer",
          method: "QQLogin",
          param: { code },
        },
      }),
      signal: AbortSignal.timeout(15000),
    });
    this.checkGeneration(generation);
    if (!loginResponse.ok)
      throw new Error("QQ 授权已完成，但 QQ 音乐登录失败，请重试");
    this.jar.collect(loginResponse, loginURL);
    this.absorbJar();
    const json: Json = await loginResponse.json().catch(() => null);
    if (json && integer(json.code) !== 0)
      throw new Error(`QQ 音乐拒绝登录（${json.code}），请重新扫码`);
    const req = json?.req;
    if (req && integer(req.code) !== 0)
      throw new Error(`QQ 音乐凭证换取失败（${req.code}），请重新扫码`);
    const data = req?.data ?? {};
    if (typeof data.musickey === "string" && data.musickey) {
      this.cookies.musickey = data.musickey;
      this.cookies.qm_keyst = data.musickey;
      this.cookies.qqmusic_key = data.musickey;
    }
    if (QQAuth.hasUsableID(text(data.str_musicid))) {
      this.cookies.str_musicid = data.str_musicid;
      this.cookies.uin = data.str_musicid;
    } else if (integer(data.musicid) > 0) {
      this.cookies.uin = text(data.musicid);
    }
    if (data.encryptUin) this.cookies.encryptUin = text(data.encryptUin);
    for (const key of [
      "openid",
      "unionid",
      "refresh_token",
      "refresh_key",
      "musickeyCreateTime",
      "keyExpiresIn",
    ]) {
      const value = text(data[key]);
      if (value) this.cookies[key] = value;
    }
    const hasMusicKey = MUSIC_KEY_NAMES.some((k) => this.cookies[k]);
    if (!QQAuth.hasUsableID(QQAuth.accountID(this.cookies)) || !hasMusicKey) {
      throw new Error("QQ 已授权，但未取得 QQ 音乐登录凭证，请重新扫码");
    }
  }

  /** Nickname + avatar; failures keep the existing profile. */
  async fetchProfile(): Promise<void> {
    if (!this.isLoggedIn) return;
    const uin = this.uin;
    let nick: string | undefined;
    let logo: string | undefined;
    try {
      const json = await musicu(
        {
          comm: { ct: 24, cv: 0, uin: integer(uin), format: "json" },
          req_0: {
            module: "music.UserInfo.userInfoServer",
            method: "GetLoginUserInfo",
            param: {},
          },
        },
        { cookie: this.cookieHeader, userAgent: UA_CHROME },
      );
      const info = json?.req_0?.code === 0 ? json.req_0.data?.info : undefined;
      if (info) {
        nick = usableNickname(info.nick) ?? usableNickname(info.nickname);
        logo = avatarURL(info);
      }
    } catch {
      // try next source
    }
    if (!nick || !logo) {
      try {
        const json = await getJSON(
          `https://c.y.qq.com/rsc/fcgi-bin/fcg_get_profile_homepage.fcg?cid=205360838&userid=${uin}&reqfrom=1&g_tk=${this.gtk}&loginUin=${uin}&hostUin=0&format=json&inCharset=utf8&outCharset=utf-8&notice=0&platform=yqq.json&needNewCode=0`,
          { cookie: this.cookieHeader, userAgent: UA_CHROME },
        );
        const creator = json?.data?.creator;
        if (creator) {
          nick =
            nick ??
            usableNickname(creator.nick) ??
            usableNickname(creator.nickname);
          logo = logo ?? avatarURL(creator);
        }
      } catch {
        // keep fallbacks
      }
    }
    if (!logo && !this.isWeChatLogin && /^\d+$/.test(uin)) {
      logo = `https://q.qlogo.cn/headimg_dl?dst_uin=${uin}&spec=640`;
    }
    if (!this.isLoggedIn || this.uin !== uin) return;
    if (logo) this.cookies.logo = logo;
    if (nick) this.nickname = nick;
    this.save();
  }

  private save(): void {
    this.persist({ cookies: this.cookies, nickname: this.nickname });
  }

  // MARK: helpers

  static accountID(cookies: Record<string, string>): string {
    for (const key of [
      "str_musicid",
      "qqmusic_uin",
      "uin",
      "wxuin",
      "pt2gguin",
    ]) {
      if (QQAuth.hasUsableID(cookies[key])) return cookies[key].trim();
    }
    return "0";
  }

  static hasUsableID(raw: string | undefined): boolean {
    const v = raw?.trim();
    return !!v && v !== "0" && v !== "o0";
  }

  static normalizeUIN(raw: string): string {
    const v = raw.trim();
    return v.startsWith("o") ? v.slice(1) : v;
  }

  static fallbackNickname(cookies: Record<string, string>): string {
    const ptKey = Object.keys(cookies)
      .sort()
      .find((k) => k.startsWith("ptnick"));
    if (ptKey) {
      const raw = cookies[ptKey];
      if (/^([0-9a-f]{2})+$/i.test(raw)) {
        const decoded = Buffer.from(raw, "hex").toString("utf8");
        const nick = usableNickname(decoded);
        if (nick) return nick;
      }
    }
    const nick = usableNickname(cookies.nick);
    if (nick) return nick;
    const id = QQAuth.normalizeUIN(QQAuth.accountID(cookies));
    return id && id !== "0" ? `QQ音乐用户 ${id}` : "QQ音乐用户";
  }
}

function isQQURL(url: URL): boolean {
  const host = url.hostname.toLowerCase();
  return (
    url.protocol === "https:" && (host === "qq.com" || host.endsWith(".qq.com"))
  );
}

function usableNickname(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const nick = value.trim();
  if (!nick || nick.replace(/ /g, "").startsWith("QQ音乐用户"))
    return undefined;
  return nick;
}

function avatarURL(info: Record<string, unknown>): string | undefined {
  for (const key of [
    "logo",
    "headpic",
    "headurl",
    "avatar",
    "avatarUrl",
    "avatarurl",
    "pic",
  ]) {
    let url = typeof info[key] === "string" ? (info[key] as string).trim() : "";
    if (!url) continue;
    if (url.startsWith("//")) url = "https:" + url;
    if (url.startsWith("http://")) url = "https://" + url.slice(7);
    if (url.startsWith("https://")) return url;
  }
  return undefined;
}

/** Parses `ptuiCB('0','0','url','0','msg', 'nick')` without splitting commas inside quoted values. */
export function parsePTUI(
  source: string,
): { code: string; url?: string; nickname: string } | null {
  const open = source.indexOf("(");
  const close = source.lastIndexOf(")");
  if (open < 0 || close <= open) return null;
  const inner = source.slice(open + 1, close);
  const parts: string[] = [];
  const pattern = /'((?:\\.|[^'\\])*)'|"((?:\\.|[^"\\])*)"/g;
  for (const match of inner.matchAll(pattern)) {
    const value = match[1] ?? match[2] ?? "";
    parts.push(value.replace(/\\(['"\\])/g, "$1"));
  }
  if (parts.length < 5) return null;
  const url = parts
    .slice(1)
    .find((p) => p.startsWith("https://") || p.startsWith("http://"));
  return { code: parts[0], url, nickname: parts[parts.length - 1] ?? "" };
}
