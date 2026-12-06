import path from "path";
import type { ProviderId } from "../shared/types";
import type { MusicProvider, ProviderStorage } from "./providers/provider";
import { QQProvider } from "./providers/qq";
import { NeteaseProvider } from "./providers/netease";
import { KugouProvider } from "./providers/kugou";
import { BodianProvider } from "./providers/bodian";
import { SpotifyProvider } from "./providers/spotify";
import { AmazonProvider } from "./providers/amazon";
import { AppleProvider } from "./providers/apple";
import { YouTubeProvider } from "./providers/youtube";
import { DeezerProvider } from "./providers/deezer";
import { Store, dataDir } from "./store";

export const SESSION_COOKIE = "melody_sid";
const SESSION_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const IDLE_MS = 30 * 60 * 1000;

export interface Session {
  store: Store;
  providers: Record<ProviderId, MusicProvider>;
  lastUsed: number;
}

export function isSessionId(value: unknown): value is string {
  return typeof value === "string" && SESSION_ID.test(value);
}

// Providers keep in-flight login state in memory, so sessions are cached per server process.
const sessions: Map<string, Session> = ((
  globalThis as { __melodySessions?: Map<string, Session> }
).__melodySessions ??= new Map());

function createSession(id: string): Session {
  const store = new Store(path.join(dataDir(), "users", `${id}.json`));
  const storage = <T>(provider: ProviderId): ProviderStorage<T> => ({
    load: () => store.account<T>(provider),
    save: (value) => store.setAccount(provider, value),
    device: (name, generate) => store.device(name, generate),
  });
  return {
    store,
    lastUsed: Date.now(),
    providers: {
      netease: new NeteaseProvider(storage("netease")),
      qq: new QQProvider(storage("qq")),
      kugou: new KugouProvider(storage("kugou")),
      bodian: new BodianProvider(storage("bodian")),
      spotify: new SpotifyProvider(storage("spotify")),
      amazon: new AmazonProvider(storage("amazon")),
      apple: new AppleProvider(storage("apple")),
      youtube: new YouTubeProvider(storage("youtube")),
      deezer: new DeezerProvider(storage("deezer")),
    },
  };
}

export function getSession(id: string): Session {
  if (!isSessionId(id)) throw new Error("会话无效");
  const now = Date.now();
  for (const [key, session] of sessions)
    if (key !== id && now - session.lastUsed > IDLE_MS) sessions.delete(key);
  let session = sessions.get(id);
  if (!session) {
    session = createSession(id);
    sessions.set(id, session);
  }
  session.lastUsed = now;
  return session;
}
