import {
  PROVIDER_NAMES,
  type AudioQuality,
  type Playlist,
  type ProviderId,
  type ProviderInfo,
  type RepeatMode,
  type Settings,
  type Song,
  type Theme,
  type Language,
} from "../shared/types";
import { t, setLanguage } from "./i18n";
import {
  activeLineIndex,
  mergeTranslation,
  parseLRC,
  type LyricLine,
} from "../shared/lrc";
import { createIcons, icons } from "lucide";
import { createWebAPI } from "./api";

const melody = createWebAPI();
const $ = <T extends HTMLElement = HTMLElement>(id: string): T =>
  document.getElementById(id) as T;

function renderIcons(root?: ParentNode): void {
  createIcons({
    icons,
    attrs: { "stroke-width": "1.8", "aria-hidden": "true" },
  });
  if (root) {
    for (const icon of root.querySelectorAll<SVGElement>("svg.lucide")) {
      icon.setAttribute("focusable", "false");
    }
  }
}

function icon(name: string, label?: string): HTMLElement {
  const node = document.createElement("i");
  node.dataset.lucide = name;
  if (label) node.setAttribute("aria-label", label);
  return node;
}

const audio = $<HTMLAudioElement>("audio");
const songList = $("song-list");
const listFooter = $("list-footer");
const viewTitle = $("view-title");
const viewSubtitle = $("view-subtitle");
const viewActions = $("view-actions");
const viewCover = $<HTMLImageElement>("view-cover");
const searchForm = $<HTMLFormElement>("search-form");
const searchInput = $<HTMLInputElement>("search-input");
const menu = $("menu");
const lyricsPanel = $("lyrics-panel");
const lyricsLines = $("lyrics-lines");
const systemTheme = window.matchMedia("(prefers-color-scheme: dark)");

const PLACEHOLDER_COVER =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="#26262c"/><text x="50" y="62" font-size="40" text-anchor="middle" fill="#55555f">♪</text></svg>',
  );

// MARK: state

type View =
  | { kind: "search" }
  | { kind: "local" }
  | { kind: "playlist"; playlist: Playlist };

let view: View = { kind: "local" };
let viewToken = 0;
let listSongs: Song[] = [];
let selectedKey: string | null = null;
const search = {
  provider: "netease" as ProviderId,
  keyword: "",
  page: 1,
  songs: [] as Song[],
  hasMore: false,
  loading: false,
};
let providers: ProviderInfo[] = [];
const providerPlaylists: Partial<Record<ProviderId, Playlist[]>> = {};
const collapsedProviders = new Set<ProviderId>();
let localPlaylists: Playlist[] = [];
let settings: Settings = {
  volume: 0.8,
  quality: "exhigh",
  repeat: "list",
  searchProvider: "netease",
  theme: "dark",
  language: "en",
};

function applyTheme(theme: Theme): void {
  const resolved =
    theme === "system" ? (systemTheme.matches ? "dark" : "light") : theme;
  document.documentElement.dataset.theme = resolved;
  document.documentElement.style.colorScheme =
    resolved === "light" ? "light" : "dark";
}

function localizeStaticText(): void {
  document.querySelectorAll<HTMLElement>("[data-i18n]").forEach((node) => {
    node.textContent = t(node.dataset.i18n!);
  });
  document
    .querySelectorAll<HTMLElement>("[data-i18n-title]")
    .forEach((node) => {
      node.title = t(node.dataset.i18nTitle!);
    });
  document
    .querySelectorAll<HTMLInputElement>("[data-i18n-placeholder]")
    .forEach((node) => {
      node.placeholder = t(node.dataset.i18nPlaceholder!);
    });
  document
    .querySelectorAll<HTMLImageElement>("[data-i18n-alt]")
    .forEach((node) => {
      node.alt = t(node.dataset.i18nAlt!);
    });
}

function applyLanguage(language: Language): void {
  setLanguage(language);
  localizeStaticText();
  renderRepeat();
  renderMuteButton();
  renderProviderSections();
}

systemTheme.addEventListener("change", () => {
  if (settings.theme === "system") applyTheme("system");
});

const SHORT_NAMES: Record<string, string> = {
  netease: "网易云",
  qq: "QQ",
  kugou: "酷狗",
  bodian: "波点",
  spotify: "Spotify",
  amazon: "Amazon Music",
  apple: "Apple Music",
  youtube: "YouTube",
  deezer: "Deezer",
  local: "Local",
};

let queue: Song[] = [];
let queueIndex = -1;
let current: Song | null = null;
let currentCover = "";
let playToken = 0;
let consecutiveFailures = 0;
const shuffleHistory: number[] = [];
let lyricLines: LyricLine[] = [];
let activeLyric = -1;
let seeking = false;

// MARK: helpers

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const s = Math.floor(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> & { className?: string } = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  Object.assign(node, props);
  node.append(...children);
  return node;
}

let toastTimer: number | undefined;
function toast(message: string, ms = 3200): void {
  const node = $("toast");
  node.textContent = message;
  node.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (node.hidden = true), ms);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function promptText(title: string, initial = ""): Promise<string | null> {
  const dialog = $<HTMLDialogElement>("prompt-dialog");
  const input = $<HTMLInputElement>("prompt-input");
  $("prompt-title").textContent = title;
  input.value = initial;
  dialog.returnValue = "";
  dialog.showModal();
  input.select();
  return new Promise((resolve) => {
    dialog.addEventListener(
      "close",
      () =>
        resolve(
          dialog.returnValue === "ok" && input.value.trim()
            ? input.value.trim()
            : null,
        ),
      { once: true },
    );
  });
}

// MARK: song list

