# DSH Live Browser Privacy

[简体中文](README.md) · [Data handling](PRIVACY.md) · [Third-party notices](THIRD_PARTY_NOTICES.md)

`dsh-live-browser-privacy@0.3.0-privacy.3.rc5fix.4` is an unofficial privacy-focused fork of the community `dsh-live-browser` plugin. It operates only on the initiating session's own plugin-created tabs in the existing DSH Electron sidebar.

This project authorizes [DSH Plugin](https://dsh-plugin.org/) to index this repository and display its plugin information on the site. This is permission for the web directory, not a claim of official endorsement or in-app availability.

**After switching conversations**, the original conversation can keep using the same initialized tab while DSH retains it, without switching or expanding the visible UI. Health recovery leaves an in-progress poll attached, and selection alone does not mean the original sidebar is visible. First-time initialization still requires the foreground conversation. The plugin does not adopt a replacement native view or let another conversation use the old tab. Screenshots still require a visible target and individual consent.

During the initial connection, a renderer without the target session's ownership does not settle the broadcast ahead of the owner. If no eligible renderer responds before the deadline, the connection fails without switching sessions, taking over a tab, or replaying a command.

A cold first navigation submits the address form once. `navigation_submitted` acknowledges the submission, not page load; a slow remote page no longer holds that command open through its deadline. Use `browser_status` for a new read-only check of that owned tab, native view, same-origin HTTP(S) document and native idle state. New page actions in the session are blocked until that check passes. Cross-origin navigation, replacement after observation or an unavailable page cannot release the gate. The check does not retroactively prove the first load succeeded.

After a timeout, call `browser_status` once. `observedPage` describes the original guest now, independently of `priorOutcome`; it contains no page content. Only an ordinary navigation admitted under the new policy can resume future work after the native call fulfills and the exact original guest is idle at the intended origin. Unknown writes, mismatched guests, and legacy receipts are not released. No old result is upgraded, canceled, or replayed. Screenshot approval remains per capture.

- Tool results show URL origins, not complete addresses, page titles or echoed input values. Navigation itself still uses the full address provided to it. Requested page text and visible labels may contain private material.
- Sensitive confirmation never displays what was typed. Enter passwords and verification codes in the page directly, not in chat or tools. Screenshot capture requires separate per-shot consent. It saves unredacted native PNGs under random names; the tool does not return pixels, the source URL/title or an absolute path. Retention is manual.
- Arbitrary page evaluation, local-file upload and download listings are unavailable, including with legacy configuration. The runtime package contains no automatic acceptance runner.

## Compatibility and installation

The tested host is **Windows DSH Desktop `0.2.2-rc.5`**. The plugin requires the native Electron sidebar; DSH Web and headless hosts are not supported. The manifest declares DSH `>=0.2.1-rc.3 <0.3.0` and Node.js `>=22.19`; that range is not a list of tested hosts. Do not enable this alongside the original plugin: both expose `browser_*` tools. Existing tabs and unknown outcomes from an earlier instance are not migrated or replayed.

**Verified archive:** [Download the `.tgz`](https://github.com/chuheaiaiai/dsh-live-browser-privacy/blob/28eb056202c356ee663aadac0a839eef1adb4c95/dsh-live-browser-privacy-0.3.0-privacy.3.rc5fix.4.tgz) and check its [SHA-256](https://github.com/chuheaiaiai/dsh-live-browser-privacy/blob/28eb056202c356ee663aadac0a839eef1adb4c95/SHA256SUMS.txt): `059632e4eab3d8c69dc2895439eee803e4fc29a00144f2f596026175e7a0406e`. In Windows DSH Desktop, open Plugins → Add plugin and enter the archive's absolute local path.

**Git installation:** Once this repository is public and the tag is published, close the initialized Desktop app and use its bundled `dsh` command:

```sh
dsh plugin --profile desktop add "git+https://github.com/chuheaiaiai/dsh-live-browser-privacy.git#v0.3.0-privacy.3.rc5fix.4"
```

`chuheaiaiai` maintains this fork. The rights holder has authorized the local modifications in this release for distribution under MIT; both [upstream MIT notices](THIRD_PARTY_NOTICES.md) and their attributions are preserved. `private: true` prevents accidental npm publication; there is no npm release.

## Verification scope

The base release passed 1,001 regression checks. On Windows DSH Desktop `0.2.2-rc.5`, a single status check after a slow navigation timed out allowed a new read on the same tab without replaying the navigation. Those results apply to the base release, not to a fresh anonymous Git installation. Neither a native PNG capture for this version nor a public Git install from the tag has been verified. The main branch contains release files only, not the development tests or lockfile.
