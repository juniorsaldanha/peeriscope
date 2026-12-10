# Chrome Web Store listing

What to enter in the [developer dashboard](https://chrome.google.com/webstore/devconsole), tab by tab. Run `npm run zip` for the package.

## Store listing

The name and the short summary come from the manifest.

**Description**

```text
Peeriscope shows what a WebRTC call is really doing, tells you what is wrong with it, and gets the data out. It is made for developers and network engineers.

Open it on any page with a call to see:
• A quality score, bitrate, packet loss, round-trip time, jitter and frame rate, live
• Findings in plain language, such as packet loss, a CPU limit or a missing TURN relay, with advice
• Every audio track, video track and data channel, each with its own graphs and a table you can sort and filter
• ICE restarts, mutes, codec changes and network changes, marked on every graph
• Every candidate and pair of addresses that was tried, and which one got connected
• Camera, microphone and screen sharing errors, and what to do about them
• What changed between two SDP descriptions

It also lets you:
• Record all connections of a tab, and compare two calls
• Get a notification when quality stays bad or the connection is lost
• Export JSON, CSV, OpenMetrics and OpenTelemetry files, or save a PDF report
• Open dumps from chrome://webrtc-internals
• Push live metrics to Prometheus or an OpenTelemetry collector
• Test STUN and TURN servers, and find out your NAT type

Private by design: no account, no server, no tracking. Audio, video and messages are never recorded, only statistics about them. IP addresses are partly hidden by default.

Reload pages that were already open when you installed Peeriscope. Calls that started before cannot be seen.

Free and open source (MIT): https://github.com/juniorsaldanha/peeriscope
```

| Field | Value |
|---|---|
| Category | Developer Tools |
| Language | English |
| Store icon | `extension/icons/128.png` |
| Screenshots | `store/1-dashboard.png` to `store/5-sdp-changes.png` |
| Small promo tile | `store/promo-440x280.png` |
| Homepage URL | https://juniorsaldanha.github.io/peeriscope/ |
| Support URL | https://github.com/juniorsaldanha/peeriscope/issues |
| Mature content | No |

## Privacy

**Single purpose**

```text
Analyze the WebRTC connections of the pages the user opens: show their quality and problems, and let the user record and export the statistics.
```

**storage**

```text
Keeps the user's settings (alert limits, whether IP addresses are hidden, the optional metrics server) and remembers which tabs are being analyzed or recorded while the browser is open.
```

**activeTab**

```text
When the user clicks the icon on a tab that was open before the extension was installed or updated, the extension needs temporary access to that tab to connect to it again.
```

**scripting**

```text
Used with activeTab, and only after the user clicks the icon, to insert the extension's own packaged scripts into a tab that was open before the extension was installed or updated. No other code is inserted.
```

**sidePanel**

```text
Shows the extension's own summary of the call in the browser's side panel when the user clicks the pin button, so it stays visible while they use the page. It shows nothing else and changes nothing on the page.
```

**notifications** (optional)

```text
Shows an alert when call quality stays bad or the connection is lost. Requested only when the user turns on alerts.
```

**Host permissions**

```text
WebRTC calls can happen on any website, including company and self-hosted ones, so there is no fixed list of sites. The content script must run on every page before the page creates a connection, because the browser gives no way to find existing connections later. It only observes RTCPeerConnection and requests for camera, microphone and screen, and the statistics are collected only after the user opens the extension on that tab. Media and message contents are never read. The optional host permission is requested for one single host, when the user chooses to push metrics to their own server.
```

**Remote code**: No, I am not using remote code.

**Data usage**. The store counts data as handled even if it stays on the computer, so tick:

| Category | Why |
|---|---|
| Personally identifiable information | Names that sites give to participants and tracks |
| Authentication information | Optional headers for the user's own metrics server |
| Location | The form counts IP addresses as location |
| Web history | Title and address of the analyzed page |
| Website content | Labels and connection descriptions (SDP) |

Leave the others empty. Then tick the three statements: data is not sold, not used for unrelated purposes, and not used for creditworthiness.

**Privacy policy URL**: https://juniorsaldanha.github.io/peeriscope/privacy.html

## Distribution

Free, all regions. Start with the visibility "Unlisted" and change it to "Public" after trying it on real calls.

## Test instructions

No account is needed.

```text
1. After installing the extension, open https://juniorsaldanha.github.io/peeriscope/demo.html (reload it if it was already open) and click Start. It runs a call inside the page and needs no camera.
2. Click the Peeriscope icon, then "Open dashboard".
3. On the demo page, "Mute or unmute" and "Restart ICE, pause audio" create events that appear on the graphs. "Ask for a camera that does not exist" shows how errors are explained.
```
