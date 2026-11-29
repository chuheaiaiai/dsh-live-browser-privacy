const NAME = 'dsh-live-browser-privacy';
const DESCRIPTION = '操作 DSH 侧栏中本会话创建的标签；保护输入内容和地址，敏感操作需确认';

const BODY = `# 使用 DSH 侧栏浏览器

1. 先用 \`browser_status\`。\`attached:true\` 只是登记；\`ready:true\` 才表示状态探测通过。按需用 \`browser_open_panel\`，不接管人工或其他会话的标签。
2. 导航后用 \`browser_snapshot\` 取本页 ref，优先用 ref 点击、输入或选择；页面变化后重新取 ref。仅在任务需要时读取相关正文，尽量用选择器和字符上限。
3. **密码、验证码、二维码和私密内容由用户在网页直接处理。** 不要求用户在聊天中粘贴这些内容，不把秘密放进网址、选择器、工具参数或截图。自动化结果不是保密通道。
4. 下单、付款、删除、发消息、修改账号等不可逆操作标记 \`sensitive:true\`。确认只授权当前动作一次；拒绝就停，不重试。插件不会自动识别所有高风险按钮。
5. 截图需用户单独确认，仅保存现有自有标签的原生像素。不打开、切换标签，不借别人的页面，也不合成替代图。原图未脱敏；文件留在设置显示的目录，需人工清理。

任意网页脚本、本机文件上传和下载列表不可用。普通结果中的网址只保留站点来源，不把显示脱敏后的地址当成精确原链接。正文和可见元素名称依然可能出现业务或个人信息。不要自动复制、上传或转述不必要的数据。

## 会话与未知结果

- 显式 tabId 必须属于本会话和本插件实例，不能改用当前焦点标签。已初始化的自有标签可在切换会话后后台工作。\`SESSION_UNMOUNTED\` 是冷页尚未初始化、动作未开始；不自动切换或勉强初始化。
- \`DRIVER_BUSY\`、\`OUTCOME_UNKNOWN\` 或动作开始后失去归属，不能当作未执行。不要刷新、取消、重放或重新提交。\`browser_diagnose\` 只观察本会话的证据，不读取页面、不解锁、不证明页面就绪。
- 只读等待和原导航分别用 \`browser_resume_readonly\` 和 \`browser_resume_navigation\`。只有当前实例持有原动作的专用证据、原生操作已结束、仍是同一自有标签和可信同源站点，并经用户确认，才恢复未来控制。原结果始终未知；无证据不继续，不自动读页或重放。
- \`CAPTURE_NOT_VISIBLE\`（含精确分支码）表示未调用原生截图，不代表登录失效。\`CAPTURE_RESULT_UNKNOWN\` 不是取消，本次图片不会迟到保存。只诊断一次：仅新独立截图故障域且 \`blockingUnknownCount:0\` 才可另做健康检查和其他合法操作；像素仍 pending 时不重复截图。不要试图强清旧证据。
`;

export function registerSkills(ctx) {
  let registry;
  try {
    registry = ctx.get('skills');
  } catch {
    // Skills are optional in some host profiles; tools remain registered.
    return;
  }
  if (typeof registry?.register !== 'function') return;

  ctx.effect(
    () =>
      registry.register({
        name: NAME,
        description: DESCRIPTION,
        source: `${NAME}:bundled`,
        content: BODY,
      }),
    `${NAME}: skill`,
  );
}