function renderSongs(songs: Song[], emptyText: string): void {
  listSongs = songs;
  songList.replaceChildren();
  if (!songs.length) {
    songList.append(el("div", { className: "empty", textContent: emptyText }));
    return;
  }
  const header = el(
    "div",
    { className: "song-row header" },
    el("div", { className: "idx", textContent: "#" }),
    el("div"),
    el("div", { textContent: t("title") }),
    el("div", { textContent: t("artist") }),
    el("div", { textContent: t("album") }),
    el("div", { className: "dur", textContent: t("duration") }),
  );
  const fragment = document.createDocumentFragment();
  fragment.append(header);
  songs.forEach((song, i) => {
    const title = el("div", {
      className: "cell title",
      textContent: song.title,
      title: song.title,
    });
    if (song.vip)
      title.append(el("span", { className: "badge", textContent: "VIP" }));
    if (view.kind === "playlist" && view.playlist.source === "local") {
      title.append(
        el("span", {
          className: "badge src",
          textContent:
            song.source === "local"
              ? t("localSource")
              : (SHORT_NAMES[song.source] ?? song.source),
        }),
      );
    }
    const cover = song.cover
      ? el("img", { src: song.cover, loading: "lazy", alt: "" })
      : el("img", { src: PLACEHOLDER_COVER, alt: "" });
    const row = el(
      "div",
      { className: "song-row" },
      el("div", { className: "idx", textContent: String(i + 1) }),
      cover,
      title,
      el("div", {
        className: "cell muted",
        textContent: song.artist,
        title: song.artist,
      }),
      el("div", {
        className: "cell muted",
        textContent: song.album,
        title: song.album,
      }),
      el("div", {
        className: "dur",
        textContent: song.duration ? formatTime(song.duration) : "",
      }),
    );
    row.dataset.index = String(i);
    row.dataset.key = song.key;
    if (song.key === current?.key) row.classList.add("playing");
    if (song.key === selectedKey) row.classList.add("selected");
    fragment.append(row);
  });
  songList.append(fragment);
}

function refreshRowStates(): void {
  for (const row of songList.querySelectorAll<HTMLElement>(
    ".song-row[data-key]",
  )) {
    row.classList.toggle("playing", row.dataset.key === current?.key);
    row.classList.toggle("selected", row.dataset.key === selectedKey);
  }
}

function rowSong(
  target: EventTarget | null,
): { song: Song; index: number } | null {
  const row = (target as HTMLElement | null)?.closest<HTMLElement>(
    ".song-row[data-index]",
  );
  if (!row) return null;
  const index = Number(row.dataset.index);
  return listSongs[index] ? { song: listSongs[index], index } : null;
}

songList.addEventListener("click", (event) => {
  const hit = rowSong(event.target);
  if (!hit) return;
  selectedKey = hit.song.key;
  refreshRowStates();
});

songList.addEventListener("dblclick", (event) => {
  const hit = rowSong(event.target);
  if (hit) playList(listSongs, hit.index);
});

songList.addEventListener("contextmenu", (event) => {
  const hit = rowSong(event.target);
  if (!hit) return;
  event.preventDefault();
  selectedKey = hit.song.key;
  refreshRowStates();
  showSongMenu(hit.song, hit.index, event.clientX, event.clientY);
});

// MARK: context menu

interface MenuItem {
  label: string;
  icon?: string;
  action?: () => void;
  kind?: "sep" | "label";
}

function showMenu(items: MenuItem[], x: number, y: number): void {
  menu.replaceChildren(
    ...items.map((item) => {
      if (item.kind === "sep") return el("div", { className: "sep" });
      if (item.kind === "label")
        return el("div", { className: "label", textContent: item.label });
      const button = el("button", { className: "menu-item" });
      if (item.icon) button.append(icon(item.icon));
      button.append(item.label);
      button.addEventListener("click", () => {
        hideMenu();
        item.action?.();
      });
      return button;
    }),
  );
  menu.hidden = false;
  renderIcons(menu);
  const rect = menu.getBoundingClientRect();
  menu.style.left = `${Math.min(x, window.innerWidth - rect.width - 8)}px`;
  menu.style.top = `${Math.min(y, window.innerHeight - rect.height - 8)}px`;
}

function hideMenu(): void {
  menu.hidden = true;
}

document.addEventListener("click", (event) => {
  if (!menu.contains(event.target as Node)) hideMenu();
});
window.addEventListener("blur", hideMenu);

async function addToPlaylist(playlist: Playlist, songs: Song[]): Promise<void> {
  try {
    const added = await melody.playlists.addSongs(playlist.id, songs);
    toast(
      added
        ? t("addedSongs", { count: added, name: playlist.name })
        : t("songAlreadyAdded", { name: playlist.name }),
    );
    await loadLocalPlaylists();
  } catch (error) {
    toast(errorMessage(error));
  }
}

async function createPlaylistAndAdd(songs: Song[]): Promise<void> {
  const name = await promptText(t("newPlaylist"));
  if (!name) return;
  try {
    const playlist = await melody.playlists.create(name);
    await addToPlaylist(playlist, songs);
  } catch (error) {
    toast(errorMessage(error));
  }
}

