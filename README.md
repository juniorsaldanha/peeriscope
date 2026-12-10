# Peeriscope

A periscope for your peer connections. Peeriscope is a browser extension that shows what a WebRTC call is really doing, tells you what is wrong with it, and gets the data out.

[Website](https://juniorsaldanha.github.io/peeriscope/), [demo call](https://juniorsaldanha.github.io/peeriscope/demo.html), [privacy policy](https://juniorsaldanha.github.io/peeriscope/privacy.html)

![Dashboard](docs/screenshot.png)

![Window of one video track](docs/track.png)

## What it does

- **Quick popup**: click the icon for the current site's score, key numbers and worst problem. Record from there, or open the full dashboard. Pin it to keep it open in the side panel while you use the page.
- **Live dashboard**: quality score, bitrate, data sent and received, loss, RTT, jitter, frame rate, per-stream details and the selected ICE path, for every peer connection in a tab, iframes included.
- **Clean history**: remove all ended connections from the list at once, or one by one with the bin. Recordings are kept.
- **Any period**: show the last 1, 5, 15, 30 or 60 minutes, everything, or a custom range, in all graphs at once. Data keeps coming in while you work in other tabs, up to 2 hours live and without limit in recordings.
- **Events on the graphs**: ICE restarts, renegotiation, mute, codec changes, network path changes, drops and alerts are marked on every graph and listed below them.
- **Alerts**: a notification when loss, round-trip time or the quality score stays bad, or the connection is lost. You set the limits.
- **Findings**: plain-language diagnosis with advice, such as failed ICE, a missing TURN relay, loss, jitter, CPU or bandwidth limits, freezes, audio gaps and TCP fallback.
- **Every audio track, video track and data channel**: click one to open its own window, with synced graphs or a table you can sort and filter (`> 2`, `5..10`, text). Covers codec, bitrate, loss, resolution, QP, audio level, message counts, send buffer and more.
- **Who is who**: finds the names apps give to connections, in custom properties on the connection, track, stream and channel objects, track and channel labels, stream IDs, `mid`, SDP names, and the `id`, `title`, `aria-label` and `data-*` of the media elements that play them.
- **Network analysis**: every candidate and every pair ICE tried, with both addresses, status, checks sent and answered, round trip and history, including pairs the browser has already dropped.
- **STUN and TURN test**: checks servers across ports and protocols (UDP, TCP, TLS), explains errors, and sends data through the relay.
- **NAT type**: full cone, address-restricted, port-restricted or symmetric. Browsers cannot run the classic STUN test for this, so telling the cone types apart needs your own TURN server on the internet; without one it only separates cone from symmetric.
- **Camera, microphone and screen**: every `getUserMedia` and `getDisplayMedia` request, with its result and what to do about errors. Works without a connection too, since many calls fail here first.
- **SDP changes**: compare any two negotiated descriptions, with a summary in plain words and a line by line diff.
- **Connection log**: state changes, candidates, STUN/TURN errors, SDP and failed API calls, including those from before you opened the dashboard.
- **Record**: captures all connections in the tab, so you can pick which one to analyse later. Start from the popup or the dashboard. Recording goes on in the background, waits 15 seconds for a lost connection to come back, stops by itself if it does not (or when the tab closes), and then opens in the dashboard. The last 5 recordings are kept.
- **Compare** two connections: before and after a fix, or both sides of one call. The other one can be on the same page, in a recording or in a file.
- **Export and import**: save a session as JSON and open it on another machine. Dumps from `chrome://webrtc-internals` (`.gz` or text) open too, so people without Peeriscope can send you theirs. Also exports CSV, OpenMetrics and OTLP JSON.
- **PDF report**: choose "Save as PDF" in the print dialog. It covers the selected connection.
- **Push metrics live** to an OpenTelemetry collector, Prometheus 3 or a Pushgateway.

## Install

Install it from the [Chrome Web Store](https://chromewebstore.google.com/detail/neknkjfgjldngifmbpodigkaaibmmkhc). It works in Chrome, Edge and Brave 121 or newer, and updates itself.

### Without the store

Download [peeriscope.zip](https://github.com/juniorsaldanha/peeriscope/releases/latest/download/peeriscope.zip) from the latest release and unzip it into a folder you will keep. In Chrome, Edge or Brave (121+), open `chrome://extensions`, turn on Developer mode, choose *Load unpacked* and pick that folder. This copy does not update itself; new versions are on the [releases page](https://github.com/juniorsaldanha/peeriscope/releases).

### From source

There is no build step for Chrome.

- **Chrome, Edge, Brave (121+)**: open `chrome://extensions`, turn on Developer mode, choose *Load unpacked* and pick the `extension` folder.
- **Firefox (140+)**: run `npm run firefox`, open `about:debugging#/runtime/this-firefox`, choose *Load Temporary Add-on* and pick `dist/firefox/manifest.json`. This build passes Mozilla's linter, but Firefox has not been tested by hand yet.

Reload the page with the call, then click the Peeriscope icon. Calls that started before Peeriscope was installed cannot be seen until you reload. After an update, clicking the icon is enough. To try it without a call, open the [demo call](https://juniorsaldanha.github.io/peeriscope/demo.html), or run `npm run demo` and open <http://127.0.0.1:8080/demo.html>.

## Prometheus and OpenTelemetry

Prometheus cannot scrape a browser, so Peeriscope pushes every 10 seconds while its dashboard window is open.

| Destination | URL |
|---|---|
| OpenTelemetry Collector | `http://localhost:4318/v1/metrics` |
| Prometheus 3 with `--web.enable-otlp-receiver` | `http://localhost:9090/api/v1/otlp/v1/metrics` |
| Pushgateway | `http://localhost:9091` |

To load a finished recording into Prometheus, export OpenMetrics and run `promtool tsdb create-blocks-from openmetrics <file> <data dir>`.

Every connection gets its own `peer` label, so mind cardinality on shared servers.

## Privacy

- Nothing leaves your browser unless you export a file, turn on pushing or run a network tool. The NAT test uses public Google and Cloudflare STUN servers unless you change them. There is no telemetry.
- TURN credentials, ICE passwords and URL query strings are dropped before data reaches the extension.
- Media and data channel messages are never recorded, only statistics about them. Custom properties whose names look like secrets (token, key, password and similar) are skipped.
- Device IDs in camera and microphone requests are dropped. Device names, such as "FaceTime HD Camera", are kept.
- Clicking the icon lets Peeriscope reconnect to that tab if it was open during an update (the activeTab and scripting permissions).
- A small card asks for a donation on first open and after using a main feature. "Don't show again" turns it off for good.
- The notification permission is only asked for when you turn on alerts.
- IP addresses are partly masked by default, on screen and in exports.
- Exported recordings still contain the page title, its URL path, SDP and the names above, which may identify people. Check them before sharing.
- Recordings are stored unencrypted in your browser profile until newer ones replace them or you choose "Delete all" in the popup. They hold full IP addresses; masking applies when you view or export.
- Collection starts when you first open Peeriscope on a tab, continues while that tab is in the background, and ends when the tab closes. The last 2 hours stay in memory only, unless you record. The connection log is kept inside the page itself.

## How scores work

Audio uses a simplified ITU-T G.107 E-model (latency, jitter and loss). Video has no standard that works from stats alone, so it uses a heuristic based on loss, RTT, frame rate and freezes. The connection's score is that of its worst active stream. All thresholds are in [`quality.js`](extension/core/quality.js).

## Code map

| Path | Job |
|---|---|
| `extension/capture/` | Observes `RTCPeerConnection` and media requests in the page and relays data |
| `extension/core/` | Pure logic with no browser APIs: stats, quality, sessions, exporters |
| `extension/ui/` | Popup, dashboard and charts |
| `extension/background.js` | Collects live data, runs recordings, checks alerts, opens windows, shows the badge |
| `extension/recordings.js` | Stores recordings in IndexedDB |

To add a push destination, add an entry to `targets` in [`exporters.js`](extension/core/exporters.js).

Run `npm test` for the tests, `npm run lint` for the Firefox linter and `npm run zip` or `npm run zip:firefox` to package a release. Chrome uses `extension/manifest.json` and Firefox uses `firefox/manifest.json`; all other files are shared, so change both manifests together. [AGENTS.md](AGENTS.md) explains how to release a version and what to keep in sync. Issues and pull requests are welcome.

## Support

If Peeriscope saves you time, you can [buy me a coffee](https://buymeacoffee.com/umsaldanha).

## License

[MIT](LICENSE)
