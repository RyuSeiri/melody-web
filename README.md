# Melody for Web

[简体中文](./README_ZH.md)

Melody for Web is the browser edition of [Melody for Windows](https://github.com/RyuSeiri/melody), built with Next.js and TypeScript. It offers the same player UI, online music services, and local playlists, with your local music files staying in the browser.

## Features

- **Local music**: Pick music folders in the browser. Subfolders are scanned recursively, and metadata, embedded cover art, `cover.jpg`/`folder.jpg`, and `.lrc` or embedded lyrics are read on your device. Files are never uploaded.
- **Online music**: NetEase Cloud Music, QQ Music, Kugou Music, Bodian Music, Spotify, Apple Music, YouTube Music, and Deezer (with the same limitations as the desktop client).
- **Account login**: QR login (QQ or WeChat for QQ Music), browser-cookie import for NetEase and QQ Music, and web OAuth for Spotify, YouTube Music, and Deezer.
- **Search, online playlists, local playlists, lyrics, playback controls, themes, and localization**: Same as the desktop client.
- **Media keys**: Supported through the browser Media Session API.

## How it works

| Layer | Description |
| --- | --- |
| Browser UI | Next.js page with the DOM player engine from the desktop renderer |
| `/api/rpc` | Replaces Electron IPC: search, playback URLs, lyrics, login, playlists, and settings |
| `/api/stream` | Signed, expiring media proxy for QQ Music (needs a `Referer`) and plain-HTTP audio (avoids mixed-content blocking) |
| `/api/oauth/callback` | OAuth redirect target that replaces the desktop loopback server |
| Local library | File System Access API with IndexedDB caching; falls back to a folder upload picker in browsers without it |

Each browser gets an anonymous session cookie. Settings, playlists, and online accounts are stored on the server per session, and account credentials are encrypted with AES-256-GCM.

## Requirements

- Node.js 20.9 or later
- npm

Local folders persist across reloads in Chromium-based browsers (Chrome and Edge). Other browsers can add folders, but those folders must be added again after a reload.

## Development

```powershell
npm install
npm run dev      # http://localhost:3000
```

Common commands:

```powershell
npm run build    # Production build
npm start        # Serve the production build
npm run lint     # ESLint
```

If PowerShell blocks `npm.ps1`, use `npm.cmd` instead.

## Configuration

Set these as environment variables (for example, in `.env.local`). Never commit secrets.

| Variable | Description |
| --- | --- |
| `MELODY_SECRET` | Key for encrypting accounts and signing stream URLs. **Required in production.** If it is not set, a random key is generated in the data folder. |
| `MELODY_DATA_DIR` | Server data folder (default: `.data`) |
| `MELODY_PUBLIC_URL` | Public origin such as `https://melody.example.com`. Set this behind a reverse proxy so OAuth callbacks use the correct URL. |
| `SPOTIFY_CLIENT_ID` | Spotify OAuth (PKCE) |
| `YOUTUBE_API_KEY`, `YOUTUBE_OAUTH_CLIENT_ID`, `YOUTUBE_OAUTH_CLIENT_SECRET` | YouTube Music search and Google OAuth |
| `DEEZER_APP_ID`, `DEEZER_APP_SECRET` | Deezer OAuth |
| `APPLE_MUSIC_DEVELOPER_TOKEN`, `APPLE_MUSIC_USER_TOKEN`, `APPLE_MUSIC_STOREFRONT` | Apple Music catalog and library |

Register this redirect URL with Spotify, Google, and Deezer:

```text
<your site origin>/api/oauth/callback
```

For example, use `http://localhost:3000/api/oauth/callback` during development.

## Deployment notes

- Run Melody as a single long-lived Node.js server (`npm start`, Docker, or a VM). Login state for QR and OAuth logins is kept in memory and on the local disk, so serverless or multi-instance deployments need sticky sessions and a shared `MELODY_DATA_DIR`.
- Serve the site over HTTPS. The File System Access API requires a secure context, though `localhost` also works.
- Some providers restrict requests from outside mainland China, and those restrictions depend on where the server runs.

## Online playback limitations

Online playback has the same limitations as the desktop client. Some tracks need a login or a paid membership, Spotify and Deezer only play official previews, Apple Music and YouTube Music do not stream full tracks, and Amazon Music is invitation-only. Melody does not bypass DRM, membership protection, or platform safeguards.

## Project structure

| Path | Description |
| --- | --- |
| `src/app/page.tsx` | Player markup |
| `src/app/melody-boot.tsx` | Starts the client engine after hydration |
| `src/app/api/` | RPC, media stream proxy, and OAuth callback route handlers |
| `src/client/engine.ts` | Player UI logic (ported from the desktop renderer) |
| `src/client/api.ts` | Browser implementation of the Melody API |
| `src/client/local-library.ts` | In-browser local music library |
| `src/server/` | Sessions, encrypted store, RPC dispatcher, stream signing, and request context |
| `src/server/providers/`, `src/server/qq/` | Music service integrations (shared with the desktop client) |
| `src/shared/` | Shared types and LRC parsing |

## License

GPL-3.0-only