function showSongMenu(song: Song, index: number, x: number, y: number): void {
  const items: MenuItem[] = [
    {
      label: t("play"),
      icon: "play",
      action: () => playList(listSongs, index),
    },
    { label: t("playNext"), icon: "list-video", action: () => playNext(song) },
    { kind: "sep", label: "" },
    { kind: "label", label: t("addToPlaylist") },
    ...localPlaylists.map((p) => ({
      label: p.name,
      action: () => void addToPlaylist(p, [song]),
    })),
    {
      label: t("createPlaylist"),
      icon: "plus",
      action: () => void createPlaylistAndAdd([song]),
    },
  ];
  if (view.kind === "playlist" && view.playlist.source === "local") {
    const playlist = view.playlist;
    items.push(
      { kind: "sep", label: "" },
      {
        label: t("removeFromPlaylist"),
        icon: "trash-2",
        action: async () => {
          await melody.playlists.removeSong(playlist.id, song.key);
          await loadLocalPlaylists();
          if (view.kind === "playlist" && view.playlist.id === playlist.id)
            void showPlaylist(playlist);
        },
      },
    );
  }
  showMenu(items, x, y);
}

// MARK: views

function setHeader(title: string, subtitle = "", cover?: string): void {
  viewTitle.textContent = title;
  viewSubtitle.textContent = subtitle;
  viewCover.hidden = !cover;
  if (cover) viewCover.src = cover;
  viewActions.replaceChildren();
  listFooter.replaceChildren();
}

function addAction(
  label: string,
  action: () => void,
  primary = false,
  iconName?: string,
): HTMLButtonElement {
  const button = el("button", {
    className: `${primary ? "primary " : ""}action-button`,
  });
  if (iconName) button.append(icon(iconName));
  button.append(label);
  button.addEventListener("click", action);
  viewActions.append(button);
  renderIcons(button);
  return button;
}

function markNav(): void {
  for (const node of document.querySelectorAll<HTMLElement>(".nav-item")) {
    node.classList.toggle("active", node.dataset.view === view.kind);
  }
  for (const node of document.querySelectorAll<HTMLElement>(".playlist-item")) {
    node.classList.toggle(
      "active",
      view.kind === "playlist" && node.dataset.id === view.playlist.id,
    );
  }
}

function showSearch(): void {
  view = { kind: "search" };
  viewToken++;
  markNav();
  setHeader(t("search"), PROVIDER_NAMES[search.provider]);
  searchForm.hidden = false;
  renderSearchTabs();
  searchInput.value = search.keyword;
  if (search.songs.length)
    addAction(t("playAll"), () => playList(search.songs, 0), true, "play");
  renderSongs(
    search.songs,
    search.keyword ? t("noResults") : t("searchPrompt"),
  );
  renderSearchFooter();
  searchInput.focus();
}

function renderSearchTabs(): void {
  const tabs = $("search-tabs");
  tabs.hidden = false;
  tabs.replaceChildren(
    ...providers.map((p) => {
      const tab = el("button", {
        className: `tab${p.id === search.provider ? " active" : ""}`,
        textContent: p.name,
      });
      tab.addEventListener("click", () => {
        if (p.id === search.provider) return;
        search.provider = p.id;
        search.songs = [];
        search.hasMore = false;
        void melody.settings.set({ searchProvider: p.id });
        if (search.keyword) {
          searchInput.value = search.keyword;
          showSearch();
          void runSearch(1);
        } else {
          showSearch();
        }
      });
      return tab;
    }),
  );
}

function renderSearchFooter(): void {
  listFooter.replaceChildren();
  if (view.kind === "search" && search.hasMore) {
    const more = el("button", {
      textContent: t(search.loading ? "loading" : "loadMore"),
      disabled: search.loading,
    });
    more.addEventListener("click", () => void runSearch(search.page + 1));
    listFooter.append(more);
  }
}

async function runSearch(page: number): Promise<void> {
  const keyword = page === 1 ? searchInput.value.trim() : search.keyword;
  if (!keyword || search.loading) return;
  const provider = search.provider;
  search.loading = true;
  if (page === 1) {
    search.keyword = keyword;
    renderSongs([], t("searching"));
  }
  renderSearchFooter();
  try {
    const songs = await melody.music.search(provider, keyword, page);
    if (search.keyword !== keyword || search.provider !== provider) return;
    search.page = page;
    search.songs = page === 1 ? songs : dedupe([...search.songs, ...songs]);
    search.hasMore = songs.length >= 30;
  } catch (error) {
    toast(`${t("searchFailed")}：${errorMessage(error)}`);
  } finally {
    search.loading = false;
    if (view.kind === "search") showSearch();
  }
}

function dedupe(songs: Song[]): Song[] {
  const seen = new Set<string>();
  return songs.filter((s) => !seen.has(s.key) && seen.add(s.key));
}

searchForm.addEventListener("submit", (event) => {
  event.preventDefault();
  void runSearch(1);
});

async function showLocal(songs?: Song[]): Promise<void> {
  view = { kind: "local" };
  const token = ++viewToken;
  markNav();
  searchForm.hidden = true;
  $("search-tabs").hidden = true;
  const [folders, list] = await Promise.all([
    melody.local.folders(),
    songs ? Promise.resolve(songs) : melody.local.songs(),
  ]);
  if (token !== viewToken) return;
  setHeader(
    t("localMusic"),
    folders.length
      ? t("localSummary", { songs: list.length, folders: folders.length })
      : t("addFolderPrompt"),
  );
  if (list.length)
    addAction(t("playAll"), () => playList(list, 0), true, "play");
  addAction(
    t("addFolder"),
    () => void libraryTask(melody.local.addFolder()),
    false,
    "folder-plus",
  );
  if (folders.length)
    addAction(
      t("rescan"),
      () => void libraryTask(melody.local.rescan()),
      false,
      "refresh-cw",
    );
  for (const folder of folders) {
    const remove = el("button", { title: t("removeFolder") }, icon("x"));
    remove.addEventListener(
      "click",
      () => void libraryTask(melody.local.removeFolder(folder)),
    );
    viewActions.append(
      el(
        "span",
        { className: "chip", title: folder },
        folder.split(/[\\/]/).pop() || folder,
        remove,
      ),
    );
    renderIcons(viewActions);
  }
  renderSongs(list, folders.length ? t("noLocalMusic") : t("localEmpty"));
}

