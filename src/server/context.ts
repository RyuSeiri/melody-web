import { AsyncLocalStorage } from "async_hooks";

interface RequestContext {
  /** Public origin of this deployment, e.g. `https://melody.example.com`. */
  origin: string;
}

const storage = new AsyncLocalStorage<RequestContext>();

export function runWithContext<T>(context: RequestContext, fn: () => T): T {
  return storage.run(context, fn);
}

/** Origin used for OAuth callbacks; `MELODY_PUBLIC_URL` overrides the request origin behind proxies. */
export function publicOrigin(): string {
  const configured = process.env.MELODY_PUBLIC_URL?.trim().replace(/\/+$/, "");
  if (configured) return configured;
  const origin = storage.getStore()?.origin;
  if (!origin) throw new Error("无法确定站点地址，请设置 MELODY_PUBLIC_URL");
  return origin;
}
