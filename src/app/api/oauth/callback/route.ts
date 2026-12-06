import type { NextRequest } from "next/server";
import { WebOAuth } from "@/server/providers/oauth";

const escapeHTML = (text: string) =>
  text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function GET(request: NextRequest) {
  const { ok, message } = WebOAuth.complete(request.nextUrl.searchParams);
  const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Melody</title>
<body style="font-family:system-ui,sans-serif;background:#121214;color:#eee;display:grid;place-items:center;min-height:100vh;margin:0">
<main style="text-align:center"><h2>${ok ? "登录已处理" : "登录失败"}</h2><p>${escapeHTML(message)}</p></main>
${ok ? "<script>setTimeout(function(){window.close()},1500)</script>" : ""}</body></html>`;
  return new Response(html, {
    status: ok ? 200 : 400,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}