async function libraryTask(task: Promise<Song[]>): Promise<void> {
  viewSubtitle.textContent = t("scanning");
  try {
    const songs = await task;
    if (view.kind === "local") await showLocal(songs);
  } catch (error) {
    toast(errorMessage(error));
    if (view.kind === "local") await showLocal();
  }
}

async function showPlaylist(playlist: Playlist): Promise<void> {
  view = { kind: "playlist", playlist };
  const token = ++viewToken;
  markNav();
  searchForm.hidden = true;
  $("search-tabs").hidden = true;
  const online = playlist.source !== "local";
  setHeader(
    playlist.name,
    t("loading"),
    playlist.cover ?? (online ? undefined : PLACEHOLDER_COVER),
  );
  renderSongs([], t("loading"));
  try {
    const songs = online
      ? await melody.music.playlistSongs(playlist)
      : await melody.playlists.songs(playlist.id);
    if (token !== viewToken) return;
    setHeader(
      playlist.name,
      `${t("playlistSummary", {
        songs: songs.length,
        source: online
          ? PROVIDER_NAMES[playlist.source as ProviderId]
          : t("localPlaylist"),
      })}`,
      playlist.cover ?? songs.find((s) => s.cover)?.cover ?? PLACEHOLDER_COVER,
    );
    if (songs.length)
      addAction(t("playAll"), () => playList(songs, 0), true, "play");
    if (songs.length && online) {
      addAction(
        t("saveToLocalPlaylist"),
        () => {
          const rect = viewActions.getBoundingClientRect();
          showMenu(
            [
              ...localPlaylists.map((p) => ({
                label: p.name,
                action: () => void addToPlaylist(p, songs),
              })),
              {
                label: t("createPlaylist"),
                icon: "plus",
                action: () => void createPlaylistAndAdd(songs),
              },
            ],
            rect.left,
            rect.bottom,
          );
        },
        false,
        "bookmark-plus",
      );
    }
    if (playlist.source === "local") {
      addAction(t("rename"), async () => {
        const name = await promptText(t("renamePlaylist"), playlist.name);
        if (!name) return;
        try {
          await melody.playlists.rename(playlist.id, name);
          await loadLocalPlaylists();
          const updated = localPlaylists.find((p) => p.id === playlist.id);
          if (updated) void showPlaylist(updated);
        } catch (error) {
          toast(errorMessage(error));
        }
      });
      addAction(t("deletePlaylist"), async () => {
        if (!confirm(t("deletePlaylistConfirm", { name: playlist.name })))
          return;
        await melody.playlists.remove(playlist.id);
        await loadLocalPlaylists();
        void showLocal();
      });
    }
    renderSongs(
      songs,
      online ? t("playlistEmptyOnline") : t("playlistEmptyLocal"),
    );
  } catch (error) {
    if (token !== viewToken) return;
    viewSubtitle.textContent = "";
    renderSongs([], `${t("loadFailed")}：${errorMessage(error)}`);
  }
}

for (const node of document.querySelectorAll<HTMLElement>(".nav-item")) {
  node.addEventListener("click", () =>
    node.dataset.view === "search" ? showSearch() : void showLocal(),
  );
}

// MARK: sidebar

function navNote(text: string): HTMLElement {
  return el("div", { className: "muted small nav-empty", textContent: text });
}

function renderPlaylistNav(
  container: HTMLElement,
  playlists: Playlist[],
  empty: string,
): void {
  container.replaceChildren(
    ...(playlists.length
      ? playlists.map((p) => {
          const item = el("button", {
            className: "playlist-item",
            textContent: p.name,
            title: p.name,
          });
          item.dataset.id = p.id;
          item.addEventListener("click", () => void showPlaylist(p));
          return item;
        })
      : empty
        ? [navNote(empty)]
        : []),
  );
  markNav();
}

function providerInfo(id: ProviderId): ProviderInfo {
  return providers.find((p) => p.id === id)!;
}

/** One collapsible sidebar section per platform: account row + its playlists. */
function renderProviderSections(): void {
  const container = $("provider-sections");
  container.replaceChildren(
    ...providers.map((p) => {
      const section = el("div", {
        className: `provider-section${collapsedProviders.has(p.id) ? " collapsed" : ""}`,
      });
      section.dataset.provider = p.id;
      const toggle = el(
        "button",
        { className: "provider-toggle" },
        el("span", { textContent: p.name }),
        el("span", { className: "chev" }, icon("chevron-down")),
      );
      toggle.addEventListener("click", () => {
        if (collapsedProviders.has(p.id)) collapsedProviders.delete(p.id);
        else collapsedProviders.add(p.id);
        section.classList.toggle("collapsed");
      });
      const accountBox = el("div", { className: "account" });
      if (p.account.loggedIn) {
        const logout = el("button", { textContent: t("logout") });
        logout.addEventListener("click", () => void logoutProvider(p.id));
        accountBox.append(
          el("img", { src: p.account.avatar || PLACEHOLDER_COVER, alt: "" }),
          el("span", {
            className: "name",
            textContent: p.account.nickname,
            title: p.account.nickname,
          }),
          logout,
        );
      } else {
        const login = el("button", {
          textContent: t("login"),
          className: "primary",
        });
        login.addEventListener("click", () => openLogin(p.id));
        accountBox.append(
          el("span", {
            className: "name muted",
            textContent: t("notLoggedIn"),
          }),
          login,
        );
      }
      if (p.note) accountBox.title = p.note;
      const nav = el("div", { className: "playlist-nav" });
      const lists = providerPlaylists[p.id];
      if (p.account.loggedIn) {
        if (lists === undefined) nav.append(navNote(t("loadingPlaylists")));
        else renderPlaylistNav(nav, lists, t("noPlaylists"));
      }
      section.append(toggle, accountBox, nav);
      return section;
    }),
  );
  markNav();
  renderIcons(container);
}

