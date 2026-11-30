# DSH 侧栏浏览器 · 隐私候选版

## 最新已验证版：`0.3.0-privacy.3.rc5fix.4`

- [下载安装包](https://github.com/chuheaiaiai/dsh-live-browser-privacy/blob/28eb056202c356ee663aadac0a839eef1adb4c95/dsh-live-browser-privacy-0.3.0-privacy.3.rc5fix.4.tgz) · [SHA-256](https://github.com/chuheaiaiai/dsh-live-browser-privacy/blob/28eb056202c356ee663aadac0a839eef1adb4c95/SHA256SUMS.txt)。
- 安装：下载 `.tgz`，在 Windows DSH Desktop → 插件 → 添加插件中使用其本机绝对路径。不要与社区原版同时启用。
- 已在 DSH Desktop `0.2.2-rc.5` 实测：普通慢导航超时后，只复查一次原自有标签即可在页面就绪时继续新操作；旧结果仍未知，不刷新或重放。敏感操作及截图的确认仍保留。
- 下方保留旧版资料；默认分支其余旧文件、安装包分支和历史标签不替换。

## 上一版：`0.3.0-privacy.3.rc5fix.3`

- [下载安装包](https://github.com/chuheaiaiai/dsh-live-browser-privacy/blob/0c547d8da337db8e660ac794c395f4683e6ef92a/dsh-live-browser-privacy-0.3.0-privacy.3.rc5fix.3.tgz) · [SHA-256](https://github.com/chuheaiaiai/dsh-live-browser-privacy/blob/0c547d8da337db8e660ac794c395f4683e6ef92a/SHA256SUMS.txt)。
- 安装：在 GitHub 下载 `.tgz`，打开 DSH Desktop → 插件 → 添加插件，选择安装包的本机绝对路径。不要与社区原版同时启用。
- 已在 Windows DSH Desktop `0.2.2-rc.5` 检验慢首航和切换对话后的原标签读写。旧实例标签不迁移；截图仍需目标可见并逐次确认。
- 下方保留原版本资料；本仓默认分支的旧源文件和历史标签未作为新版替换。


[English](README.en.md) · [数据与权限说明](PRIVACY.md) · [来源与许可](THIRD_PARTY_NOTICES.md)

`dsh-live-browser-privacy@0.3.0-privacy.2` 是社区 `dsh-live-browser` 的**非官方派生版**，使用 DSH 现有的 Electron 侧栏。操作只绑定发起会话、本插件实例创建的标签；不启动其他浏览器，也不修改 DSH 主程序。

本候选修正首次连接时多个客户端的应答竞态：未持有目标会话归属的客户端不再抢先结案。若时限内没有可确认的客户端，连接仍失败；不会因超时自动切换界面、接管标签或重放操作。

## 与原版的区别

- 普通工具输出中的页面地址和链接只显示 HTTP(S) 站点来源；真实导航仍使用输入的完整地址。不会返回页面标题、普通输入值或编辑回显。有限的正文和可见元素名称仍可用于网页任务。
- 敏感问询不会显示输入原文。密码、验证码、二维码请直接在网页处理，不传到聊天或工具。下单、发消息等不可逆动作需明确标记 `sensitive:true`，由用户逐次确认。
- 截图仅对现有、归属核验通过的自有标签提供，经用户单独确认后才抓取。只保存原生 PNG，随机文件名不含页面标题；工具结果不含图像、页面地址或绝对路径。默认目录和手工留存边界见[数据说明](PRIVACY.md)。
- 任意网页脚本、本机文件上传、下载列表不可用。为兼容已有调用保留拒绝接口，旧配置不能开启。生产包不携带自动验收入口。

## 兼容性与使用

目标宿主为 DSH `>=0.2.1-rc.3 <0.3.0`；Node.js `>=22.19`。标签工具仍使用 `browser_*`，**不要和原版同时启用**，也不要用候选版接管原版的标签或补造原版未知结果的证据。先读 [PRIVACY.md](PRIVACY.md)，并仅在你有权操作的页面使用。

本候选保留 `private: true`，不准备直接执行 `npm publish`。实际发布前，发布方须核实本地修改的再分发授权，填入自己的维护者和仓库资料，核对目标市场规则，并在独立测试环境验证原生侧栏及截图。完整 MIT 声明随包分发。

## 从干净源码验证

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run lint
npm test
npm pack --ignore-scripts --json --pack-destination . > pack-manifest.json
npm run verify:package -- pack-manifest.json
```

Lint 使用锁定的阿里巴巴前端 JavaScript 配套规则，覆盖宿主、客户端、注入网页的函数和测试。回归使用合成页面、VM 或回环测试夹具，不打开已登录网页。另有可选的纯 Node 宿主兼容检查：由调用者显式在可信的 DSH Electron Node 模式下设置 `ELECTRON_RUN_AS_NODE=1`、`DSH_COMPAT_HOST_ROOT`，并运行 `scripts/security-host-compat.mjs`。该检查只验证宿主模块契约，不代替原生 GUI/像素验收。
