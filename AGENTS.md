# Peeriscope: guide for contributors and AI agents

WebRTC analyzer browser extension. Plain JavaScript modules, no build step for Chrome, no runtime dependencies. The README has a map of the code.

## Release a new version

Never edit version numbers or create `v*` tags by hand. On an up-to-date `main` with nothing uncommitted:

```sh
npm version patch            # or minor, major, or an exact number like 0.4.0
git push --follow-tags       # publishes: ask the owner first
```

`npm version` runs the tests, writes the same version to `package.json`, `extension/manifest.json` and `firefox/manifest.json`, commits and creates the tag. Pushing the tag starts `.github/workflows/publish.yml`, which stops if the tag and the three files do not match. It then creates the GitHub release with the zip and submits the version to the Chrome Web Store.

- **Pushing the tag is public and cannot be undone cleanly.** The store never accepts a version number twice.
- **Do not release while a version is in review.** Only the owner can see this, in the store dashboard, so ask.
- **A new permission needs its justification in the store dashboard before the tag.** Otherwise the upload works but the submission fails with `INVALID_ITEM_METADATA`. If that happens, the owner fills it in and you run the failed job again.
- If the tag check fails, nothing was published. Delete the tag (`git push --delete origin v1.2.3 && git tag -d v1.2.3`) and start again with `npm version`.
- If only the `store` job fails, the GitHub release already exists. Fix the cause and run the failed job again: `gh run rerun <id> --failed`.

Setup and details: `store/automation.md`.

## When you change something

- Run `npm test`. Run `npm run lint` too if you touched a manifest.
- Change `extension/manifest.json` (Chrome) and `firefox/manifest.json` together. A test compares them.
- New permission: add the reason to `store/listing.md` and `docs/privacy.html`. The owner must also paste it into the store dashboard, before the release (see above).
- Screens changed: retake the screenshots in `store/` (1280×800) and `docs/screenshot.png` and `docs/track.png`, in dark mode. The owner uploads the store ones in the dashboard.
- New data that is read, stored or sent: update `docs/privacy.html` and the Privacy section of the README.
- `extension/capture/page.js` runs inside every website. It must never break the page, and secrets must be removed there.
- `docs/` is the public website. Pushing to `main` publishes it. Keep the `google*.html` file, which proves who owns the site.
- Commit messages follow Conventional Commits.
