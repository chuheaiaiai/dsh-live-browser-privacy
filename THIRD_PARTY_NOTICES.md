# Third-party origins and notices

This is an **unofficial fork**. Reuse does not imply endorsement or authorship by an upstream maintainer. Notices below are included in the distribution, not just linked.

| Work | Local scope | Included license |
| --- | --- | --- |
| [c347087870/dsh-live-browser, commit `1189a4f` (version 0.3.0)](https://github.com/c347087870/dsh-live-browser/tree/1189a4f54c8c3f49c9f1a2474166544e6e82e66a) | Browser tools, host/client bridge, page actions, and inherited code and documentation as later adapted. | [MIT: dsh-live-browser contributors](LICENSE) |
| Earlier local adaptation of [wqty123/dsh-browser, commit `18504dc` (version 0.4.15)](https://github.com/wqty123/dsh-browser/tree/18504dc70f9af2961174721c4ec765017c81f411) | [Safe file writing](lib/safe-file-write.js) and [sensitive DOM handling](lib/sensitive-dom.js). The helper implementations came from the earlier local adaptation, not the same-named files at the public commit; this row does not attribute their local additions to the upstream maintainer. | [MIT notice from the earlier adaptation: dsh-browser contributors](LICENSES/dsh-browser-MIT.txt) |

[guanhaisen/dsh-agent-browser, commit `0ae65b5`](https://github.com/guanhaisen/dsh-agent-browser/tree/0ae65b549254e1870e49e140172177f2a2349afe) was an API/design reference for sidebar ownership and native screenshots. A targeted comparison did not establish reuse of a substantial expression from the referenced excerpts. If new third-party source is added, record the file scope and include the applicable copyright and full license notice before shipping it.

The included notices cover the known upstream origins. The rights holder has authorized distribution of the local modifications in this release under MIT. The package retains `private: true` to prevent accidental npm publication.
