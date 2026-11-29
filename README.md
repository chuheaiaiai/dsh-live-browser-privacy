# DSH 侧栏浏览器 · 隐私候选版

[English](README.en.md) · [数据与权限说明](PRIVACY.md) · [来源与许可](THIRD_PARTY_NOTICES.md)

`dsh-live-browser-privacy@0.3.0-privacy.3` 是社区 `dsh-live-browser` 的**非官方派生版**，使用 DSH 现有的 Electron 侧栏。操作只绑定发起会话、本插件实例创建的标签；不启动其他浏览器，也不修改 DSH 主程序。

本候选修正首次连接时多个客户端的应答竞态：未持有目标会话归属的客户端不再抢先结案。若时限内没有可确认的客户端，连接仍失败；不会因超时自动切换界面、接管标签或重放操作。

已发起的首开或原生导航使用原命令的剩余等待预算，不因一段内部挂载等待提前报错，也不会延长原截止。原生导航若返回已识别的结构化错误，只报告 DNS、连接、代理、TLS、超时或中断等固定类别，不暴露异常原文或 URL，不自动重试。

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