async function refreshProviders(): Promise<void> {
  providers = await melody.providers();
  for (const p of providers) {
    if (!p.account.loggedIn) delete providerPlaylists[p.id];
  }
  renderProviderSections();
}

async function loadProviderPlaylists(id: ProviderId): Promise<void> {
  if (!providerInfo(id)?.account.loggedIn) return;
  delete providerPlaylists[id];
  renderProviderSections();
  try {
    providerPlaylists[id] = await melody.music.playlists(id);
  } catch (error) {
    providerPlaylists[id] = [];
    toast(
      `${PROVIDER_NAMES[id]} ${t("playlistLoadFailed")}：${errorMessage(error)}`,
    );
  }
  renderProviderSections();
}

async function logoutProvider(id: ProviderId): Promise<void> {
  if (!confirm(t("logoutConfirm", { name: PROVIDER_NAMES[id] }))) return;
  await melody.auth.logout(id);
  delete providerPlaylists[id];
  await refreshProviders();
  if (view.kind === "playlist" && view.playlist.source === id) void showLocal();
}

async function loadLocalPlaylists(): Promise<void> {
  localPlaylists = await melody.playlists.list();
  renderPlaylistNav(
    $("local-playlists"),
    localPlaylists,
    t("newPlaylistPrompt"),
  );
}

$("new-playlist").addEventListener("click", async () => {
  const name = await promptText(t("newPlaylist"));
  if (!name) return;
  try {
    const playlist = await melody.playlists.create(name);
    await loadLocalPlaylists();
    void showPlaylist(playlist);
  } catch (error) {
    toast(errorMessage(error));
  }
});

// MARK: login

const loginDialog = $<HTMLDialogElement>("login-dialog");
let pollTimer: number | undefined;
let polling = false;
let loginProvider: ProviderId = "netease";
let loginMethod = "qq";

const COOKIE_HINTS: Partial<Record<ProviderId, string>> = {
  qq: "qqCookieHint",
  netease: "neteaseCookieHint",
};

function openLogin(id: ProviderId): void {
  loginProvider = id;
  const info = providerInfo(id);
  $("login-title").textContent = `${t("login")} ${info.name}`;
  $("login-tabs").hidden = !info.cookieLogin;
  $("qq-login-methods").hidden = id !== "qq";
  loginMethod = "qq";
  renderLoginMethodTabs();
  $("cookie-hint").textContent = COOKIE_HINTS[id] ? t(COOKIE_HINTS[id]!) : "";
  switchLoginTab("qr");
  loginDialog.showModal();
  void loadQRCode();
}

function stopPolling(): void {
  clearInterval(pollTimer);
  pollTimer = undefined;
}

async function loadQRCode(): Promise<void> {
  stopPolling();
  const id = loginProvider;
  const status = $("qr-status");
  const image = $<HTMLImageElement>("qr-image");
  const open = $<HTMLAnchorElement>("qr-open");
  $("qr-refresh").hidden = true;
  open.hidden = true;
  open.removeAttribute("href");
  image.removeAttribute("src");
  status.textContent = t("gettingQRCode");
  try {
    const code = await melody.auth.qrcode(
      id,
      id === "qq" ? loginMethod : undefined,
    );
    if (id !== loginProvider || !loginDialog.open) return;
    image.src = code.image;
    if (code.url) {
      open.href = code.url;
      open.hidden = false;
    }
    status.textContent =
      id === "qq"
        ? loginMethod === "wechat"
          ? t("wechatScanHint")
          : t("qqScanHint")
        : providerInfo(id).qrHint;
    pollTimer = window.setInterval(pollLogin, 2000);
  } catch (error) {
    status.textContent = errorMessage(error);
    $("qr-refresh").hidden = false;
  }
}

function renderLoginMethodTabs(): void {
  for (const node of $("qq-login-methods").querySelectorAll<HTMLElement>(
    "[data-login-method]",
  )) {
    node.classList.toggle("active", node.dataset.loginMethod === loginMethod);
  }
}

for (const node of $("qq-login-methods").querySelectorAll<HTMLElement>(
  "[data-login-method]",
)) {
  node.addEventListener("click", () => {
    if (node.dataset.loginMethod === loginMethod) return;
    loginMethod = node.dataset.loginMethod!;
    renderLoginMethodTabs();
    void loadQRCode();
  });
}

async function pollLogin(): Promise<void> {
  if (polling || !loginDialog.open) return;
  polling = true;
  const id = loginProvider;
  try {
    const result = await melody.auth.poll(id);
    if (id !== loginProvider) return;
    const status = $("qr-status");
    switch (result.state) {
      case "waiting":
        break;
      case "scanned":
        status.textContent = t("scannedConfirm");
        break;
      case "expired":
        stopPolling();
        status.textContent = t("qrExpired");
        $("qr-refresh").hidden = false;
        break;
      case "error":
        stopPolling();
        status.textContent = result.message;
        $("qr-refresh").hidden = false;
        break;
      case "success":
        stopPolling();
        loginDialog.close();
        await onLoggedIn(id);
        break;
    }
  } catch (error) {
    $("qr-status").textContent = errorMessage(error);
  } finally {
    polling = false;
  }
}

