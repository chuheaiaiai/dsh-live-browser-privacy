# 数据与权限 / Data and permissions

## 浏览任务

- 插件通过宿主已认证的同源通道与侧栏交换指令和结果，不主动上报遥测，也不读取本机凭据库。网页及其网络请求由实际站点和宿主浏览器控制。
- 工具结果只展示站点来源，不展示完整路径、查询串、片段、嵌入凭据或标题。完整导航地址和用户提供的其他工具参数在调用时已经交给宿主；插件不能追溯删除调用参数、宿主会话记录或远端模型请求中的数据。
- 快照、文本读取等操作有字段遮盖/输出最小化，但可见正文、元素名称和站点域名仍可能透露个人信息。本插件不是数据防泄漏系统，也不承诺网页或宿主的处理只在本地。使用公司或已登录站点前，查阅实际宿主的会话存储和模型提供方策略。
- 标签的命令归属不等同于登录态隔离。同工作区内的站点存储可能由宿主共享；不要用会话 ID 代替独立账号或安全配置。
- 超时复查只能核对既有原标签的原生状态；不读正文、标题、凭据或其他标签。即使当前页面已经就绪，也不改变上一次结果未知的记录。除已验证结束的新版普通同源导航外，不自动恢复后续命令。

## 截图

每次要求用户确认，拒绝或确认通道不可用时不会发起像素捕获。成功时仅保存现有标签原生视口的 PNG，不脱敏、不生成替代图。文件名随机且不含标题；工具不返回图像或绝对路径。默认存入 `DSH_HOME/storages/dsh-live-browser-privacy/images`；若未设置 `DSH_HOME`，使用用户主目录内的 `.dsh`。设置页的 `imageDir` 可显式选择绝对目录；请只用当前用户可访问的本机目录，不用共享盘或同步目录。用户需自行定期删除不再需要的截图；插件不自动删除或上传截图。各平台操作系统权限与同步行为不由插件控制。

## Summary in English

The plugin uses the authenticated, same-origin DSH channel. It does not add analytics or scan credential stores. Requested text/visible labels can still carry private material and may enter session records or requests to the configured model. Inputs in tool calls are already visible to the host; enter passwords and verification codes directly on the page. Session-owned control does not imply independent sign-in storage. Native PNGs require consent, are unredacted, use random names and are saved in the plugin's user storage by default. Use a private non-synced directory and delete images manually when no longer needed. No automatic upload or deletion is performed by the plugin.
