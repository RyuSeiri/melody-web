import { MelodyBoot } from "./melody-boot";

/** Static player markup; `src/client/engine.ts` binds behavior to these element IDs. */
export default function Home() {
  return (
    <>
      <div id="app">
        <aside id="sidebar">
          <div className="brand">Melody</div>
          <nav className="nav">
            <button className="nav-item" data-view="search">
              <i data-lucide="search"></i>
              <span data-i18n="search">Search</span>
            </button>
            <button className="nav-item" data-view="local">
              <i data-lucide="library-big"></i>
              <span data-i18n="localMusic">Local music</span>
            </button>
          </nav>

          <div id="provider-sections"></div>

          <div className="section-title">
            <span data-i18n="myPlaylists">My playlists</span>
            <button
              id="new-playlist"
              className="icon-button"
              data-i18n-title="newPlaylist"
              title="New playlist"
            >
              <i data-lucide="plus"></i>
            </button>
          </div>
          <div id="local-playlists" className="playlist-nav"></div>

          <div className="theme-picker">
            <div className="theme-picker-label">
              <i data-lucide="palette"></i>
              <span data-i18n="appearance">Appearance</span>
            </div>
            <select
              id="theme"
              data-i18n-title="appearance"
              title="Appearance"
              defaultValue="dark"
            >
              <option value="system" data-i18n="followSystem">
                System
              </option>
              <option value="dark" data-i18n="dark">
                Dark
              </option>
              <option value="light" data-i18n="light">
                Light
              </option>
              <option value="ocean" data-i18n="ocean">
                Ocean
              </option>
              <option value="forest" data-i18n="forest">
                Forest
              </option>
            </select>
          </div>
          <div className="theme-picker">
            <div className="theme-picker-label">
              <i data-lucide="languages"></i>
              <span data-i18n="language">Language</span>
            </div>
            <select id="language" defaultValue="en">
              <option value="zh-CN">简体中文</option>
              <option value="en">English</option>
              <option value="ja">日本語</option>
            </select>
          </div>
        </aside>

        <main id="content">
          <header id="view-header">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img id="view-cover" className="view-cover" alt="" hidden />
            <div className="view-meta">
              <h1 id="view-title"></h1>
              <div id="view-subtitle" className="muted"></div>
              <div id="view-actions" className="actions"></div>
            </div>
          </header>
          <div id="search-tabs" className="tabs search-tabs" hidden></div>
          <form id="search-form" className="search-form" hidden>
            <input
              id="search-input"
              type="search"
              data-i18n-placeholder="searchPlaceholder"
              placeholder="Search songs or artists"
              autoComplete="off"
            />
            <button type="submit" className="primary action-button">
              <i data-lucide="search"></i>
              <span data-i18n="search">Search</span>
            </button>
          </form>
          <div id="song-list" className="song-list" tabIndex={0}></div>
          <div id="list-footer" className="list-footer"></div>
        </main>
      </div>

      <section id="lyrics-panel" hidden>
        <div id="lyrics-backdrop" className="lyrics-backdrop"></div>
        <button
          id="lyrics-close"
          className="icon-button lyrics-close"
          data-i18n-title="closeLyrics"
          title="Close lyrics"
        >
          <i data-lucide="chevron-down"></i>
        </button>
        <div className="lyrics-layout">
          <div className="lyrics-art">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img id="lyrics-cover" alt="" />
            <div id="lyrics-title" className="lyrics-title"></div>
            <div id="lyrics-artist" className="muted"></div>
          </div>
          <div id="lyrics-lines" className="lyrics-lines"></div>
        </div>
      </section>

      <footer id="player">
        <div className="now-playing">
          <button
            id="np-cover-button"
            className="np-cover-button"
            data-i18n-title="lyrics"
            title="Lyrics"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img id="np-cover" alt="" />
          </button>
          <div className="np-text">
            <div id="np-title" className="np-title" data-i18n="notPlaying">
              Not playing
            </div>
            <div id="np-sub" className="np-sub muted"></div>
          </div>
        </div>
        <div className="transport">
          <div className="buttons">
            <button
              id="repeat"
              className="icon-button"
              data-i18n-title="repeatAll"
              title="Repeat all"
            >
              <i data-lucide="repeat-2"></i>
            </button>
            <button
              id="prev"
              className="icon-button"
              data-i18n-title="previous"
              title="Previous (Ctrl+←)"
            >
              <i data-lucide="skip-back"></i>
            </button>
            <button
              id="play"
              className="play-button"
              data-i18n-title="playPause"
              title="Play/pause (Space)"
            >
              <i data-lucide="play"></i>
            </button>
            <button
              id="next"
              className="icon-button"
              data-i18n-title="next"
              title="Next (Ctrl+→)"
            >
              <i data-lucide="skip-forward"></i>
            </button>
            <button
              id="lyrics-toggle"
              className="icon-button"
              data-i18n-title="lyrics"
              title="Lyrics"
            >
              <i data-lucide="mic-vocal"></i>
            </button>
          </div>
          <div className="progress">
            <span id="time-current" className="time">
              0:00
            </span>
            <input id="seek" type="range" min="0" max="1000" defaultValue="0" />
            <span id="time-total" className="time">
              0:00
            </span>
          </div>
        </div>
        <div className="extras">
          <select
            id="quality"
            data-i18n-title="onlineQuality"
            title="Online quality"
            defaultValue="exhigh"
          >
            <option value="standard" data-i18n="qualityStandard">
              Standard
            </option>
            <option value="exhigh" data-i18n="qualityHigh">
              High
            </option>
            <option value="lossless" data-i18n="qualityLossless">
              Lossless
            </option>
          </select>
          <button
            id="mute"
            className="icon-button volume-button"
            data-i18n-title="mute"
            title="Mute"
          >
            <i data-lucide="volume-2"></i>
          </button>
          <input id="volume" type="range" min="0" max="100" defaultValue="80" />
        </div>
      </footer>

      <dialog id="login-dialog">
        <h2 id="login-title" data-i18n="login">
          Login
        </h2>
        <div className="tabs" id="login-tabs">
          <button className="tab active" data-tab="qr" data-i18n="qrLogin">
            QR login
          </button>
          <button className="tab" data-tab="cookie" data-i18n="cookieLogin">
            Cookie login
          </button>
        </div>
        <div className="tab-panel" data-panel="qr">
          <div id="qq-login-methods" className="tabs login-methods" hidden>
            <button className="tab active" data-login-method="qq">
              QQ
            </button>
            <button className="tab" data-login-method="wechat">
              WeChat
            </button>
          </div>
          <div className="qr-box">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img id="qr-image" data-i18n-alt="qrCode" alt="QR code" />
          </div>
          <div id="qr-status" className="muted" data-i18n="gettingQRCode">
            Getting QR code…
          </div>
          <a
            id="qr-open"
            className="qr-open"
            target="_blank"
            rel="noopener noreferrer"
            data-i18n="openAuthorizePage"
            hidden
          >
            Open the sign-in page
          </a>
          <button id="qr-refresh" data-i18n="refreshQRCode" hidden>
            Refresh QR code
          </button>
        </div>
        <div className="tab-panel" data-panel="cookie" hidden>
          <p id="cookie-hint" className="muted small"></p>
          <textarea
            id="cookie-input"
            rows={5}
            placeholder="name=value; name2=value2; ..."
          ></textarea>
          <button id="cookie-submit" className="primary" data-i18n="login">
            Login
          </button>
        </div>
        <div className="dialog-actions">
          <button id="login-close" data-i18n="close">
            Close
          </button>
        </div>
      </dialog>

      <dialog id="prompt-dialog">
        <form method="dialog">
          <h2 id="prompt-title"></h2>
          <input id="prompt-input" type="text" maxLength={60} />
          <div className="dialog-actions">
            <button value="cancel" formNoValidate data-i18n="cancel">
              Cancel
            </button>
            <button value="ok" className="primary" data-i18n="confirm">
              OK
            </button>
          </div>
        </form>
      </dialog>

      <div id="menu" className="context-menu" hidden></div>
      <div id="toast" className="toast" hidden></div>
      <audio id="audio" preload="auto"></audio>
      <MelodyBoot />
    </>
  );
}
