<p align="center">
  <img src="desktop/resources/icon-512.png" alt="MyTrading" width="110" />
</p>

<h1 align="center">MyTrading</h1>

<p align="center">
  <strong>A self-hosted trading terminal in one HTML file.</strong><br />
  Price action, multi-timeframe MACD + RSI, a regime radar and RSI divergence on one screen —
  live in your browser, with no account, no wallet and no backend.
</p>

<p align="center">
  <img src="assets/img/og-card.jpg" alt="MyTrading — price action, MTF MACD, regime radar and RSI divergence" width="100%" />
</p>

MyTrading is a free, self-hosted trading terminal: four chart panes sharing one time
axis and one crosshair, a watchlist rail, drawing tools, 23 skins and 11 languages, all
inside a single self-contained web page. Put it on your own website and it works — no
server, no database, no API key for crypto, nothing to install.

> **No wallet. No email. No login. No phishing.**
> MyTrading never asks you to connect a crypto wallet, sign a transaction, enter a
> seed phrase or private key, create an account or give an email address. It never opens
> a fake login page, never asks for exchange or brokerage credentials, and contains no
> referral or "giveaway" links. It is one readable HTML file, written by Claude
> (Anthropic's AI coding agent) together with the project's author. See
> [Is it safe?](#is-it-safe) for the complete list of what it contacts on the network.

---

## Put it on your own website

**You only need one file: [`MyTrading.html`](MyTrading.html).** It is the whole
app — styles, chart library, every module, the guide and all language packs are inlined.

1. **Download** `MyTrading.html` (or the whole repository, if you want to edit it).
2. **Upload it** to your web space with FTP, cPanel File Manager, or whatever you normally
   use, and rename it `index.html` — for example into a folder `yoursite.com/charts/` or
   its own subdomain.
3. **Open it.** That is the whole deployment.

Optional extras:

- `assets/img/og-card.jpg` — put the folder next to your `index.html` if you want link
  previews when someone shares the URL.
- Serve it over **HTTPS**: the live exchange WebSockets use `wss://`, which browsers allow
  from a secure page. (Localhost and `file://` are treated as secure too.)
- Any static host works: plain Apache/nginx, shared hosting, Netlify, Cloudflare Pages,
  Vercel, GitHub Pages. All paths inside are relative, so a subfolder install works.

**Or just run it from your computer.** Double-click `MyTrading.html` and it opens in
Chrome, Edge, Firefox or Safari and fetches live market data straight from the exchange.
Nothing loads from disk or a CDN.

A demo is running at [mytrading.nikkoid.com](https://mytrading.nikkoid.com) if you
want to look before you upload.

---

## What is inside

![MyTrading — four panels and the watchlist](assets/img/guide-overview.jpg)

| # | Panel | What it shows |
| --- | --- | --- |
| 1 | **Price action** | Candles and volume, EMA 20/50/100/200, SuperTrend, VWAP, right-docked volume profile, trade-result boxes, MTF threshold dots, buy/sell labels, drawing tools |
| 2 | **MTF MACD + RSI** | Per-timeframe histogram colours mixed into one line (1H / 1D / 1W), MACD and signal normalised to ±100, histogram EMA, range oscillator, multi-timeframe matrix strip, threshold signals |
| 3 | **Regime radar** | ADX / DMI (Wilder), Choppiness Index, Kaufman Efficiency Ratio and TTM Squeeze on one 0–100 axis, with a regime wash, squeeze dots and a header badge |
| 4 | **RSI divergence** | RSI with zones and bands, smoothed RSI, stochastic RSI, plus divergences drawn three ways: trendline on the RSI, projection on the price pane, and boxes / Bullish-Bearish markers |

Every boundary is draggable; panels 2–4 fold to their header and suspend their maths while
folded. The panes are aligned to the pixel: every series is padded to hold the same bars,
and the oscillator axes are pinned to the price pane's width so a bar sits in the same
column everywhere.

**Price pane overlays**

- **SuperTrend** (ATR 22 × 3 by default) — trailing stop, Buy/Sell flips, state fill from
  the stop to the side price trades on, fixed green/red colours, blinking labels (off
  under `prefers-reduced-motion`), and a live `ST price ▼` header chip.
- **VWAP** — session (UTC day) or weekly reset, drawn for the last 250 bars, teal while
  its five-bar slope is up and amber while it is down.
- **Volume profile** — a horizontal histogram docked right, rebuilt from the bars on
  screen, split into buy/sell volume, value area (70% default) and a POC line.
- **Momentum Volume** — EMAs, the compression range box and buy/sell labels.
- **Trade boxes and threshold dots** — result regions labelled with a percentage, and
  buy/sell thresholds as dots on two rails along the top edge of the price pane.
- **Drawings** — cursor, trend line, horizontal, vertical, rectangle and measure tool;
  anchored to bar time and price (not pixels), stored per symbol and timeframe, with
  undo/redo, copy/paste, hide and Shift-constrained drags.

**Focus mode** (`F`) hides every overlay and drawing on the price pane without touching
your Settings — press again to restore everything.

**The watchlist** is fully editable: add any pair, ticker, commodity or FX pair; drag to
reorder; pin to the top of its group; click a row to load all charts. It starts with
ten markets and nineteen coins — VIXY, TSLA, SPY, UUP, DIA, BNO, USO, SLV, GOLD,
EUR/USD and BTC, ETH, SOL, HYPE, PEPE, MINA, PUMP, UNI, SUI, CFX, ASTER, DOGE, INJ, AAVE,
FLOKI, RUNE, RENDER, BONK and ZEC (all `/USDT`).

**Profiles** let several people share one browser with no accounts: the profile chip
beside the language picker creates, renames, deletes and switches profiles, and each one
keeps its own watchlist, settings, layout, drawings, language, skin and Twelve Data key.
The profile id lives in a small cookie (`nv_profile`); the data lives in `localStorage`
under `nv.u.<id>.*`. Nothing is sent to a server.

**Settings, skins, languages**

- **Settings** (`S`) — every indicator input, grouped per panel; the gear in a panel
  header opens only that panel's group.
- **23 skins** — Nikkoid Blue (default), Nikkoid Bright, 8-Bit Game, Matrix, Mac, Unix,
  Windows, USA, 13 Nikkomander palettes, Nord, Dracula and Amber; a sun/moon button flips
  brightness.
- **11 languages** — English, Français, Español, Deutsch, Português, Русский, 中文, 日本語,
  हिन्दी, ไทย and العربية (right-to-left).
- **Interface scale** — `− 100% +` in the top bar (80%–200%, starts at 125% on 4K
  displays), `Ctrl`/`Cmd` `+` `−` `0`.
- **User guide** (`G`) — 26 sections translated into all 11 languages.
- **Seven timeframes** — 1m, 5m, 15m, 1h, 4h, 1d and 1w, on keys `1`–`7`.
- **Battery-friendly live rendering** — a hidden tab paints nothing and spends no data
  credit; visible tabs update the forming bar in place.

| Settings | On a phone |
| --- | --- |
| <img src="assets/img/guide-settings.jpg" alt="Indicator settings dialog" width="100%" /> | <img src="assets/img/guide-mobile.jpg" alt="MyTrading on a narrow screen" width="100%" /> |
| Every indicator input, grouped per panel. | The price pane stays readable on a narrow screen; panels fold to headers. |

### Keyboard shortcuts

| Key | Action |
| --- | --- |
| `/` | symbol search |
| `S` | indicator settings |
| `G` | user guide |
| `F` | focus mode — candles only, every overlay hidden |
| `1`–`7` | 1m, 5m, 15m, 1h, 4h, 1d, 1w |
| `Ctrl` `+` / `−` / `0` | interface size up / down / reset |
| `Alt` `2` / `3` / `4` | fold or unfold panel 2 / 3 / 4 |
| `Alt` `X` | cursor / select |
| `Alt` `T` / `H` / `V` / `R` | trend line, horizontal, vertical, rectangle |
| `Alt` `M` | measure (Δ price, %, bars, time) |
| `Ctrl` `Z` / `Ctrl` `Shift` `Z` | undo / redo a drawing |
| `Shift` + drag | constrain a line to horizontal / vertical |
| `Ctrl` `C` / `Ctrl` `V` | copy / paste the selected drawing |
| `Del` | delete the selected drawing |
| `H` | hide or show all drawings |
| `↑` `↓` `Enter` | navigate the symbol dialog |
| `Esc` | cancel tool / selection, or close dialogs |
| `?` | shortcut sheet |

---

## Data feeds

**Crypto is live, tick by tick.** The browser connects straight to the exchange's public
WebSocket — no backend, no proxy, no API key. Binance is the default, Bybit and OKX are in
the top-right dropdown, and the loader falls through to the others if a venue is
unavailable in your region. Every trade updates the forming candle and header price
immediately; every indicator is recomputed when a candle closes. A symbol loads
**3 000 bars by default** (200–20 000 in Settings, paginated from the venue) and opens on
the last 300 bars.

**Stocks, commodities and FX** come from Twelve Data's free tier: delayed (typically
1–15 minutes), capped at 8 credits per minute and 800 a day, one credit per symbol. A
built-in free key lives in `assets/js/feed.js` (`TD_DEFAULT_KEY`) and a key entered in
Settings overrides it. Because the free plan does not serve the cash indices, they are
tracked through the ETFs it does quote — SPY, QQQ, DIA, UUP, SLV, USO, BNO — and the row
is labelled with that ticker (`SPX` typed in the picker opens `SPY`). `GOLD` maps to
`XAU/USD`, and the FX majors work directly. A list longer than eight symbols refreshes in
rotation, and each row keeps its last known price until its turn comes round.

---

## Standalone desktop app (Windows)

MyTrading can also be a normal desktop program: an Electron window showing the same
page — same terminal, same data feeds, its own taskbar icon, remembered window size, and
it reloads itself if the window ever crashes. You build it on your own PC from the files in
this repository with `buildwin.ps1`.

### 1. Install the prerequisite: Node.js (once)

`buildwin.ps1` needs **Node.js 18 or newer**. Nothing else has to be installed.

1. Open **https://nodejs.org** in your browser.
2. Click the green button for the **LTS** release — it downloads the Windows installer
   (`node-vXX.X.X-x64.msi`).
3. Run the downloaded file: **Next → Next → Finish**. Leave *Add to PATH* ticked (it is on
   by default).
4. Close any PowerShell window you already had open. Open a new one in the MyTrading
   folder (in Explorer: Shift + right-click in the folder → *Open PowerShell window here*)
   and check it works:

   ```powershell
   node --version
   ```

   It should print `v18.` or higher, for example `v22.14.0`.

If PowerShell refuses to run scripts (*running scripts is disabled on this system*), start
the script through PowerShell itself:

```powershell
powershell -ExecutionPolicy Bypass -File .\buildwin.ps1
```

### 2. Build the app and put the binaries in `Binaries\`

```powershell
.\buildwin.ps1
```

The script finds Node.js and npm, installs the packaging tools (electron and
electron-builder, about 400 MB into `node_modules\`, first run only — needs internet),
rebuilds `MyTrading.html`, packages the desktop app, then **empties `Binaries\` and
copies the built executables into it** and checks every copy.

When it finishes, `Binaries\` holds the installers:

```
Binaries\MyTrading-<version>-win-x64-setup.exe    installer: Start menu + Desktop shortcut, per user
Binaries\MyTrading-<version>-win-portable.exe     single .exe, runs without installing
```

Double-click either one. The installers are unsigned, so Windows SmartScreen may warn on
first run: *More info → Run anyway*. `Binaries\` is build output — it is not part of the
repository.

**The desktop widget.** The installer also adds a **MyTrading Widget** shortcut to the
Desktop and the Start menu — the same terminal in a small, always-on-top window (its
narrow-screen layout). The widget shares the watchlist, settings, language and drawings
with the main window. Inside the app, **File → Open desktop widget** opens it too; from
the source tree, `npm run widget` starts it directly.

### On macOS or Linux

In the same folder, with Node.js installed:

```bash
npm install
npm run dist:mac      # on macOS
npm run dist:linux    # on Linux
```

Those write their output to `dist-desktop\` instead of `Binaries\`. A macOS `.dmg` can
only be built on a Mac.

---

## Is it safe?

MyTrading is a **charting tool only**. It is built so that "is this a scam?" has a
short, checkable answer: read the source.

- **No wallet.** It never asks you to connect MetaMask, WalletConnect, Phantom or any
  other wallet; never displays a wallet address, deposit button, balance or "claim"
  button; never asks for a seed phrase or private key; never signs or sends a
  transaction. There is no token, no airdrop, no mint and no payment flow of any kind.
- **No email, no login, no account.** There is no sign-up form, no password, no session
  and no user database. Your watchlist, settings, drawings, language and profile live in
  your own browser; the only cookie is `nv_profile`, which holds a random profile id.
- **No phishing.** The app does not redirect to login pages, does not open pop-ups, and
  contains no referral, affiliate or "connect your wallet to continue" prompts. It never
  asks for exchange or broker trading credentials — the only optional key field is a
  Twelve Data market-data key in Settings, stored only in your browser.
- **No hidden calls.** The complete list of outbound network requests the page makes:
  - **public market data** — WebSockets and REST to `stream.binance.com` / `api.binance.com`,
    `stream.bybit.com` / `api.bybit.com`, `ws.okx.com` / `www.okx.com`, and
    `api.twelvedata.com` for stocks, FX and commodities (with the built-in demo key, or
    your own key if you enter one in Settings);
  - **the visit counter** — one request per browser per day to the free public counter
    `abacus.jasoncameron.dev` (increments a number, sends no personal data, skipped once
    counted today). To remove it, set `VISIT_ENDPOINT` to `''` in `assets/js/store.js` or
    delete the endpoint constant in `MyTrading.html`;
  - **the shared apps menu** — `https://nikkoid.com/apps.js` renders the "Our Apps"
    dropdown; if it fails to load the element stays hidden. To remove it, delete the
    `<nikkoid-apps>` element and that `<script>` tag from the HTML file.
  That is all. No analytics, no ads, no fingerprinting, no account server.
- **Written by Claude.** The HTML page and every module inside it were written by
  Claude, Anthropic's AI coding agent, working with the project's author. It is published
  openly so anyone can inspect it and see exactly what every line does.

**Not financial advice.** Spot crypto and delayed stock/commodity/FX data only; no order
placement, no positions, no broker connection.

---

## What is in the repository

```
MyTrading.html          the single-file app — download and upload this one
index.html                  the same page as a multi-file shell (use with a static server)
assets/css/                 app.css (layout/theme) and skins.css (23 skins)
assets/js/                  app, panels, indicators, feed, drawings, i18n, vendor chart library
assets/img/                 guide figures and the link-preview card (og-card.jpg)
desktop/                    Electron desktop wrapper (the standalone app's window)
buildwin.ps1                builds the standalone Windows app; binaries are copied to Binaries/
build/                      bundler and figure scripts
tests/                      automated checks
```

**License:** MIT (see [LICENSE](LICENSE)), © 2026 Nikko / Nikkoid. The chart library is
Lightweight Charts 4.2.3, Apache 2.0, vendored in `assets/js/vendor/`. Market data
belongs to the exchanges and Twelve Data; their terms apply.

---

## Disclaimer

MyTrading is charting software, provided as-is with no warranty. It places no orders
and connects to no broker. Nothing on this page or in the app is financial advice.
