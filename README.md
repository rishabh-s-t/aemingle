# Ripple

Capture any web page in your browser and build it in After Effects: named layers, colour-coded null rig, 4x images, live text and starter presets.

## Install

1. Download **[Ripple.dmg](https://github.com/rishabh-s-t/aemingle/releases/latest/download/Ripple.dmg)**, open it and drag Ripple to Applications.
2. Open Ripple. The first time, macOS says it can't verify the app: open **System Settings › Privacy & Security**, scroll down and click **Open Anyway** (on older macOS: right-click Ripple › Open). You only do this once.
3. Ripple's setup screen connects After Effects and the browser extension. Each step turns green on its own.

After that Ripple lives in the menu bar, starts at login and updates itself.

## Use

- On any website, click **Ripple Capture** in your browser (whole page, visible screen, pick an element, or a custom size).
- The page opens in Ripple, already tagged. Adjust tags if you like.
- **Build Entire Comp** builds it in After Effects and brings After Effects forward. The other buttons update parts of an existing comp without touching your keyframes.

## How it's built

- `electron/`: the Mac app (menu bar, window, setup, self-update)
- `src/`: capture server, exporter and renderer (Electron's own Chromium)
- `app/`: the layers panel and setup screen
- `ae/`: the After Effects engine (`RippleAE.jsx`) and its startup loader
- `extension/`: the Ripple Capture browser extension

Every push to `main` builds a new release on GitHub's Macs (`.github/workflows/build.yml`).
