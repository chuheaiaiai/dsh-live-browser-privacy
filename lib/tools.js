/**
 * Model-facing browser tools.
 *
 * Each tool is bound to its real calling Session and this plugin's owned native
 * sidebar guest. Official keepMounted guests remain drivable after switching
 * conversations/settings; actions never fall back to the currently shown page.
 * Only native viewport screenshots have a separate compositing requirement.
 */

import { randomUUID } from 'node:crypto';
import { jsonOutput } from './output.js';
import { saveScreenshot } from './screenshot-storage.js';
import { resolveConfig } from './config.js';
import { navigationData, NAVIGATION_ADMISSION_POLICY } from './navigation-continuation.js';
import {
  CAPTURE_RETENTION,
  INVALID_PAGE,
  STATE_TIMEOUT,
  coldNavigationNotice,
  errorMessage,
  ownData,
  publicCode,
  publicOrigin,
  publicToolResult,
  publicUnknown,
  redactToolError,
  toolError,
} from './public-results.js';

export { jsonOutput };

/** Explicit tabId is carried separately from page arguments and is never
 * replaced by another Session, a focused human tab or the newest guest. */

const SENSITIVE_PARAM = {
  sensitive: {
    type: 'boolean',
    description:
      '本次操作是否会提交订单/付款/删除/发送消息/修改账号等不可撤销的敏感动作。设为 true 时插件会先向用户确认，用户拒绝则不执行。',
  },
};

/**
 * Turn what a model or human typed into a navigable URL.
 *
 * Kept in the host so the same rule decides both the address handed to the
 * sidebar when it opens a new tab and the one fed to the page afterwards.
 *
 * @param {unknown} raw
 * @returns {string | undefined}
 */