async function onLoggedIn(id: ProviderId): Promise<void> {
  collapsedProviders.delete(id);
  await refreshProviders();
  toast(
    `${PROVIDER_NAMES[id]}：${t("welcome", {
      name: providerInfo(id).account.nickname,
    })}`,
  );
  void loadProviderPlaylists(id);
  // Some platforms fetch the avatar/nickname in the background after login.
  setTimeout(() => void refreshProviders(), 3000);
}

function switchLoginTab(tab: string): void {
  for (const node of $("login-tabs").querySelectorAll<HTMLElement>(".tab"))
    node.classList.toggle("active", node.dataset.tab === tab);
  for (const node of loginDialog.querySelectorAll<HTMLElement>(".tab-panel"))
    node.hidden = node.dataset.panel !== tab;
}

for (const node of $("login-tabs").querySelectorAll<HTMLElement>(".tab")) {
  node.addEventListener("click", () => {
    switchLoginTab(node.dataset.tab!);
    if (node.dataset.tab === "qr" && !pollTimer) void loadQRCode();
  });
}
$("qr-refresh").addEventListener("click", () => void loadQRCode());
$("login-close").addEventListener("click", () => loginDialog.close());
loginDialog.addEventListener("close", stopPolling);
$("cookie-submit").addEventListener("click", async () => {
  const value = $<HTMLTextAreaElement>("cookie-input").value.trim();
  if (!value) return;
  try {
    const id = loginProvider;
    await melody.auth.importCookie(id, value);
    loginDialog.close();
    $<HTMLTextAreaElement>("cookie-input").value = "";
    await onLoggedIn(id);
  } catch (error) {
    toast(errorMessage(error), 5000);
  }
});

// MARK: playback

function playList(songs: Song[], index: number): void {
  queue = [...songs];
  shuffleHistory.length = 0;
  consecutiveFailures = 0;
  void playIndex(index);
}

function playNext(song: Song): void {
  if (!current) {
    playList([song], 0);
    return;
  }
  const existing = queue.findIndex(
    (s, i) => s.key === song.key && i !== queueIndex,
  );
  if (existing >= 0) {
    queue.splice(existing, 1);
    if (existing < queueIndex) queueIndex--;
  }
  queue.splice(queueIndex + 1, 0, song);
  toast(t("queuedNext", { title: song.title }));
}

async function playIndex(index: number): Promise<void> {
  const song = queue[index];
  if (!song) return;
  queueIndex = index;
  current = song;
  const token = ++playToken;
  audio.pause();
  updateNowPlaying(song);
  refreshRowStates();
  void loadLyrics(song, token);
  void loadCover(song, token);
  try {
    const source = await melody.music.playback(song, settings.quality);
    if (token !== playToken) return;
    audio.src = source.url;
    if (source.trial) toast(t("previewOnly", { title: song.title }), 4000);
    // Media errors are reported through the audio "error" event.
    audio.play().catch(() => undefined);
  } catch (error) {
    if (token === playToken) handleFailure(errorMessage(error));
  }
}

function handleFailure(message: string): void {
  const token = playToken;
  toast(t("playbackFailed", { title: current?.title ?? "", message }), 4500);
  setPlayingUI(false);
  consecutiveFailures++;
  if (queue.length > 1 && consecutiveFailures < Math.min(queue.length, 5)) {
    setTimeout(() => {
      if (token === playToken) next(true);
    }, 1500);
  }
}

function next(auto = false): void {
  if (!queue.length) return;
  if (auto && settings.repeat === "one" && consecutiveFailures === 0) {
    audio.currentTime = 0;
    void audio.play();
    return;
  }
  if (settings.repeat === "shuffle" && queue.length > 1) {
    shuffleHistory.push(queueIndex);
    let candidate = queueIndex;
    while (candidate === queueIndex)
      candidate = Math.floor(Math.random() * queue.length);
    void playIndex(candidate);
    return;
  }
  void playIndex((queueIndex + 1) % queue.length);
}

function previous(): void {
  if (!queue.length) return;
  if (audio.currentTime > 3) {
    audio.currentTime = 0;
    return;
  }
  if (settings.repeat === "shuffle" && shuffleHistory.length) {
    void playIndex(shuffleHistory.pop()!);
    return;
  }
  void playIndex((queueIndex - 1 + queue.length) % queue.length);
}

function togglePlay(): void {
  if (!current) {
    if (listSongs.length) playList(listSongs, 0);
    return;
  }
  if (audio.paused) {
    if (!audio.src) void playIndex(queueIndex);
    else void audio.play();
  } else {
    audio.pause();
  }
}

function setPlayingUI(playing: boolean): void {
  $("play").replaceChildren(icon(playing ? "pause" : "play"));
  $("play").setAttribute("aria-label", t(playing ? "pause" : "play"));
  $("play").title = t("playPause");
  renderIcons($("play"));
  if ("mediaSession" in navigator)
    navigator.mediaSession.playbackState = playing ? "playing" : "paused";
}

function updateNowPlaying(song: Song): void {
  $("np-title").textContent = song.title;
  $("np-title").title = song.title;
  $("np-sub").textContent = song.artist;
  $("lyrics-title").textContent = song.title;
  $("lyrics-artist").textContent =
    `${song.artist}${song.album ? " · " + song.album : ""}`;
  document.title = `${song.title} - ${song.artist} · Melody`;
  $("time-current").textContent = "0:00";
  $("time-total").textContent = formatTime(song.duration);
  $<HTMLInputElement>("seek").value = "0";
  setCover(song.cover ?? "");
}

