import crypto from "crypto";
import type { QRCodeResult } from "../../shared/types";
import { publicOrigin } from "../context";
import { qrDataURL } from "./provider";

export interface OAuthResult {
  code: string;
  redirectUri: string;
  verifier: string;
}

export const OAUTH_CALLBACK_PATH = "/api/oauth/callback";
const PENDING_TTL_MS = 10 * 60 * 1000;

// Pending authorizations by OAuth `state`; kept on globalThis so dev hot reloads share it.
const pending: Map<string, WebOAuth> = ((
  globalThis as { __melodyOAuth?: Map<string, WebOAuth> }
).__melodyOAuth ??= new Map());

/** Authorization-code (+PKCE) flow whose redirect lands on this site's callback route. */
export class WebOAuth {
  private result: OAuthResult | undefined;
  private error: string | undefined;
  private state = "";
  private verifier = "";
  private redirectUri = "";
  private expiresAt = 0;

  async start(
    authorizeUrl: (
      redirectUri: string,
      state: string,
      challenge: string,
    ) => string,
  ): Promise<QRCodeResult> {
    this.close();
    this.result = undefined;
    this.error = undefined;
    this.state = crypto.randomUUID();
    this.verifier = crypto.randomBytes(32).toString("base64url");
    this.redirectUri = publicOrigin() + OAUTH_CALLBACK_PATH;
    this.expiresAt = Date.now() + PENDING_TTL_MS;
    const challenge = crypto
      .createHash("sha256")
      .update(this.verifier)
      .digest("base64url");
    pending.set(this.state, this);
    const url = authorizeUrl(this.redirectUri, this.state, challenge);
    return { image: await qrDataURL(url), url };
  }

  /** Handles the provider redirect; returns a message for the callback page. */
  static complete(params: URLSearchParams): { ok: boolean; message: string } {
    const now = Date.now();
    for (const [state, flow] of pending)
      if (flow.expiresAt < now) pending.delete(state);
    const flow = pending.get(params.get("state") ?? "");
    if (!flow)
      return { ok: false, message: "OAuth 状态校验失败或已过期，请重新登录" };
    pending.delete(flow.state);
    if (params.has("error") || params.has("error_reason")) {
      flow.error =
        params.get("error_description") ??
        params.get("error") ??
        params.get("error_reason") ??
        "登录已取消";
      return { ok: false, message: flow.error };
    }
    const code = params.get("code");
    if (!code) {
      flow.error = "登录回调缺少授权码";
      return { ok: false, message: flow.error };
    }
    flow.result = {
      code,
      redirectUri: flow.redirectUri,
      verifier: flow.verifier,
    };
    return { ok: true, message: "登录已处理，可以关闭此页面并返回 Melody。" };
  }

  poll():
    | { state: "waiting" }
    | { state: "expired" }
    | { state: "success"; value: OAuthResult }
    | { state: "error"; message: string } {
    if (this.error) return { state: "error", message: this.error };
    if (this.result) {
      const value = this.result;
      this.result = undefined;
      return { state: "success", value };
    }
    if (this.expiresAt && this.expiresAt < Date.now()) {
      this.close();
      return { state: "expired" };
    }
    return { state: "waiting" };
  }

  close(): void {
    if (this.state && pending.get(this.state) === this)
      pending.delete(this.state);
  }
}