export function normalizeAddress(raw) {
  const text = String(raw ?? '').trim();
  if (text === '') return undefined;
  // localhost / bare IP must be tested before the scheme test: "localhost:5173"
  // looks like a scheme to the generic pattern, and would become a bogus URL.
  let value = text;
  if (/^localhost(:\d+)?(\/|$)/i.test(text) || /^\d{1,3}(\.\d{1,3}){3}(:\d+)?(\/|$)/.test(text)) {
    value = `http://${text}`;
  } else if (!/^[a-z][a-z0-9+.-]*:/i.test(text)) {
    value = `https://${text}`;
  }
  try {
    const url = new URL(value);
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch {
    /* Never expose URL parser details. */
  }
  throw toolError('INVALID_ADDRESS');
}

/** No arbitrary argument text may reach this helper; only fixed summaries and vetted origins. */
async function confirmAction(ctx, exec, { action, detail }) {
  const denied = (code) => ({ allowed: false, code });
  if (exec?.signal?.aborted) return denied('ABORTED');
  try {
    const questions = ctx.get('userQuestions');
    if (typeof questions?.ask !== 'function' || !exec?.agent) return denied('NO_CONFIRMATION_CHANNEL');
    const result = await questions.ask({
      questions: [
        {
          id: 'confirm',
          header: '敏感操作确认',
          question: `即将确认：${action}\n\n${detail}\n\n是否允许这一次操作？`,
          options: [
            { label: '允许本次操作', description: '仅限本次问询，不会记住。' },
            { label: '拒绝', description: '不执行。' },
          ],
        },
      ],
      agent: exec.agent,
      wait: { callId: exec.callId },
      signal: exec.signal,
    });
    if (
      exec.signal?.aborted ||
      result?.cancelled === true ||
      result?.canceled === true ||
      result?.aborted === true
    ) return denied('ABORTED');
    const answer =
      Array.isArray(result?.answers) && result.answers.length === 1 ? result.answers[0] : undefined;
    if (answer?.cancelled === true || answer?.canceled === true) return denied('ABORTED');
    const selected = answer?.selected;
    const granted =
      Array.isArray(selected) && selected.length === 1 && selected[0] === '允许本次操作';
    return granted ? { allowed: true } : denied('DENIED');
  } catch {
    return denied(exec?.signal?.aborted ? 'ABORTED' : 'CONFIRMATION_FAILED');
  }
}

// A canonical one-element array: no holes, accessors or side fields.
function onlyCaptureAnswerItem(value) {
  return Array.isArray(value) && value.length === 1 && Reflect.ownKeys(value).length === 2
    ? ownData(value, '0')
    : undefined;
}

// The fresh id correlates a reply from the trusted Host question service with
// this invocation. Neither an id nor presentation intent attests a human click.
async function confirmCaptureOnce(ctx, exec, origin) {
  const approve = '允许本次操作';
  const reject = '拒绝';
  const scope = '只截取预检确认的本会话自有视口一次。截图可能含敏感内容，将留在本机专用私有目录，不自动上传或删除。';
  try {
    if (exec?.signal?.aborted) return 'ABORTED';
    const questions = ctx.get('userQuestions');
    if (!exec?.agent || typeof questions?.ask !== 'function') return 'NO_CONFIRMATION_CHANNEL';
    const id = `capture-${randomUUID()}`;
    const result = await questions.ask({
      agent: exec.agent,
      signal: exec.signal,
      questions: [{
        id,
        header: '截图确认',
        question: `是否允许保存 ${origin} 的一次原生浏览器视口截图？`,
        detail: `站点：${origin}\n${scope}`,
        // Ordinary options retain scope for generic forms that ignore intent/detail.
        options: [{ label: reject }, { label: approve, description: scope }],
        intent: { kind: 'approval', approve, reject },
      }],
    }); // Blocking ask; no wait, always-allow, fallback prompt or cached grant.
    if (exec.signal?.aborted) return 'ABORTED';
    const batch = navigationData(result, ['answers']);
    const item = navigationData(onlyCaptureAnswerItem(batch?.answers), ['id', 'selected']);
    return item?.id === id && onlyCaptureAnswerItem(item.selected) === approve ? true : 'DENIED';
  } catch {
    return exec?.signal?.aborted ? 'ABORTED' : 'CONFIRMATION_FAILED';
  }
}

function targetCategory({ ref, selector, x, y }) {
  if (typeof ref === 'string' && ref.length > 0) return '快照引用（ref）';
  if (typeof selector === 'string' && selector.length > 0) return 'CSS 选择器';
  if (Number.isFinite(x) && Number.isFinite(y)) return '视口坐标';
  return '当前焦点或未指定目标';
}

function characterCount(text) {
  if (typeof text !== 'string') return '未知';
  let count = 0;
  for (let index = 0; index < text.length; index += 1) {
    if (text.codePointAt(index) > 0xffff) index += 1;
    count += 1;
  }
  return count;
}

/**
 * Register every browser tool.
 *
 * @param {object} ctx plugin context
 * @param {object} rawConfig plugin settings (see lib/config.js)
 * @param {import('./bridge.js').BrowserBridge} bridge
 * @param {object} panelControl independent host control and screenshot storage settings
 */
export function registerBrowserTools(ctx, rawConfig, bridge, panelControl = {}) {
  const cfg = resolveConfig(rawConfig);
  const registeredTools = new Map();
  const requestedTab = Symbol('explicit session-owned browser tab');
  const isWaiting = (value, sessionId) =>
    value?.executed === false &&
    value.status === 'waiting_for_session' &&
    value.code === 'SESSION_UNMOUNTED' &&
    value.sessionId === sessionId;
  const waitingForSession = (sessionId) => ({
    executed: false,
    status: 'waiting_for_session',
    code: 'SESSION_UNMOUNTED',
    sessionId,
    reason:
      '目标会话尚无已初始化的自有浏览器页面；网页命令未发送。首次初始化后可继续，不会切换当前界面或自动重放操作。',
  });
  const boundNames = new Set([
    'browser_status',
    'browser_navigate',
    'browser_back',
    'browser_forward',
    'browser_reload',
    'browser_snapshot',
    'browser_read_text',
    'browser_eval',
    'browser_click',
    'browser_type',
    'browser_press',
    'browser_select',
    'browser_hover',
    'browser_scroll',
    'browser_wait',
    'browser_screenshot',
    'browser_tab_close',
    'browser_tab_activate',
    'browser_upload',
  ]);
  const register = (definition) => {
    const bound = boundNames.has(definition.name);
    const parameters = bound
      ? {
        ...definition.parameters,
        properties: {
          ...definition.parameters.properties,
          tabId: {
            type: 'string',
            description: '本会话本插件创建的标签 ID；提供时严格绑定该页，不使用当前焦点页代替。',
          },
        },
      }
      : definition.parameters;
    const project = (value) => publicToolResult(definition.name, value);
    const compiled = {
      ...definition,
      parameters,
      output: jsonOutput(project),
      async execute(args, exec) {
        try {
          const tabId = bound ? args?.tabId : undefined;
          if (tabId !== undefined && (typeof tabId !== 'string' || !tabId || tabId.length > 200)) throw toolError('INVALID_TAB');
          const result = await definition.execute(
            args ?? {},
            bound ? { ...exec, [requestedTab]: tabId } : exec,
          );
          return project(result);
        } catch (error) {
          throw redactToolError(error);
        }
      },
    };
    registeredTools.set(compiled.name, compiled);
    return ctx.tools.register(compiled);
  };
  const imageDir = panelControl.imageDir ?? cfg.imageDir;

  /**
   * The conversation a tool call came from.
   *
   * DSH keeps one sidebar per Session. Binding every command to its Session is
   * what stops a browser from opening in a different chat just because the user
   * switched conversations while the request was in flight.
   *
   * @param {object} [exec] tool execution context
   * @returns {string | undefined}
   */
  const sessionOf = (exec) => {
    const id = exec?.agent?.session?.id;
    if (
      typeof id !== 'string' ||
      !/^session-[A-Za-z0-9-]{8,100}$/.test(id) ||
      (exec?.agent?.id !== undefined && exec.agent.id !== id)
    ) throw toolError('SESSION_REQUIRED');
    return id;
  };

  /** Raw commands and responses stay private until the tool boundary. */
  const run = async (method, params, options, exec) => {
    const sessionId = sessionOf(exec);
    const nativeControl = typeof panelControl.ensurePanel === 'function';
    if (nativeControl && (cfg.autoOpenPanel || options?.forcePanel === true)) {
      const result = await panelControl.ensurePanel(exec);
      if (result?.ok !== true && result?.code === 'SESSION_UNMOUNTED') return waitingForSession(sessionId);
      if (result?.ok !== true) throw toolError(publicCode(result?.code) ?? 'CONTROL_UNAVAILABLE');
    }
    const value = await bridge.call(
      method,
      { ...params, ...(exec?.[requestedTab] === undefined ? {} : { tabId: exec[requestedTab] }) },
      {
        ...options,
        ...(nativeControl ? { waitForPanel: false } : {}),
        sessionId,
        signal: exec?.signal,
      },
    );
    const unknown = publicUnknown(value);
    if (unknown) return unknown;
    if (ownData(value, 'status') === 'waiting_for_session' && !isWaiting(value, sessionId)) throw toolError('INVALID_RESULT');
    // A page response cannot supply the host's refusal to grant consent.
    const status = ownData(value, 'status');
    if (status === 'confirmation_denied') throw toolError('INVALID_RESULT');
    if (status === 'navigation_submitted' || status === 'navigation_pending') {
      const notice = coldNavigationNotice(value);
      if (notice?.sessionId !== sessionId || (status === 'navigation_submitted' &&
        (!['navigate', 'tabNew'].includes(method) || (exec?.[requestedTab] !== undefined && notice.tabId !== exec[requestedTab])))) throw toolError('INVALID_RESULT');
    }
    return value;
  };

  const guard = async (exec, sensitive, action, describe) => {
    if (cfg.confirmSensitive !== true || sensitive !== true) return undefined;
    const decision = await confirmAction(ctx, exec, { action, detail: describe() });
    return decision.allowed
      ? undefined
      : { executed: false, status: 'confirmation_denied', code: decision.code };
  };

  register({
    name: 'browser_status',
    description:
      '查看内嵌浏览器当前状态。超时后可复查原自有标签一次，不刷新或重放。仅新版普通导航确已结束、原页同源就绪时恢复后续控制；检查不授权写入。',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    async execute(args, exec) {
      const sessionId = sessionOf(exec);
      const blocked = () => bridge.hasBlockingUnknown?.(sessionId) ?? bridge.hasUnknown?.(sessionId);
      const recheckBlocked = async () => {
        const observedPage = await panelControl.observeBlockedPage?.(exec, exec?.[requestedTab]);
        const continued = observedPage?.phase === 'ready'
          ? await panelControl.continueObservedNavigation?.(exec, observedPage) : null;
        if (continued?.continued === true && !blocked()) {
          return {
            attached: true,
            responsive: true,
            ready: true,
            phase: 'ready',
            page: { id: observedPage.tabId, sessionId, url: observedPage.origin, loading: false },
            observedPage,
            priorOutcome: 'unknown',
            continuation: 'future-only',
          };
        }
        return {
          attached: Boolean(observedPage || bridge.hasRegistrationFor?.(sessionId)),
          responsive: Boolean(observedPage),
          ready: false,
          phase: 'outcome-unknown',
          page: null,
          priorOutcome: 'unknown',
          ...(observedPage ? { observedPage } : {}),
        };
      };
      if (blocked()) return recheckBlocked();
      let attached = bridge.attachedTo(sessionId);
      // Registration is liveness, not page readiness. A refusal is a reply too.
      let responsive = false;
      let phase = 'unprobed';
      let page = null;
      let pageError;
      if (attached) {
        try {
          // A status probe is deliberately read-only at the control plane, with the
          // same caller/session/tab/signal binding and no wait for a missing pane.
          const value = await bridge.call(
            'state',
            exec?.[requestedTab] === undefined ? {} : { tabId: exec[requestedTab] },
            {
              panelWaitMs: 0,
              waitForPanel: false,
              timeoutMs: 3000,
              sessionId,
              signal: exec?.signal,
            },
          );
          responsive = true;
          phase = 'invalid-state';
          if (publicUnknown(value)) {
            phase = 'outcome-unknown';
          } else if (ownData(value, 'status') === 'navigation_pending') {
            if (coldNavigationNotice(value)?.sessionId !== sessionId) throw toolError('INVALID_RESULT');
            phase = 'navigation-pending';
          } else if (isWaiting(value, sessionId)) {
            // A cold, not-admitted operation is neither ready nor malformed page
            // JSON. No queued/started business effect may be reclassified here.
            phase = 'waiting-for-session';
          } else {
            const readyState = ownData(value, 'readyState');
            const pageSession = ownData(value, 'sessionId');
            if (
              !publicOrigin(ownData(value, 'url')) ||
              typeof ownData(value, 'title') !== 'string' ||
              (readyState !== undefined &&
                !['loading', 'interactive', 'complete'].includes(readyState)) ||
              (pageSession !== undefined && pageSession !== sessionId)
            ) throw toolError('INVALID_RESULT');
            page = value;
            phase = ownData(value, 'loading') === true ? 'page-loading' : 'ready';
          }
        } catch (error) {
          const code = publicCode(ownData(error, 'code', false));
          if (!responsive) {
            responsive = code === 'PANEL_ERROR';
            if (
              (bridge.hasBlockingUnknown?.(sessionId) ?? bridge.hasUnknown?.(sessionId)) ||
              ['RESULT_UNKNOWN', 'OUTCOME_UNKNOWN', 'CAPTURE_RESULT_UNKNOWN'].includes(code)
            ) phase = 'outcome-unknown';
            else if (responsive) phase = 'rejected';
            else if (['TIMEOUT', 'PANEL_NOT_OPEN'].includes(code)) phase = 'unresponsive';
            else phase = 'probe-error';
          }
          if (phase === 'invalid-state') pageError = INVALID_PAGE;
          else if (code === 'TIMEOUT' && phase === 'unresponsive') pageError = STATE_TIMEOUT;
          else pageError = errorMessage(error);
        }
      }
      if (blocked() || phase === 'outcome-unknown') return recheckBlocked();
      // A panel can disappear while the bounded probe is in flight.
      attached = bridge.attachedTo(sessionId);
      if (!attached && phase !== 'outcome-unknown') phase = 'disconnected';
      const ready = attached && phase === 'ready';
      return { attached, responsive, ready, phase, page, pageError };
    },
  });

  register({
    name: 'browser_diagnose',
    description:
      '独立读取当前真实会话的精确客户端与收据元数据；不读取网页、不进入网页队列、不证明就绪、不取消、恢复、清除或重放操作。',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    async execute(args, exec) {
      sessionOf(exec);
      if (args && Object.keys(args).length) throw toolError('DIAGNOSE_ARGUMENTS');
      if (typeof panelControl.diagnose !== 'function') return { ok: false, code: 'CONTROL_UNAVAILABLE', observationOnly: true };
      return panelControl.diagnose(exec);
    },
  });

  register({
    name: 'browser_resume_readonly',
    description:
      '显式续接本会话已结束且有新策略证明的只读等待；先核对精确身份并请求用户确认可信站点。旧结果仍未知，不取消、不清证据、不重放原操作；旧版本、写操作或缺证拒绝。',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    async execute(args, exec) {
      const sessionId = sessionOf(exec);
      if (exec?.agent?.id !== sessionId) throw toolError('SESSION_REQUIRED');
      if (args && Object.keys(args).length) throw toolError('RESUME_ARGUMENTS');
      const denied = (code) => ({ ok: false, continued: false, code });
      if (exec?.signal?.aborted) return denied('ABORTED');
      if (
        typeof panelControl.previewReadonly !== 'function' ||
        typeof panelControl.resumeReadonly !== 'function'
      ) return denied('CONTROL_UNAVAILABLE');
      const fields = [
        'ok',
        'eligible',
        'hostInstanceId',
        'sessionId',
        'panelId',
        'generationId',
        'commandId',
        'policyVersion',
        'origin',
        'tabId',
        'continuationEpoch',
        'deadlineAt',
      ];
      const info = navigationData(await panelControl.previewReadonly(exec), fields);
      const id = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{8,100}$/.test(value);
      const canonicalOrigin =
        typeof info?.origin === 'string' && publicOrigin(info.origin) === info.origin;
      if (
        !info ||
        info.ok !== true ||
        info.eligible !== true ||
        info.sessionId !== sessionId ||
        info.policyVersion !== 'host-paced-fixed-probe-v1' ||
        !canonicalOrigin ||
        !['hostInstanceId', 'panelId', 'generationId', 'commandId'].every((key) => id(info[key])) ||
        typeof info.tabId !== 'string' ||
        !info.tabId ||
        info.tabId.length > 200 ||
        !Number.isSafeInteger(info.continuationEpoch) ||
        info.continuationEpoch < 0 ||
        !Number.isSafeInteger(info.deadlineAt) ||
        info.deadlineAt < 0
      ) return denied('PROOF_UNAVAILABLE');
      // Every field is a primitive. Retain the exact consent snapshot, never a
      // mutable preview object or a later command selected after the human wait.
      const expected = Object.freeze(info);
      if (exec?.signal?.aborted) return denied('ABORTED');
      const permission = await confirmAction(ctx, exec, {
        action: '续接本会话已结束的只读等待',
        detail: `站点：${expected.origin}\n仅在你确认此站点可信时允许。继续控制原自有标签；旧操作结果仍未知，不清证据、不重放等待或任何保存。此确认不证明旧保存成功，也不授权重复提交。`,
      });
      if (!permission.allowed || exec?.signal?.aborted) return denied(exec?.signal?.aborted ? 'ABORTED' : 'DENIED');
      const result = await panelControl.resumeReadonly(exec, expected);
      if (result?.ok === true && result.continued === true) return { ...result, oldResult: 'unknown', ready: false };
      return result?.ok === false ? result : denied('CONTROL_UNAVAILABLE');
    },
  });

  register({
    name: 'browser_resume_navigation',
    description:
      '显式续接本会话有新策略私有证明且已结束的原自有标签导航；先核对精确身份并确认可信站点。旧结果仍未知，不导航、不清证据、不重放业务；旧NAV、其它方法或缺证拒绝。',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    async execute(args, exec) {
      const sessionId = sessionOf(exec);
      if (exec?.agent?.id !== sessionId) throw toolError('SESSION_REQUIRED');
      if (args && (typeof args !== 'object' || Array.isArray(args) || Reflect.ownKeys(args).length)) throw toolError('RESUME_ARGUMENTS');
      const denied = (code) => ({ ok: false, continued: false, code });
      if (exec?.signal?.aborted) return denied('ABORTED');
      if (
        typeof panelControl.previewNavigation !== 'function' ||
        typeof panelControl.resumeNavigation !== 'function'
      ) return denied('CONTROL_UNAVAILABLE');
      const fields = [
        'ok',
        'eligible',
        'hostInstanceId',
        'sessionId',
        'panelId',
        'generationId',
        'commandId',
        'policyVersion',
        'origin',
        'tabId',
        'continuationEpoch',
        'deadlineAt',
      ];
      const info = navigationData(await panelControl.previewNavigation(exec), fields);
      const id = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{8,100}$/.test(value);
      const canonicalOrigin =
        typeof info?.origin === 'string' && publicOrigin(info.origin) === info.origin;
      if (
        !info ||
        info.ok !== true ||
        info.eligible !== true ||
        info.sessionId !== sessionId ||
        info.policyVersion !== NAVIGATION_ADMISSION_POLICY ||
        !canonicalOrigin ||
        !['hostInstanceId', 'panelId', 'generationId', 'commandId'].every((key) => id(info[key])) ||
        typeof info.tabId !== 'string' ||
        !/^[A-Za-z0-9_-]{1,200}$/.test(info.tabId) ||
        !Number.isSafeInteger(info.continuationEpoch) ||
        info.continuationEpoch < 1 ||
        !Number.isSafeInteger(info.deadlineAt) ||
        info.deadlineAt < 0
      ) return denied('PROOF_UNAVAILABLE');
      const expected = Object.freeze(info);
      if (exec?.signal?.aborted) return denied('ABORTED');
      const permission = await confirmAction(ctx, exec, {
        action: '续接本会话已结束的原自有标签导航',
        detail: `站点：${expected.origin}\n仅在你确认此站点可信时允许。只续接未来控制；旧导航与任何旧保存结果仍未知，不清证据、不重放导航或业务。此确认不证明旧操作成功，也不授权重复提交。`,
      });
      if (!permission.allowed || exec?.signal?.aborted) return denied(exec?.signal?.aborted ? 'ABORTED' : 'DENIED');
      const result = await panelControl.resumeNavigation(exec, expected);
      if (result?.ok === true && result.continued === true) {
        return {
          ...result,
          oldResult: 'unknown',
          oldResultUnknown: true,
          noReplay: true,
          ready: false,
        };
      }
      return result?.ok === false ? result : denied('CONTROL_UNAVAILABLE');
    },
  });

  register({
    name: 'browser_open_panel',
    description:
      '在 DSH 右侧栏打开「浏览器」标签页。面板已经打开时不做任何事。agent 需要在用户没打开浏览器时自行打开时调用。',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: '可选：打开面板后直接加载这个地址。' },
      },
      additionalProperties: false,
    },
    async execute(args, exec) {
      if (args.url) return run('tabNew', { url: normalizeAddress(args.url) }, { forcePanel: true }, exec);
      const tabs = await run('tabs', {}, { forcePanel: true }, exec);
      if (publicUnknown(tabs) || isWaiting(tabs, sessionOf(exec))) return tabs;
      if (Array.isArray(tabs?.tabs) && tabs.tabs.length) {
        const sessionId = sessionOf(exec);
        if (
          tabs.tabs.length > 128 ||
          tabs.tabs.some(
            (tab) =>
              !tab ||
              tab.sessionId !== sessionId ||
              typeof tab.id !== 'string' ||
              !tab.id ||
              tab.id.length > 200,
          )
        ) throw toolError('TAB_INVENTORY_INVALID');
        return {
          opened: true,
          reused: true,
          sessionId,
          ...(tabs.tabs.length === 1 ? { tabId: tabs.tabs[0].id } : {}),
          tabs: tabs.tabs,
          reason: '已连接当前会话原有的插件标签；未新建、切换或接管标签，页面就绪需另行检查。',
        };
      }
      return run('tabNew', {}, { forcePanel: true }, exec);
    },
  });

  register({
    name: 'browser_navigate',
    description:
      '在本会话的自有侧栏标签打开网址。冷首航只确认地址栏已提交一次（navigation_submitted），不确认已加载；用 browser_status 核对该标签，勿重提。主机名不带协议时按 https 处理。',
    parameters: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: '要打开的地址，例如 https://example.com 或 example.com',
        },
      },
      required: ['url'],
      additionalProperties: false,
    },
    async execute(args, exec) {
      const url = normalizeAddress(args.url);
      if (url === undefined) throw toolError('ADDRESS_REQUIRED');
      return run('navigate', { url }, { statusContinuation: true }, exec);
    },
  });

  register({
    name: 'browser_back',
    description: '在浏览器历史中后退一页。',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    async execute(args, exec) {
      return run('back', {}, undefined, exec);
    },
  });

  register({
    name: 'browser_forward',
    description: '在浏览器历史中前进一页。',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    async execute(args, exec) {
      return run('forward', {}, undefined, exec);
    },
  });

  register({
    name: 'browser_reload',
    description: '刷新当前页面。',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    async execute(args, exec) {
      return run('reload', {}, undefined, exec);
    },
  });

  register({
    name: 'browser_snapshot',
    description:
      '读取当前页面的无障碍快照：每个可交互元素（链接、按钮、输入框、下拉框）都有稳定的 ref，后续 browser_click / browser_type 用 ref 定位。这是理解页面结构的主要方式。',
    parameters: {
      type: 'object',
      properties: {
        maxNodes: {
          type: 'number',
          description: `最多返回多少个节点，默认 ${cfg.maxSnapshotNodes}。`,
        },
      },
      additionalProperties: false,
    },
    async execute(args, exec) {
      return run('snapshot', { maxNodes: args.maxNodes ?? cfg.maxSnapshotNodes }, undefined, exec);
    },
  });

  register({
    name: 'browser_read_text',
    description: '读取页面的可见文本（正文）。比快照更适合阅读文章、表格、列表等内容。',
    parameters: {
      type: 'object',
      properties: {
        selector: { type: 'string', description: 'CSS 选择器；省略时读取整个页面正文。' },
        maxChars: { type: 'number', description: `最多返回多少字符，默认 ${cfg.maxTextChars}。` },
      },
      additionalProperties: false,
    },
    async execute(args, exec) {
      return run(
        'readText',
        { selector: args.selector, maxChars: args.maxChars ?? cfg.maxTextChars },
        undefined,
        exec,
      );
    },
  });

  register({
    name: 'browser_eval',
    description: '兼容工具：隐私版始终拒绝执行任意网页脚本。请改用快照或可见正文。',
    parameters: {
      type: 'object',
      properties: {
        expression: { type: 'string', description: '废弃兼容参数；不会读取或执行，请勿传入。' },
      },
      additionalProperties: false,
    },
    async execute() {
      return { executed: false };
    },
  });

  register({
    name: 'browser_click',
    description:
      '点击页面元素。用 ref（来自 browser_snapshot）或 selector 指定目标，也可以用 x/y 视口坐标。点击真实发生在页面上，用户能在面板里看到。',
    parameters: {
      type: 'object',
      properties: {
        ref: { type: 'string', description: '元素引用，来自 browser_snapshot 的 ref 字段。' },
        selector: { type: 'string', description: 'CSS 选择器，ref 不可用时使用。' },
        x: { type: 'number', description: '视口 X 坐标（配合 y）。' },
        y: { type: 'number', description: '视口 Y 坐标（配合 x）。' },
        ...SENSITIVE_PARAM,
      },
      additionalProperties: false,
    },
    async execute(args, exec) {
      const { ref, selector, x, y, sensitive } = args;
      const params = { ref, selector, x, y };
      const refused = await guard(
        exec,
        sensitive,
        '点击页面元素',
        () => `目标类别：${targetCategory(params)}`,
      );
      if (refused) return refused;
      return run('click', params, undefined, exec);
    },
  });

  register({
    name: 'browser_type',
    description:
      '在输入框里输入文本（默认先清空原有内容）。用 ref 或 selector 指定输入框。会真实输入到页面并触发页面自己的 input/change 事件。',
    parameters: {
      type: 'object',
      properties: {
        ref: { type: 'string', description: '输入框引用，来自 browser_snapshot。' },
        selector: { type: 'string', description: 'CSS 选择器。' },
        text: { type: 'string', description: '要输入的文本。' },
        clear: { type: 'boolean', description: '是否先清空原有内容，默认 true。' },
        ...SENSITIVE_PARAM,
      },
      required: ['text'],
      additionalProperties: false,
    },
    async execute(args, exec) {
      const { ref, selector, text, clear, sensitive } = args;
      const params = { ref, selector, text, clear };
      const refused = await guard(
        exec,
        sensitive,
        '在页面输入文本',
        () => `目标类别：${targetCategory(params)}\n字符数：${characterCount(text)}`,
      );
      if (refused) return refused;
      return run('type', params, undefined, exec);
    },
  });

  register({
    name: 'browser_press',
    description:
      '按下键盘按键（例如 Enter、Tab、Escape、ArrowDown）。Enter 在表单里会触发表单提交。',
    parameters: {
      type: 'object',
      properties: {
        key: { type: 'string', description: '按键名，例如 Enter / Tab / Escape / ArrowDown。' },
        ref: { type: 'string', description: '可选：把按键发给指定元素，省略时发给当前焦点元素。' },
        selector: { type: 'string', description: '可选：用 CSS 选择器指定接收按键的元素。' },
        x: { type: 'number', description: '可选：按视口坐标定位接收按键的元素。' },
        y: { type: 'number', description: '可选：按视口坐标定位接收按键的元素。' },
        ...SENSITIVE_PARAM,
      },
      required: ['key'],
      additionalProperties: false,
    },
    async execute(args, exec) {
      const { key, ref, selector, x, y, sensitive } = args;
      const refused = await guard(exec, sensitive, '发送页面按键', () =>
        (key === 'Enter' ? '按键类型：确认键，可能提交表单。' : '按键内容不显示。'));
      if (refused) return refused;
      return run('press', { key, ref, selector, x, y }, undefined, exec);
    },
  });

  register({
    name: 'browser_select',
    description: '在下拉框（select）里选择一个选项，按 value 或显示文本匹配。',
    parameters: {
      type: 'object',
      properties: {
        ref: { type: 'string', description: '下拉框引用，来自 browser_snapshot。' },
        selector: { type: 'string', description: 'CSS 选择器。' },
        value: { type: 'string', description: '选项的 value。' },
        label: { type: 'string', description: '选项的显示文本（value 不可用时使用）。' },
        ...SENSITIVE_PARAM,
      },
      additionalProperties: false,
    },
    async execute(args, exec) {
      const { ref, selector, value, label, sensitive } = args;
      const params = { ref, selector, value, label };
      const refused = await guard(
        exec,
        sensitive,
        '选择下拉选项',
        () => `目标类别：${targetCategory(params)}；选项的值和文字不显示。`,
      );
      if (refused) return refused;
      return run('select', params, undefined, exec);
    },
  });

  register({
    name: 'browser_hover',
    description: '把鼠标移到元素上，用于触发悬停菜单或提示。',
    parameters: {
      type: 'object',
      properties: {
        ref: { type: 'string', description: '元素引用。' },
        selector: { type: 'string', description: 'CSS 选择器。' },
        x: { type: 'number', description: '视口 X 坐标。' },
        y: { type: 'number', description: '视口 Y 坐标。' },
      },
      additionalProperties: false,
    },
    async execute(args, exec) {
      return run(
        'hover',
        { ref: args.ref, selector: args.selector, x: args.x, y: args.y },
        undefined,
        exec,
      );
    },
  });

  register({
    name: 'browser_scroll',
    description: '滚动页面。可以按像素滚动，也可以滚到某个元素。滚动会真实发生在面板里。',
    parameters: {
      type: 'object',
      properties: {
        dy: { type: 'number', description: '垂直滚动像素，正数向下，默认 600。' },
        dx: { type: 'number', description: '水平滚动像素。' },
        ref: { type: 'string', description: '可选：滚到这个元素。' },
      },
      additionalProperties: false,
    },
    async execute(args, exec) {
      return run(
        'scroll',
        {
          dy: args.dy === undefined ? 600 : args.dy,
          dx: args.dx,
          ref: args.ref,
        },
        undefined,
        exec,
      );
    },
  });

  register({
    name: 'browser_wait',
    description:
      '等待页面出现某个选择器或某段文本，用于等待导航、加载、异步渲染完成。超时返回 matched:false，不抛错。',
    parameters: {
      type: 'object',
      properties: {
        selector: { type: 'string', description: '等待这个选择器出现。' },
        text: { type: 'string', description: '等待页面包含这段文本。' },
        state: {
          type: 'string',
          enum: ['visible', 'attached'],
          description: '选择器的状态要求，默认 attached。',
        },
        timeoutMs: { type: 'number', description: `超时毫秒，默认 ${cfg.waitTimeoutMs}。` },
      },
      additionalProperties: false,
    },
    async execute(args, exec) {
      return run(
        'wait',
        {
          selector: args.selector,
          text: args.text,
          state: args.state,
          timeoutMs: args.timeoutMs ?? cfg.waitTimeoutMs,
        },
        undefined,
        exec,
      );
    },
  });

  register({
    name: 'browser_screenshot',
    description: `只对本会话已有的精确自有视口进行原生 PNG 截图。安全预检后始终确认一次，不展开、不切页、不抢焦点；原生未确认结束前不可再次截图。${
      CAPTURE_RETENTION
    }`,
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    async execute(args, exec) {
      const sessionId = sessionOf(exec);
      const unavailable = (code) => ({
        executed: false,
        captured: false,
        status: 'capture_unavailable',
        sessionId,
        code,
      });
      if (exec?.signal?.aborted) return unavailable('ABORTED');
      if (Reflect.ownKeys(args).some((key) => key !== 'tabId')) return unavailable('INVALID_COMMAND');
      // Do not use run(): generic ensurePanel can reveal UI. This inspection
      // does not enqueue web work or request native pixels.
      if (typeof panelControl.prepareCapture !== 'function') return unavailable('CAPTURE_UNAVAILABLE');
      const explicitTab = exec?.[requestedTab];
      const prepared = await panelControl.prepareCapture(exec, explicitTab);
      const tabId = ownData(prepared, 'tabId');
      const origin = ownData(prepared, 'origin');
      const preparation = ownData(prepared, 'preparation');
      if (exec?.signal?.aborted) return unavailable('ABORTED');
      if (ownData(prepared, 'ok') !== true) return unavailable(publicCode(ownData(prepared, 'code')) ?? 'CAPTURE_UNAVAILABLE');
      if (
        ownData(prepared, 'sessionId') !== sessionId ||
        typeof tabId !== 'string' ||
        !tabId ||
        tabId.length > 200 ||
        (explicitTab !== undefined && explicitTab !== tabId) ||
        typeof origin !== 'string' ||
        publicOrigin(origin) !== origin ||
        !preparation ||
        typeof preparation !== 'object' ||
        Array.isArray(preparation)
      ) return unavailable('PROOF_UNAVAILABLE');
      // The consent summary and call below use the same captured primitives and
      // the identical opaque one-use preparation. Never inspect again or retry.
      const expected = Object.freeze({ sessionId, tabId, origin, preparation });
      const consent = await confirmCaptureOnce(ctx, exec, expected.origin);
      if (exec?.signal?.aborted) return unavailable('ABORTED');
      if (consent !== true) return unavailable(consent);
      const captured = await bridge.call(
        'capture',
        { tabId: expected.tabId },
        {
          sessionId: expected.sessionId,
          signal: exec?.signal,
          waitForPanel: false,
          capturePreparation: expected.preparation,
        },
      );
      const unknown = publicUnknown(captured);
      const code = publicCode(ownData(captured, 'code'));
      // A private, terminal no-invoke DTO can reference older unknown work, but
      // never reclassify an explicitly unknown outcome of this screenshot.
      const olderUnknown =
        code === 'OUTCOME_UNKNOWN' &&
        ownData(captured, 'status') === undefined &&
        ownData(captured, 'outcomeUnknown') !== true;
      if (unknown && !olderUnknown) return unknown;
      if (isWaiting(captured, sessionId)) return captured;
      if (ownData(captured, 'executed') === false && ownData(captured, 'captured') === false) {
        return unavailable(code ?? 'CAPTURE_UNAVAILABLE');
      }
      if (unknown) return unknown;
      if (
        ownData(captured, 'captureKind') !== 'native-viewport' ||
        ownData(captured, 'tag') !== 'viewport'
      ) {
        throw toolError('CAPTURE_INVALID_RESULT');
      }
      return { ...saveScreenshot(captured, imageDir), captureKind: 'native-viewport' };
    },
  });

  register({
    name: 'browser_tabs',
    description: '列出右侧栏里打开的所有浏览器标签页。',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    async execute(args, exec) {
      return run('tabs', {}, undefined, exec);
    },
  });

  register({
    name: 'browser_tab_new',
    description: '在右侧栏新建一个浏览器标签页，可选地直接打开一个地址。',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: '要打开的地址；省略时打开空白页。' },
        activate: { type: 'boolean', description: '是否切换到这个新标签页，默认 true。' },
      },
      additionalProperties: false,
    },
    async execute(args, exec) {
      return run(
        'tabNew',
        { url: args.url, activate: args.activate !== false },
        { forcePanel: true },
        exec,
      );
    },
  });

  register({
    name: 'browser_tab_close',
    description: '关闭明确指定的、本会话本插件创建的标签页；不接管或关闭人工及其它会话标签。',
    parameters: {
      type: 'object',
      properties: {},
      required: ['tabId'],
      additionalProperties: false,
    },
    async execute(args, exec) {
      if (!args.tabId) throw toolError('TAB_REQUIRED');
      return run('tabClose', { tabId: args.tabId }, undefined, exec);
    },
  });

  register({
    name: 'browser_tab_activate',
    description: '切换到明确指定的、本会话本插件创建的标签页；不切换人工或其它会话标签。',
    parameters: {
      type: 'object',
      properties: {},
      required: ['tabId'],
      additionalProperties: false,
    },
    async execute(args, exec) {
      if (!args.tabId) throw toolError('TAB_REQUIRED');
      return run('tabActivate', { tabId: args.tabId }, undefined, exec);
    },
  });

  register({
    name: 'browser_upload',
    description: '兼容工具：隐私版始终拒绝本机文件上传；不会读取提供的路径。',
    parameters: {
      type: 'object',
      properties: {
        files: {
          type: 'array',
          items: { type: 'string' },
          description: '废弃兼容参数；请勿传入本机路径。',
        },
        ref: { type: 'string', description: '文件输入框的 ref。' },
        selector: { type: 'string', description: '文件输入框的 CSS 选择器。' },
      },
      additionalProperties: false,
    },
    async execute() {
      return { executed: false };
    },
  });

  register({
    name: 'browser_downloads',
    description: '兼容工具：隐私版始终拒绝列出本机下载文件。',
    parameters: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: '废弃兼容参数；不会列出文件。' },
      },
      additionalProperties: false,
    },
    async execute() {
      return { executed: false };
    },
  });

  register({
    name: 'browser_confirm',
    description:
      '向用户提出一次通用确认，不回显参数，也不会授权另一项工具调用。请事先在对话中说明需确认的动作。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', description: '兼容参数，不显示给用户。' },
        detail: { type: 'string', description: '兼容参数，不显示给用户；请勿传入敏感内容。' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    async execute(_args, exec) {
      return confirmAction(ctx, exec, {
        action: '确认浏览器操作意向',
        detail: '请仅按你已知晓的上下文决定。此次问询不执行网页操作，也不会授权后续工具调用。',
      });
    },
  });

  register({
    name: 'browser_reset_profile',
    description:
      '清空内嵌浏览器的浏览数据（Cookie、缓存、登录态）。DSH 未向插件开放浏览器会话的清理接口，因此本工具只给出操作指引，需要用户在 DSH 里手动清除。',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    async execute() {
      return {
        executed: false,
        reason: 'DSH 未向插件开放清除浏览器会话的接口',
        howTo: [
          '在侧栏对应站点手动退出登录；本插件不读取或清除 Cookie',
          '官方侧栏在同工作区共享进程生命周期内存存储；关闭单个标签页不等于退出登录',
          '完全退出并重新启动 DSH 可重新创建该内存分区；截图目录不是登录资料目录',
        ],
      };
    },
  });
  return registeredTools;
}

/** Tool names, used for startup logging and tests. */
export function browserToolNames() {
  return [
    'browser_status',
    'browser_diagnose',
    'browser_resume_readonly',
    'browser_resume_navigation',
    'browser_open_panel',
    'browser_navigate',
    'browser_back',
    'browser_forward',
    'browser_reload',
    'browser_snapshot',
    'browser_read_text',
    'browser_eval',
    'browser_click',
    'browser_type',
    'browser_press',
    'browser_select',
    'browser_hover',
    'browser_scroll',
    'browser_wait',
    'browser_screenshot',
    'browser_tabs',
    'browser_tab_new',
    'browser_tab_close',
    'browser_tab_activate',
    'browser_upload',
    'browser_downloads',
    'browser_confirm',
    'browser_reset_profile',
  ];
}
