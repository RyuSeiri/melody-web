import crypto from "crypto";
import { serverKey } from "./store";

export const STREAM_PATH = "/api/stream";
const TTL_MS = 6 * 60 * 60 * 1000;

export interface StreamTarget {
  url: string;
  referer?: string;
}

function signature(payload: string): string {
  return crypto
    .createHmac("sha256", serverKey())
    .update(`stream:${payload}`)
    .digest("base64url");
}

/** Wraps an upstream media URL in a signed, expiring proxy URL so the proxy cannot be used for arbitrary hosts. */
export function signStreamURL(target: StreamTarget, now = Date.now()): string {
  const payload = Buffer.from(
    JSON.stringify({ u: target.url, r: target.referer, e: now + TTL_MS }),
  ).toString("base64url");
  return `${STREAM_PATH}?p=${payload}&s=${signature(payload)}`;
}

export function verifyStreamParams(
  payload: string | null,
  sig: string | null,
  now = Date.now(),
): StreamTarget | undefined {
  if (!payload || !sig) return undefined;
  const expected = Buffer.from(signature(payload));
  const actual = Buffer.from(sig);
  if (
    expected.length !== actual.length ||
    !crypto.timingSafeEqual(expected, actual)
  )
    return undefined;
  try {
    const { u, r, e } = JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8"),
    );
    if (typeof u !== "string" || typeof e !== "number" || e < now)
      return undefined;
    const url = new URL(u);
    if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
    return {
      url: url.toString(),
      referer: typeof r === "string" ? r : undefined,
    };
  } catch {
    return undefined;
  }
}
