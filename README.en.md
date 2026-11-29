# DSH Live Browser Privacy

[简体中文](README.md) · [Data handling](PRIVACY.md) · [Third-party notices](THIRD_PARTY_NOTICES.md)

`dsh-live-browser-privacy@0.3.0-privacy.3` is an unofficial privacy-focused fork of the community `dsh-live-browser` plugin. It operates only on the initiating session's own plugin-created tabs in the existing DSH Electron sidebar.

During the initial connection, a renderer without the target session's ownership does not settle the broadcast ahead of the owner. If no eligible renderer responds before the deadline, the connection fails without switching sessions, taking over a tab, or replaying a command.

Navigation already issued is observed within the original command deadline. Recognized native navigation errors report only a fixed category, never raw exception text or URLs. Failed or unknown operations are not replayed.

- Tool results show URL origins, not complete addresses, page titles or echoed input values. Navigation itself still uses the full address provided to it. Requested page text and visible labels may contain private material.
- Sensitive confirmation never displays what was typed. Enter passwords and verification codes in the page directly, not in chat or tools. Screenshot capture requires separate per-shot consent. It saves unredacted native PNGs under random names; the tool does not return pixels, the source URL/title or an absolute path. Retention is manual.
- Arbitrary page evaluation, local-file upload and download listings are unavailable, including with legacy configuration. The runtime package contains no automatic acceptance runner.

Targets DSH `>=0.2.1-rc.3 <0.3.0` and Node.js `>=22.19`. Do not enable this alongside the original plugin: both expose `browser_*` tools. Existing tabs and unknown outcomes from an earlier instance are not migrated or replayed.

This is a private release candidate. Before publication, verify the local modifications' redistribution rights, set the publisher's own maintainer/repository information, check the marketplace requirements and perform native sidebar acceptance in an isolated test profile. The [Chinese README](README.md) lists the reproducible lint/test/package commands under “从干净源码验证”.