function setCover(src: string): void {
  currentCover = src;
  const shown = src || PLACEHOLDER_COVER;
  $<HTMLImageElement>("np-cover").src = shown;
  $<HTMLImageElement>("lyrics-cover").src = shown;
  $("lyrics-backdrop").style.backgroundImage = src
    ? `url("${src.replace(/"/g, '\\"')}")`
    : "none";
  updateMediaSession();
}

async function loadCover(song: Song, token: number): Promise<void> {
  if (song.source !== "local" || !song.path) return;
  const cover = await melody.local.cover(song.path).catch(() => null);
  if (token === playToken && cover) setCover(cover);
}

function updateMediaSession(): void {
  if (!("mediaSession" in navigator) || !current) return;
  navigator.mediaSession.metadata = new MediaMetadata({
    title: current.title,
    artist: current.artist,
    album: current.album,
    artwork: currentCover ? [{ src: currentCover, sizes: "300x300" }] : [],
  });
}

if ("mediaSession" in navigator) {
  navigator.mediaSession.setActionHandler("play", () => togglePlay());
  navigator.mediaSession.setActionHandler("pause", () => audio.pause());
  navigator.mediaSession.setActionHandler("previoustrack", previous);
  navigator.mediaSession.setActionHandler("nexttrack", () => next());
  navigator.mediaSession.setActionHandler("seekto", (details) => {
    if (details.seekTime !== undefined) audio.currentTime = details.seekTime;
  });
}

audio.addEventListener("play", () => setPlayingUI(true));
audio.addEventListener("playing", () => {
  consecutiveFailures = 0;
});
audio.addEventListener("pause", () => setPlayingUI(false));
audio.addEventListener("ended", () => next(true));
audio.addEventListener("error", () => {
  if (audio.src && current) handleFailure(t("audioFailed"));
});
audio.addEventListener("loadedmetadata", () => {
  $("time-total").textContent = formatTime(audio.duration);
});
audio.addEventListener("timeupdate", () => {
  const duration = audio.duration;
  if (!seeking && Number.isFinite(duration) && duration > 0) {
    $<HTMLInputElement>("seek").value = String(
      Math.round((audio.currentTime / duration) * 1000),
    );
  }
  $("time-current").textContent = formatTime(audio.currentTime);
  updateActiveLyric();
});

const seek = $<HTMLInputElement>("seek");
seek.addEventListener("input", () => {
  seeking = true;
  if (Number.isFinite(audio.duration))
    $("time-current").textContent = formatTime(
      (Number(seek.value) / 1000) * audio.duration,
    );
});
seek.addEventListener("change", () => {
  if (Number.isFinite(audio.duration))
    audio.currentTime = (Number(seek.value) / 1000) * audio.duration;
  seeking = false;
});

$("play").addEventListener("click", togglePlay);
$("next").addEventListener("click", () => next());
$("prev").addEventListener("click", previous);

const REPEAT_ICONS: Record<RepeatMode, string> = {
  list: "repeat-2",
  one: "repeat-1",
  shuffle: "shuffle",
};

function renderRepeat(): void {
  const iconName = REPEAT_ICONS[settings.repeat];
  const label = t(
    settings.repeat === "list"
      ? "repeatAll"
      : settings.repeat === "one"
        ? "repeatOne"
        : "shuffle",
  );
  $("repeat").replaceChildren(icon(iconName));
  renderIcons($("repeat"));
  $("repeat").title = label;
  $("repeat").classList.toggle("active", settings.repeat !== "list");
}

$("repeat").addEventListener("click", async () => {
  const order: RepeatMode[] = ["list", "one", "shuffle"];
  settings = await melody.settings.set({
    repeat: order[(order.indexOf(settings.repeat) + 1) % order.length],
  });
  renderRepeat();
  toast($("repeat").title, 1200);
});

const volume = $<HTMLInputElement>("volume");
let volumeTimer: number | undefined;
let volumeBeforeMute = settings.volume;

function renderMuteButton(): void {
  const muted = audio.muted || audio.volume === 0;
  $("mute").replaceChildren(
    icon(
      audio.volume === 0 || muted
        ? "volume-x"
        : audio.volume < 0.5
          ? "volume-1"
          : "volume-2",
    ),
  );
  $("mute").title = t(muted ? "unmute" : "mute");
  $("mute").setAttribute("aria-label", t(muted ? "unmute" : "mute"));
  $("mute").classList.toggle("active", muted);
  renderIcons($("mute"));
}

function saveVolumeSoon(): void {
  clearTimeout(volumeTimer);
  volumeTimer = window.setTimeout(
    () => void melody.settings.set({ volume: audio.volume }),
    400,
  );
}

volume.addEventListener("input", () => {
  audio.volume = Number(volume.value) / 100;
  audio.muted = false;
  if (audio.volume > 0) volumeBeforeMute = audio.volume;
  renderMuteButton();
  saveVolumeSoon();
});

$("mute").addEventListener("click", () => {
  if (audio.muted || audio.volume === 0) {
    audio.muted = false;
    audio.volume =
      volumeBeforeMute > 0 ? volumeBeforeMute : settings.volume || 0.8;
    volume.value = String(Math.round(audio.volume * 100));
  } else {
    volumeBeforeMute = audio.volume;
    audio.muted = true;
  }
  renderMuteButton();
  saveVolumeSoon();
});

$<HTMLSelectElement>("quality").addEventListener("change", async (event) => {
  settings = await melody.settings.set({
    quality: (event.target as HTMLSelectElement).value as AudioQuality,
  });
  toast(t("qualityNextSong"), 2000);
});

