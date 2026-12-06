# Melody for Web

[English](./README.md)

Melody for Web 是 [Melody for Windows](https://github.com/RyuSeiri/melody) 的浏览器版本，使用 Next.js 和 TypeScript 构建。它与桌面客户端使用相同的播放器界面、在线音乐服务和歌单功能，本地音乐文件只在浏览器中读取。

## 功能

- **本地音乐**：在浏览器中选择音乐文件夹并递归扫描子文件夹。元数据、内嵌封面、`cover.jpg`/`folder.jpg`、`.lrc` 和内嵌歌词都在本机读取，文件不会上传。
- **在线音乐**：支持网易云音乐、QQ 音乐、酷狗音乐、波点音乐、Spotify、Apple Music、YouTube Music 和 Deezer，限制与桌面客户端相同。
- **账号登录**：支持扫码登录（QQ 音乐可选 QQ 或微信）。网易云音乐和 QQ 音乐可导入浏览器 Cookie，Spotify、YouTube Music 和 Deezer 使用网页 OAuth。
- **搜索、在线歌单、本地歌单、歌词、播放控制、主题和多语言**：与桌面客户端相同。
- **媒体键**：通过浏览器 Media Session API 支持。

## 工作原理

| 层 | 说明 |
| --- | --- |
| 浏览器界面 | 使用桌面渲染进程播放器引擎的 Next.js 页面 |
| `/api/rpc` | 替代 Electron IPC，负责搜索、播放地址、歌词、登录、歌单和设置 |
| `/api/stream` | 带签名和有效期的音频代理，用于需要 `Referer` 的 QQ 音乐和 HTTP 音频，以避免混合内容拦截 |
| `/api/oauth/callback` | OAuth 回调地址，替代桌面端的本地回环服务 |
| 本地音乐库 | 使用 File System Access API 并缓存到 IndexedDB；不支持该 API 的浏览器改用文件夹上传选择器 |

每个浏览器都会获得一个匿名会话 Cookie。设置、歌单和在线账号按会话保存在服务端，账号凭据使用 AES-256-GCM 加密。

## 环境要求

- Node.js 20.9 或更高版本
- npm

在 Chromium 内核浏览器（Chrome、Edge）中，添加的本地文件夹在刷新后仍会保留。在其他浏览器中，刷新后需要重新添加文件夹。

## 开发

```powershell
npm install
npm run dev      # http://localhost:3000
```

常用命令：

```powershell
npm run build    # 生产构建
npm start        # 运行生产构建
npm run lint     # ESLint
```

如果 PowerShell 阻止运行 `npm.ps1`，请改用 `npm.cmd`。

## 配置

使用环境变量配置，例如写入 `.env.local`。请勿提交密钥。

| 变量 | 说明 |
| --- | --- |
| `MELODY_SECRET` | 用于加密账号和签名音频地址的密钥。**生产环境必须设置。** 未设置时，会在数据目录中自动生成随机密钥。 |
| `MELODY_DATA_DIR` | 服务端数据目录（默认 `.data`） |
| `MELODY_PUBLIC_URL` | 站点公开地址，例如 `https://melody.example.com`。部署在反向代理后时需要设置，确保 OAuth 回调地址正确。 |
| `SPOTIFY_CLIENT_ID` | Spotify OAuth（PKCE） |
| `YOUTUBE_API_KEY`、`YOUTUBE_OAUTH_CLIENT_ID`、`YOUTUBE_OAUTH_CLIENT_SECRET` | YouTube Music 搜索与 Google OAuth |
| `DEEZER_APP_ID`、`DEEZER_APP_SECRET` | Deezer OAuth |
| `APPLE_MUSIC_DEVELOPER_TOKEN`、`APPLE_MUSIC_USER_TOKEN`、`APPLE_MUSIC_STOREFRONT` | Apple Music 曲库与个人资料库 |

请在 Spotify、Google 和 Deezer 的开发者后台注册以下回调地址：

```text
<站点地址>/api/oauth/callback
```

开发时可以使用 `http://localhost:3000/api/oauth/callback`。

## 部署说明

- 请将 Melody 作为单个常驻 Node.js 服务运行，例如使用 `npm start`、Docker 或虚拟机。扫码和 OAuth 登录状态保存在内存和本地磁盘中，因此 Serverless 或多实例部署需要会话粘滞和共享的 `MELODY_DATA_DIR`。
- 请通过 HTTPS 提供服务。File System Access API 要求安全上下文，`localhost` 也可以使用。
- 部分平台会限制中国大陆以外的请求，是否受限取决于服务器所在位置。

## 在线播放限制

在线播放限制与桌面客户端相同。部分歌曲需要登录或付费会员；Spotify 和 Deezer 只能播放官方试听片段；Apple Music 和 YouTube Music 不提供完整音频流；Amazon Music 仅限受邀开发者使用。Melody 不会绕过 DRM、会员保护或平台安全机制。

## 项目结构

| 路径 | 说明 |
| --- | --- |
| `src/app/page.tsx` | 播放器页面结构 |
| `src/app/melody-boot.tsx` | 在页面完成水合后启动客户端引擎 |
| `src/app/api/` | RPC、音频代理和 OAuth 回调路由 |
| `src/client/engine.ts` | 播放器界面逻辑，移植自桌面渲染进程 |
| `src/client/api.ts` | Melody API 的浏览器实现 |
| `src/client/local-library.ts` | 浏览器内的本地音乐库 |
| `src/server/` | 会话、加密存储、RPC 分发、音频地址签名和请求上下文 |
| `src/server/providers/`、`src/server/qq/` | 音乐平台集成，与桌面客户端共用 |
| `src/shared/` | 共享类型与 LRC 解析 |

## 许可证

GPL-3.0-only
