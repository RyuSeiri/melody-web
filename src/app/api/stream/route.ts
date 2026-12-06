import type { NextRequest } from "next/server";
import { verifyStreamParams } from "@/server/stream";

const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36";
const PASSTHROUGH = [
  "content-type",
  "content-length",
  "content-range",
  "accept-ranges",
  "last-modified",
  "etag",
];

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const target = verifyStreamParams(params.get("p"), params.get("s"));
  if (!target)
    return new Response("Invalid or expired stream link", { status: 403 });

  const headers: Record<string, string> = { "User-Agent": USER_AGENT };
  if (target.referer) headers.Referer = target.referer;
  const range = request.headers.get("range");
  if (range) headers.Range = range;

  let upstream: Response;
  try {
    upstream = await fetch(target.url, {
      headers,
      redirect: "follow",
      signal: request.signal,
    });
  } catch {
    return new Response("Upstream unavailable", { status: 502 });
  }
  if (!upstream.ok && upstream.status !== 206)
    return new Response(`Upstream returned ${upstream.status}`, {
      status: 502,
    });

  const out = new Headers({ "Cache-Control": "private, max-age=3600" });
  for (const name of PASSTHROUGH) {
    const value = upstream.headers.get(name);
    if (value) out.set(name, value);
  }
  if (upstream.status === 206 && !out.has("accept-ranges"))
    out.set("accept-ranges", "bytes");
  return new Response(upstream.body, { status: upstream.status, headers: out });
}
