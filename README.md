# Peeriscope

A periscope for your peer connections. Peeriscope is a browser extension that shows what a WebRTC call is really doing, tells you what is wrong with it, and gets the data out.

![Dashboard](docs/screenshot.png)

## What it does

- **Live dashboard**: quality score, bitrate, loss, RTT, jitter, frame rate, per-stream details and the selected ICE path, for every peer connection in a tab, iframes included.
- **Findings**: plain-language diagnosis with advice, such as failed ICE, a missing TURN relay, loss, jitter, CPU or bandwidth limits, freezes, audio gaps and TCP fallback.
- **Connection log**: state changes, candidates, STUN/TURN errors, SDP and failed API calls, including those from before you opened the dashboard.
- **Record, export, import**: save a session as JSON and open it on another machine. Also exports CSV, OpenMetrics and OTLP JSON.
- **PDF report**: choose "Save as PDF" in the print dialog. It covers the selected connection.
- **Push metrics live** to an OpenTelemetry collector, Prometheus 3 or a Pushgateway.

## Install from source

There is no build step.

- **Chrome, Edge, Brave (121+)**: open `chrome://extensions`, turn on Developer mode, choose *Load unpacked* and pick the `extension` folder.
- **Firefox (140+)**: open `about:debugging#/runtime/this-firefox`, choose *Load Temporary Add-on* and pick `extension/manifest.json`. The manifest passes Mozilla's linter, but Firefox has not been tested by hand yet.

Reload the page with the call, then click the Peeriscope icon. To try it without a call, run `npm run demo` and open <http://127.0.0.1:8080/demo.html>.

## Prometheus and OpenTelemetry

Prometheus cannot scrape a browser, so Peeriscope pushes every 10 seconds while its window is open.

| Destination | URL |
|---|---|
| OpenTelemetry Collector | `http://localhost:4318/v1/metrics` |
| Prometheus 3 with `--web.enable-otlp-receiver` | `http://localhost:9090/api/v1/otlp/v1/metrics` |
| Pushgateway | `http://localhost:9091` |

To load a finished recording into Prometheus, export OpenMetrics and run `promtool tsdb create-blocks-from openmetrics <file> <data dir>`.

Every connection gets its own `peer` label, so mind cardinality on shared servers.

## Privacy

- Nothing leaves your browser unless you export a file or turn on pushing. There is no telemetry.
- TURN credentials, ICE passwords and URL query strings are dropped before data reaches the extension.
- IP addresses are partly masked by default, on screen and in exports.
- Exported recordings still contain the page title, its URL path and SDP. Check them before sharing.
- Stats are collected only while the dashboard is open. The connection log is kept inside the page itself.

## How scores work

Audio uses a simplified ITU-T G.107 E-model (latency, jitter and loss). Video has no standard that works from stats alone, so it uses a heuristic based on loss, RTT, frame rate and freezes. The connection's score is that of its worst active stream. All thresholds are in [`quality.js`](extension/core/quality.js).

## Code map

| Path | Job |
|---|---|
| `extension/capture/` | Observes `RTCPeerConnection` in the page and relays data |
| `extension/core/` | Pure logic with no browser APIs: stats, quality, sessions, exporters |
| `extension/ui/` | Dashboard and charts |
| `extension/background.js` | Toolbar button and badge |

To add a push destination, add an entry to `targets` in [`exporters.js`](extension/core/exporters.js).

Run `npm test` for the tests, `npm run lint` for the Firefox linter and `npm run zip` to package a release. Issues and pull requests are welcome.

## License

[MIT](LICENSE)
