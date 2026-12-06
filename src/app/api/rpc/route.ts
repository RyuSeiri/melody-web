import crypto from "crypto";
import { NextResponse, type NextRequest } from "next/server";
import { runWithContext } from "@/server/context";
import { dispatch } from "@/server/rpc";
import { SESSION_COOKIE, getSession, isSessionId } from "@/server/session";

const MAX_BODY_BYTES = 5 * 1024 * 1024;

export async function POST(request: NextRequest) {
  // JSON content type forces a CORS preflight and the Origin check blocks cross-site form posts.
  const origin = request.headers.get("origin");
  if (
    origin &&
    origin !== request.nextUrl.origin &&
    origin !== process.env.MELODY_PUBLIC_URL?.replace(/\/+$/, "")
  )
    return NextResponse.json(
      { ok: false, error: "跨站请求被拒绝" },
      { status: 403 },
    );
  if (!request.headers.get("content-type")?.startsWith("application/json"))
    return NextResponse.json(
      { ok: false, error: "请求格式无效" },
      { status: 415 },
    );

  const text = await request.text();
  if (text.length > MAX_BODY_BYTES)
    return NextResponse.json({ ok: false, error: "请求过大" }, { status: 413 });
  let body: { channel?: unknown; args?: unknown };
  try {
    body = JSON.parse(text);
  } catch {
    return NextResponse.json(
      { ok: false, error: "请求格式无效" },
      { status: 400 },
    );
  }
  if (
    typeof body.channel !== "string" ||
    (body.args !== undefined && !Array.isArray(body.args))
  )
    return NextResponse.json(
      { ok: false, error: "请求格式无效" },
      { status: 400 },
    );

  const existing = request.cookies.get(SESSION_COOKIE)?.value;
  const sessionId = isSessionId(existing) ? existing : crypto.randomUUID();
  const channel = body.channel;
  const args = (body.args as unknown[] | undefined) ?? [];
  const result = await runWithContext({ origin: request.nextUrl.origin }, () =>
    dispatch(getSession(sessionId), channel, args),
  );

  const response = NextResponse.json(result, {
    headers: { "Cache-Control": "no-store" },
  });
  if (sessionId !== existing) {
    response.cookies.set(SESSION_COOKIE, sessionId, {
      httpOnly: true,
      sameSite: "lax",
      secure: request.nextUrl.protocol === "https:",
      path: "/",
      maxAge: 60 * 60 * 24 * 365,
    });
  }
  return response;
}
