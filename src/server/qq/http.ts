export const UA_MOBILE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 QQMusic/9.0.5";
export const UA_IE =
  "Mozilla/5.0 (compatible; MSIE 9.0; Windows NT 6.1; WOW64; Trident/5.0)";
export const UA_FIREFOX =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:80.0) Gecko/20100101 Firefox/80.0";
export const UA_CHROME =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

export const ANONYMOUS_COOKIE = "uin=0; qqmusic_fromtag=66";
export const MUSICU = "https://u.y.qq.com/cgi-bin/musicu.fcg";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Json = any;

/** Accepts plain JSON, JSONP (`callback({...})`) and the `while(1);` guard prefix. */
export function parseLooseJSON(text: string): Json | null {
  try {
    const value = JSON.parse(text);
    if (value && typeof value === "object") return value;
  } catch {
    // fall through to JSONP handling
  }
  let body = text.trim();
  if (body.startsWith("while(1);")) body = body.slice("while(1);".length);
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(body.slice(start, end + 1));
  } catch {
    return null;
  }
}

export interface RequestOptions {
  referer?: string;
  cookie?: string;
  userAgent?: string;
  timeoutMs?: number;
  headers?: Record<string, string>;
}

function headersFor(
  options: RequestOptions,
  fallbackUA: string,
): Record<string, string> {
  return {
    "User-Agent": options.userAgent ?? fallbackUA,
    Referer: options.referer ?? "https://y.qq.com/",
    ...(options.cookie ? { Cookie: options.cookie } : {}),
    ...options.headers,
  };
}

async function readJSON(response: Response): Promise<Json> {
  if (response.status !== 200)
    throw new Error(`网络请求失败（HTTP ${response.status}）`);
  const text = await response.text();
  const json = parseLooseJSON(text);
  if (!json) throw new Error(`响应解析失败：${text.slice(0, 120)}`);
  return json;
}

export async function getJSON(
  url: string,
  options: RequestOptions = {},
): Promise<Json> {
  const response = await fetch(url, {
    headers: headersFor({ cookie: ANONYMOUS_COOKIE, ...options }, UA_MOBILE),
    signal: AbortSignal.timeout(options.timeoutMs ?? 15000),
  });
  return readJSON(response);
}

/** musicu.fcg unified POST entry. */
export async function musicu(
  payload: Json,
  options: RequestOptions = {},
): Promise<Json> {
  const response = await fetch(MUSICU, {
    method: "POST",
    headers: {
      ...headersFor(options, UA_IE),
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(options.timeoutMs ?? 8000),
  });
  return readJSON(response);
}

export function integer(value: unknown): number {
  if (typeof value === "number")
    return Number.isFinite(value) ? Math.trunc(value) : 0;
  if (typeof value === "string") {
    const n = parseInt(value, 10);
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
}

export function text(value: unknown): string {
  return typeof value === "string" ? value : value == null ? "" : String(value);
}

/**
 * JS: e += (e << 5) + charCode, starting from `seed`; result & 0x7fffffff.
 * Used for ptqrtoken (seed 0) and g_tk (seed 5381).
 */
export function qqHash(input: string, seed: number): number {
  let e = seed;
  for (let i = 0; i < input.length; i++) {
    e += (e << 5) + input.charCodeAt(i);
  }
  return e & 0x7fffffff;
}

export interface StoredCookie {
  name: string;
  value: string;
  domain: string;
  hostOnly: boolean;
  path: string;
  secure: boolean;
  expires?: number;
}

/** Minimal domain/path-aware cookie jar for the ptlogin → OAuth handshake. */
export class CookieJar {
  cookies: StoredCookie[] = [];

  collect(response: Response, url: URL): StoredCookie[] {
    const added: StoredCookie[] = [];
    for (const raw of response.headers.getSetCookie()) {
      const cookie = CookieJar.parse(raw, url);
      if (!cookie) continue;
      this.cookies = this.cookies.filter(
        (c) =>
          !(
            c.name === cookie.name &&
            c.domain === cookie.domain &&
            c.path === cookie.path
          ),
      );
      if (cookie.expires !== undefined && cookie.expires <= Date.now())
        continue;
      this.cookies.push(cookie);
      added.push(cookie);
    }
    return added;
  }

  static parse(raw: string, url: URL): StoredCookie | null {
    const parts = raw.split(";");
    const first = parts.shift() ?? "";
    const eq = first.indexOf("=");
    if (eq <= 0) return null;
    const cookie: StoredCookie = {
      name: first.slice(0, eq).trim(),
      value: first.slice(eq + 1).trim(),
      domain: url.hostname.toLowerCase(),
      hostOnly: true,
      path: "/",
      secure: false,
    };
    let maxAge: number | undefined;
    for (const attr of parts) {
      const [k, ...rest] = attr.split("=");
      const key = k.trim().toLowerCase();
      const val = rest.join("=").trim();
      if (key === "domain" && val) {
        cookie.domain = val.replace(/^\./, "").toLowerCase();
        cookie.hostOnly = false;
      } else if (key === "path" && val.startsWith("/")) {
        cookie.path = val;
      } else if (key === "secure") {
        cookie.secure = true;
      } else if (key === "max-age") {
        maxAge = parseInt(val, 10);
      } else if (key === "expires") {
        const t = Date.parse(val);
        if (!Number.isNaN(t)) cookie.expires = t;
      }
    }
    if (maxAge !== undefined && Number.isFinite(maxAge))
      cookie.expires = Date.now() + maxAge * 1000;
    return cookie;
  }

  matching(url: URL): StoredCookie[] {
    const host = url.hostname.toLowerCase();
    const path = url.pathname || "/";
    return this.cookies
      .filter((c) => {
        const hostMatch = c.hostOnly
          ? host === c.domain
          : host === c.domain || host.endsWith("." + c.domain);
        const pathMatch =
          path === c.path ||
          (path.startsWith(c.path) &&
            (c.path.endsWith("/") || path.charAt(c.path.length) === "/"));
        const secureOK = !c.secure || url.protocol === "https:";
        const alive = c.expires === undefined || c.expires > Date.now();
        return hostMatch && pathMatch && secureOK && alive;
      })
      .sort((a, b) => b.path.length - a.path.length);
  }

  header(url: URL, exclude: string[] = []): string {
    return this.matching(url)
      .filter((c) => !exclude.includes(c.name))
      .map((c) => `${c.name}=${c.value}`)
      .join("; ");
  }
}

export function decodeHTMLEntities(source: string): string {
  const named: Record<string, string> = {
    quot: '"',
    apos: "'",
    lt: "<",
    gt: ">",
    amp: "&",
    nbsp: " ",
  };
  return source.replace(
    /&(#x[0-9a-f]+|#\d+|[a-z]+);/gi,
    (match, body: string) => {
      if (body[0] === "#") {
        const code =
          body[1] === "x" || body[1] === "X"
            ? parseInt(body.slice(2), 16)
            : parseInt(body.slice(1), 10);
        return Number.isFinite(code) ? String.fromCodePoint(code) : match;
      }
      return named[body.toLowerCase()] ?? match;
    },
  );
}