$<HTMLSelectElement>("theme").addEventListener("change", async (event) => {
  const theme = (event.target as HTMLSelectElement).value as Theme;
  applyTheme(theme);
  settings = await melody.settings.set({ theme });
});

$<HTMLSelectElement>("language").addEventListener("change", async (event) => {
  const language = (event.target as HTMLSelectElement).value as Language;
  applyLanguage(language);
  settings = await melody.settings.set({ language });
  if (view.kind === "search") showSearch();
  else if (view.kind === "local") await showLocal();
  else await showPlaylist(view.playlist);
});

// MARK: lyrics

async function loadLyrics(song: Song, token: number): Promise<void> {
  lyricLines = [];
  activeLyric = -1;
  renderLyrics(t("loadingLyrics"));
  try {
    const result = await melody.music.lyric(song);
    if (token !== playToken) return;
    lyricLines = mergeTranslation(parseLRC(result.lyric), result.translation);
    if (!lyricLines.length && result.lyric?.trim()) {
      // Unsynchronized lyrics: show as static text.
      renderLyrics(undefined, result.lyric.split(/\r?\n/));
      return;
    }
    renderLyrics(t("noLyrics"));
  } catch {
    if (token === playToken) renderLyrics(t("lyricsFailed"));
  }
}

function renderLyrics(emptyText?: string, staticLines?: string[]): void {
  lyricsLines.replaceChildren();
  if (staticLines) {
    lyricsLines.append(
      ...staticLines.map((line) =>
        el("div", { className: "lyric-line", textContent: line || " " }),
      ),
    );
    return;
  }
  if (!lyricLines.length) {
    lyricsLines.append(
      el("div", {
        className: "lyrics-empty",
        textContent: emptyText ?? t("noLyrics"),
      }),
    );
    return;
  }
  lyricLines.forEach((line, i) => {
    const node = el("div", {
      className: "lyric-line",
      textContent: line.text || "♪",
    });
    if (line.translation)
      node.append(
        el("span", { className: "tr", textContent: line.translation }),
      );
    node.dataset.index = String(i);
    node.addEventListener("click", () => {
      audio.currentTime = line.time;
      if (audio.paused) void audio.play();
    });
    lyricsLines.append(node);
  });
  updateActiveLyric(true);
}

function updateActiveLyric(force = false): void {
  if (!lyricLines.length) return;
  const index = activeLineIndex(lyricLines, audio.currentTime);
  if (index === activeLyric && !force) return;
  lyricsLines.querySelector(".lyric-line.active")?.classList.remove("active");
  activeLyric = index;
  const line = lyricLines[index];
  const node = lyricsLines.querySelector<HTMLElement>(
    `.lyric-line[data-index="${index}"]`,
  );
  node?.classList.add("active");
  if (!lyricsPanel.hidden)
    node?.scrollIntoView({
      block: "center",
      behavior: force ? "auto" : "smooth",
    });
  if (current)
    $("np-sub").textContent = line?.text ? line.text : current.artist;
}

function toggleLyrics(show = lyricsPanel.hidden === true): void {
  lyricsPanel.hidden = !show;
  $("lyrics-toggle").classList.toggle("active", show);
  if (show) updateActiveLyric(true);
}

$("lyrics-toggle").addEventListener("click", () => toggleLyrics());
$("np-cover-button").addEventListener("click", () => toggleLyrics());
$("lyrics-close").addEventListener("click", () => toggleLyrics(false));

// MARK: keyboard

document.addEventListener("keydown", (event) => {
  const target = event.target as HTMLElement;
  const typing =
    target.closest("input, textarea, select") &&
    !(target instanceof HTMLInputElement && target.type === "range");
  if (event.key === "Escape") {
    hideMenu();
    if (!lyricsPanel.hidden) toggleLyrics(false);
    return;
  }
  if (typing || document.querySelector("dialog[open]")) return;
  if (event.code === "Space") {
    event.preventDefault();
    togglePlay();
  } else if (event.ctrlKey && event.key === "ArrowRight") {
    next();
  } else if (event.ctrlKey && event.key === "ArrowLeft") {
    previous();
  } else if (event.key === "Enter" && selectedKey) {
    const index = listSongs.findIndex((s) => s.key === selectedKey);
    if (index >= 0) playList(listSongs, index);
  }
});

// MARK: startup

async function start(): Promise<void> {
  renderIcons(document);
  [settings, providers] = await Promise.all([
    melody.settings.get(),
    melody.providers(),
  ]);
  search.provider = providers.some((p) => p.id === settings.searchProvider)
    ? settings.searchProvider
    : providers[0].id;
  audio.volume = settings.volume;
  volumeBeforeMute = settings.volume || 0.8;
  volume.value = String(Math.round(settings.volume * 100));
  renderMuteButton();
  $<HTMLSelectElement>("quality").value = settings.quality;
  $<HTMLSelectElement>("theme").value = settings.theme;
  $<HTMLSelectElement>("language").value = settings.language;
  applyTheme(settings.theme);
  applyLanguage(settings.language);
  renderRepeat();
  renderProviderSections();
  await loadLocalPlaylists();
  const folders = await melody.local.folders();
  if (folders.length) {
    await showLocal();
    // Pick up files added since the last launch.
    melody.local
      .rescan()
      .then((songs) => {
        if (view.kind === "local") void showLocal(songs);
      })
      .catch(() => undefined);
  } else {
    showSearch();
  }
  for (const p of providers)
    if (p.account.loggedIn) void loadProviderPlaylists(p.id);
  // Saved profiles (nickname/avatar) may be refreshed by the main process shortly after launch.
  setTimeout(() => void refreshProviders(), 3000);
}

void start();
