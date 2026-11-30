/** Model-visible projections only. Never feed these DTOs back to the bridge. */
import {
  NAVIGATION_ADMISSION_POLICY,
  NAVIGATION_POLICY_VERSION,
} from './navigation-continuation.js';
import { READONLY_PROBE_POLICY } from './readonly-continuation.js';

export const RUNTIME_BUILD = '0.3.0-privacy.3.rc5fix.4';
const RECOVERY = 'native-deadline-receipts-v1';
const CONTROL = 'session-owned-background-v1';
const CAPTURE_POLICY = 'native-capture-lane-v1';

const KNOWN_MESSAGES = Object.freeze({
  SESSION_REQUIRED: '浏览器操作缺少一致的真实会话标识；不会使用默认或父会话。',
  NOT_CURRENT_SESSION: '请求会话与真实发起会话不一致；不会跨会话执行。',
  SESSION_UNMOUNTED:
    '目标会话尚无已初始化的自有浏览器页面；网页命令未发送。首次初始化后可继续，不会切换当前界面或自动重放操作。',
  INVALID_TAB: '无效标签 ID。',
  TAB_REQUIRED: '必须明确提供 tabId。',
  TAB_INVENTORY_INVALID: '已有标签的会话归属元数据无效。',
  INVALID_ADDRESS: '只允许有效且不含嵌入凭据的 HTTP(S) 页面地址。',
  ADDRESS_REQUIRED: 'url 不能为空。',
  DIAGNOSE_ARGUMENTS: '诊断不接受目标、恢复、清除、取消或重放选项。',
  RESUME_ARGUMENTS: '续接不接受目标、强制、清除、取消或重放选项。',
  INVALID_COMMAND: '浏览器命令或参数无效。',
  COMMAND_TOO_LARGE: '浏览器参数超过限制。',
  INVALID_RESULT: '浏览器结果为空、无效或与当前会话不一致；不能据此确认是否已执行。',
  RESULT_TOO_LARGE: '侧栏结果超过限制；不能据此确认是否已执行。',
  CONTROL_UNAVAILABLE: '独立侧栏控制不可用或返回无效结果。',
  CONTROL_TIMEOUT: '独立侧栏控制未在时限内回应。',
  HEALTH_UNCONFIRMED: '侧栏未通过真实往返确认；不会排入网页操作。',
  NATIVE_UNAVAILABLE: '当前原生侧栏控制不可用。',
  DRIVER_BUSY: '当前会话仍有未完成或结果未知的操作；不会取消或重放。',
  DRIVER_STOPPED: '浏览器控制已停止；不能据此推定已领取的操作未执行。',
  CLOSED: '浏览器桥接已关闭；不能据此推定已领取的操作未执行。',
  PANEL_NOT_OPEN: '当前会话没有可用的侧栏连接，或命令在原时限内未被领取；不会自动重放。',
  PANEL_DISCONNECTED: '原侧栏连接已断开；已领取的操作结果可能未知，不要重放。',
  PANEL_MISMATCH: '原侧栏面板标识不匹配。',
  PANEL_ERROR: '侧栏拒绝操作或操作失败；具体详情未返回。不能据此确认未执行，请勿自动重放。',
  NAVIGATION_PENDING: '首航已提交，页面尚未核实；只用 browser_status 检查，不展开或重复提交。',
  NAVIGATION_INTERRUPTED: 'Electron 报告导航被中断，不能确认页面加载结果；不会自动重试。',
  NAVIGATION_DNS_FAILED: 'Electron 报告域名解析失败；请检查 DNS，不会自动重试。',
  NAVIGATION_CONNECTION_FAILED: 'Electron 报告连接被拒绝或重置；请检查网络，不会自动重试。',
  NAVIGATION_NETWORK_TIMEOUT: 'Electron 报告网络请求超时（不是插件等待截止）；不会自动重试。',
  NAVIGATION_PROXY_FAILED: 'Electron 报告代理连接或隧道失败；请检查系统代理，不会自动重试。',
  NAVIGATION_TLS_FAILED: 'Electron 报告 TLS 或证书错误；不应关闭证书验证，不会自动重试。',
  NAVIGATION_NATIVE_REJECTED: 'Electron 拒绝了原生导航，未提供可安全识别的错误码；不会自动重试。',
  QUEUE_FULL: '浏览器命令队列已满。',
  RECEIPT_LIMIT: '浏览器收据已达安全上限；不会清除未知证据。',
  TIMEOUT:
    '浏览器操作超时，旧结果未知。用 browser_status 复查原标签一次；不要刷新或重试提交。',
  RESULT_UNKNOWN:
    '浏览器操作结果未知。用 browser_status 复查原标签一次；回执用 browser_diagnose 查看。不重放。',
  OUTCOME_UNKNOWN:
    '上次操作结果仍未知。用 browser_status 复查原标签一次，不取消或重放操作。',
  PROOF_UNAVAILABLE: '缺少可验证的原会话精确证明；不会使用其它目标。',
  ABORTED: '等待已取消；若操作已被领取，不能据此认定未执行或重放。',
  DENIED: '用户没有允许本次操作。',
  NO_CONFIRMATION_CHANNEL: '没有可用的用户确认通道，未发起本次操作。',
  CONFIRMATION_FAILED: '确认过程未完成，未发起本次操作。',
  CAPTURE_UNAVAILABLE:
    '原生截图不可用：需要已初始化且仍有可核对视口的自有标签。不会展开、切页或抢焦点。',
  CAPTURE_NOT_VISIBLE: '目标不是当前可核对的自有视口；不会展开、切页或抢焦点。',
  CAPTURE_PENDING: '仍有原生截图未确认结束；不会并发截图、取消或重放。',
  CAPTURE_LIMIT: '截图收据已达安全上限；不会清除未知证据。',
  CAPTURE_NOT_EXECUTED: '截图未获原生准入，已知未执行；不会自动重放。',
  CAPTURE_RESULT_UNKNOWN:
    '本次原生截图结果未知，图片导出已撤销；原生是否结束以独立诊断元数据为准。未取消或重放，原生未结束前禁止再次截图。',
  CAPTURE_INVALID_RESULT: '宿主没有提供有效的原生视口截图；未保存图片。',
  CAPTURE_INVALID_PNG: '原生截图 PNG 格式、尺寸或校验无效；未保存图片。',
  CAPTURE_STORAGE_FAILED: '无法在专用用户私有截图目录安全保存 PNG。',
});
const VISIBILITY_GATES =
  'SID_NOT_MOUNTED TAB_NOT_ACTIVE SIDEBAR_COLLAPSED GLOBAL_PANEL_OPEN SID_NOT_CURRENT DOCUMENT_HIDDEN INVALID_VIEWPORT ANCESTOR_DETACHED ANCESTOR_HIDDEN ANCESTOR_ARIA_HIDDEN ANCESTOR_DISPLAY_NONE ANCESTOR_VISIBILITY_HIDDEN ROOT_BOX BODY_BOX NATIVE_BOX'.split(
    ' ',
  );
const VISIBILITY_CODES = new Set(VISIBILITY_GATES.map((gate) => `CAPTURE_NOT_VISIBLE_V18_${gate}`));
const GENERIC_ERROR = '浏览器工具失败；具体详情未返回。不能据此确认未执行，请勿自动重放。';
export const INVALID_PAGE = '侧栏返回的页面状态为空或无效。';
export const STATE_TIMEOUT = '当前会话侧栏未在 3 秒内回应状态探测。';
const EXACT_ERROR_MESSAGES = new Map([
  [
    'PANEL_ERROR',
    new Set([
      'Current browser URL belongs to the DSH application origin',
      'Requested browser tab is not owned by this driver and session',
      'Owned browser tab identity or session membership changed',
    ]),
  ],
  ['ABORTED', new Set(['工具等待已取消，但已领取的原生操作未被取消，结果未知；禁止自动重放。'])],
  [
    'CAPTURE_NOT_EXECUTED',
    new Set(
      'CAPABILITY_UNAVAILABLE PARAMETERS_REJECTED ORIGINAL_DEADLINE_REQUIRED INVALID_RECEIPT_DEADLINE INVALID_RECEIPT_BUDGET RECEIPT_MISMATCH ROOT_MISMATCH ROOT_UNAVAILABLE APPLICATION_POLICY PAGE_ADMISSION WORKER_UNAVAILABLE DRIVER_STOPPED CAPTURE_SLOT_PENDING OBSERVATION_DEADLINE RUNTIME_REDACTED GUARD_PROOF_UNAVAILABLE GUARD_CAPTURE_NOT_VISIBLE GUARD_CAPTURE_UNAVAILABLE GUARD_NATIVE_UNAVAILABLE GUARD_CAPTURE_PENDING GUARD_ABORTED GUARD_DRIVER_STOPPED GUARD_OUTCOME_UNKNOWN'
        .split(' ')
        .map(
          (label) =>
            `${KNOWN_MESSAGES.CAPTURE_NOT_EXECUTED} NEGATIVE_DIAGNOSTIC [HOST16_NEGATIVE_${label}]`,
        ),
    ),
  ],
]);
const SAFE_ERROR_TEXTS = new Set([
  ...Object.values(KNOWN_MESSAGES),
  GENERIC_ERROR,
  INVALID_PAGE,
  STATE_TIMEOUT,
  ...[...EXACT_ERROR_MESSAGES.values()].flatMap((messages) => [...messages]),
]);

export function ownData(value, key, enumerable = true) {
  if (value === null || typeof value !== 'object') return undefined;
  const field = Object.getOwnPropertyDescriptor(value, key);
  return field && (!enumerable || field.enumerable) && Object.hasOwn(field, 'value')
    ? field.value
    : undefined;
}

export function publicCode(value) {
  return typeof value === 'string' &&
    (Object.hasOwn(KNOWN_MESSAGES, value) || VISIBILITY_CODES.has(value))
    ? value
    : undefined;
}

export function codeMessage(code) {
  return VISIBILITY_CODES.has(code)
    ? KNOWN_MESSAGES.CAPTURE_NOT_VISIBLE
    : (KNOWN_MESSAGES[publicCode(code)] ?? GENERIC_ERROR);
}

export function errorMessage(error) {
  const code = publicCode(ownData(error, 'code', false));
  if (EXACT_ERROR_MESSAGES.has(code)) {
    const message = ownData(error, 'message', false);
    if (EXACT_ERROR_MESSAGES.get(code).has(message)) return message;
  }
  return codeMessage(code);
}

export function toolError(code) {
  return Object.assign(new Error(codeMessage(code)), { code });
}

export function redactToolError(error) {
  try {
    const code = publicCode(ownData(error, 'code', false));
    return Object.assign(new Error(errorMessage(error)), code === undefined ? {} : { code });
  } catch {
    return new Error(GENERIC_ERROR);
  }
}

/** HTTP(S) only: no path, query, fragment, userinfo or non-web scheme. */
export function publicOrigin(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 65_536) return undefined;
  try {
    const url = new URL(value);
    if (
      ['http:', 'https:'].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      url.origin.length <= 2048
    ) return url.origin;
  } catch {
    /* Malformed URLs are never echoed. */
  }
  return undefined;
}

const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const boolean = (value) => (typeof value === 'boolean' ? value : undefined);
const numeric = (value) =>
  (Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER ? value : undefined);
const count = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : undefined);
const text = (limit) => (value) => (typeof value === 'string' ? value.slice(0, limit) : undefined);
const match = (re) => (value) => (typeof value === 'string' && re.test(value) ? value : undefined);
const enumeration = (...values) => {
  const allowed = new Set(values);
  return (value) => (allowed.has(value) ? value : undefined);
};
const sessionToken = match(/^session-[A-Za-z0-9-]{8,100}$/);
const tabToken = match(/^[A-Za-z0-9_-]{1,200}$/);
const proofId = match(/^[A-Za-z0-9_-]{1,100}$/);
const ref = match(/^e[1-9][0-9]{0,8}$/);
const dimensions = (value) => (count(value) > 0 && value <= 16_384 ? value : undefined);
const filename = match(
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.png$/,
);
const allowedReadyState = enumeration('loading', 'interactive', 'complete');
const addRecord = (fields) => (value) => (record(value) ? pick(value, fields) : undefined);

function pick(value, fields) {
  const clean = {};
  if (!record(value)) return clean;
  for (const [key, validate] of Object.entries(fields)) {
    const field = validate(ownData(value, key));
    if (field !== undefined) clean[key] = field;
  }
  return clean;
}

const list = (limit, project) => (value) => {
  if (!Array.isArray(value)) return undefined;
  const clean = [];
  for (let index = 0; index < Math.min(value.length, limit); index++) {
    const entry = project(ownData(value, index));
    if (entry !== undefined) clean.push(entry);
  }
  return clean;
};
const viewport = addRecord({
  width: count,
  height: count,
  scrollX: numeric,
  scrollY: numeric,
  scrollWidth: count,
  scrollHeight: count,
});
const point = addRecord({ x: numeric, y: numeric });
const pageState = {
  url: (value) => (value === '' ? '' : publicOrigin(value)),
  readyState: allowedReadyState,
  viewport,
};
const tabState = {
  ...pageState,
  id: tabToken,
  tabId: tabToken,
  sessionId: sessionToken,
  background: boolean,
  backgroundReason: enumeration(
    'foreground',
    'global-panel',
    'other-conversation',
    'sidebar-transition',
  ),
  loading: boolean,
  canGoBack: boolean,
  canGoForward: boolean,
};

// DOM tags, ARIA roles and input types are categorical, not arbitrary attributes.
const tags =
  'a abbr address area article aside audio b bdi bdo blockquote body br button canvas caption circle cite code col colgroup data datalist dd del details dfn dialog div dl dt ellipse em fieldset figcaption figure footer form g h1 h2 h3 h4 h5 h6 header hgroup hr html i iframe img input ins kbd label legend li line main map mark math menu meter nav object ol optgroup option output p path picture polygon polyline pre progress q rect rp rt ruby s samp search section select slot small span strong sub summary sup svg table tbody td text textarea tfoot th thead time tr u ul use var video wbr'.split(
    ' ',
  );
const roles =
  'alert alertdialog application article banner blockquote button caption cell checkbox code columnheader combobox command complementary composite contentinfo definition deletion dialog directory document emphasis feed figure form generic grid gridcell group heading img input insertion landmark link list listbox listitem log main marquee math menu menubar menuitem menuitemcheckbox menuitemradio meter navigation none note option paragraph presentation progressbar radio radiogroup range region row rowgroup rowheader scrollbar search searchbox section sectionhead select separator slider spinbutton status strong subscript superscript switch tab table tablist tabpanel term textbox time timer toolbar tooltip tree treegrid treeitem widget window'.split(
    ' ',
  );
const targetFields = { ref, role: enumeration(...tags, ...roles), tag: enumeration(...tags) };
const target = addRecord(targetFields);
const clicked = (value) => boolean(value) ?? target(value);
const inputType = enumeration(
  'button',
  'checkbox',
  'color',
  'date',
  'datetime-local',
  'email',
  'file',
  'hidden',
  'image',
  'month',
  'number',
  'password',
  'radio',
  'range',
  'reset',
  'search',
  'submit',
  'tel',
  'text',
  'time',
  'url',
  'week',
);
const visible = text(240);
const snapshotNode = (value) => {
  if (!record(value)) return undefined;
  const node = pick(value, {
    ...targetFields,
    inputType,
    disabled: boolean,
    href: publicOrigin,
    url: publicOrigin,
  });
  // In particular, no value, ID/selector, title, arbitrary attributes, or secret-field labels.
  const name = ownData(value, 'name');
  if (node.inputType === 'hidden') return undefined;
  if (
    node.inputType === 'password' ||
    name === 'Sensitive field' ||
    ownData(value, 'value') === '[redacted]' ||
    ownData(value, 'sensitive') === true
  ) return { ...node, name: 'Sensitive field' };
  return { ...node, ...pick(value, { name: visible, text: visible }) };
};
const snapshotLinks = list(2000, (value) => {
  if (typeof value === 'string') return publicOrigin(value);
  if (!record(value)) return undefined;
  if (ownData(value, 'sensitive') === true || ownData(value, 'name') === 'Sensitive field') return pick(value, { ref });
  return pick(value, {
    ref,
    href: publicOrigin,
    url: publicOrigin,
    name: visible,
    label: visible,
    text: visible,
  });
});
const tabs = list(128, addRecord({ ...tabState, status: enumeration('navigation_submitted') }));
const navigationMethods = new Set(['browser_navigate', 'browser_open_panel', 'browser_tab_new']);

/** Only fixed labels and tab identity escape; a current-page check is separate. */
export function coldNavigationNotice(value) {
  const sessionId = sessionToken(ownData(value, 'sessionId'));
  const tabId = tabToken(ownData(value, 'tabId'));
  if (!sessionId || !tabId) return undefined;
  const status = ownData(value, 'status');
  if (status === 'navigation_pending' && ownData(value, 'executed') === false) {
    return { status, sessionId, tabId, executed: false, reason: '首航暂未核实就绪。本次命令未执行；只用 browser_status 核对原自有标签，不要重复导航。' };
  }
  if (status === 'navigation_submitted' && ownData(value, 'ready') === false) {
    return {
      status,
      sessionId,
      tabId,
      ready: false,
      ...pick(value, { opened: boolean }),
      reason: '地址栏已提交一次，未确认加载结果。请用 browser_status 单独核对原自有标签；不要重试提交。',
    };
  }
  return undefined;
}
const textOrFlag = (value) => (typeof value === 'string' ? true : boolean(value));
const pageProjections = new Map([
  [
    'browser_open_panel',
    (value) => ({
      ...pick(value, { ...tabState, opened: boolean, reused: boolean, tabs }),
      ...(ownData(value, 'reused') === true
        ? { reason: '已连接当前会话原有插件标签，未新建、切换或接管标签；页面就绪需另行检查。' }
        : {}),
    }),
  ],
  ...['browser_navigate', 'browser_back', 'browser_forward', 'browser_reload'].map((name) => [
    name,
    addRecord(tabState),
  ]),
  ['browser_tabs', addRecord({ tabs, activeTabId: tabToken })],
  ['browser_tab_new', addRecord({ ...tabState, opened: boolean })],
  ['browser_tab_close', addRecord({ closed: boolean, tabId: tabToken })],
  ['browser_tab_activate', addRecord({ activated: boolean, tabId: tabToken })],
  [
    'browser_snapshot',
    addRecord({ ...pageState, nodes: list(2000, snapshotNode), links: snapshotLinks }),
  ],
  [
    'browser_read_text',
    (value) => {
      const result = pick(value, { text: text(200_000), length: count, truncated: boolean });
      if (typeof ownData(value, 'text') === 'string' && ownData(value, 'text').length > 200_000) result.truncated = true;
      return result;
    },
  ],
  ['browser_click', addRecord({ ...pageState, clicked, href: publicOrigin })],
  ['browser_hover', addRecord({ hovered: point })],
  ['browser_scroll', addRecord(pageState)],
  ['browser_wait', addRecord({ ...pageState, matched: boolean, waitedMs: count })],
  ['browser_type', addRecord({ typed: count, target })],
  ['browser_press', addRecord({ pressed: textOrFlag, edited: textOrFlag, target })],
  [
    'browser_select',
    (value) => {
      const result = pick(value, { selected: boolean });
      if (result.selected !== undefined) return result;
      if (
        typeof ownData(value, 'value') === 'string' &&
        typeof ownData(value, 'label') === 'string'
      ) return { selected: true };
      return result;
    },
  ],
]);

const statusPhase = enumeration(
  'unprobed',
  'ready',
  'invalid-state',
  'outcome-unknown',
  'waiting-for-session',
  'navigation-pending',
  'page-loading',
  'disconnected',
  'rejected',
  'unresponsive',
  'probe-error',
);
const observationPhase = enumeration('loading', 'ready', 'blank', 'failed', 'unavailable');
const observedPageState = addRecord({
  tabId: tabToken,
  phase: observationPhase,
  origin: (value) => (value === null ? null : publicOrigin(value)),
});
const observationLabels = Object.freeze({
  ready: '当前页面已加载',
  loading: '仍在加载',
  blank: '当前是空白页',
  failed: '当前显示原生错误页',
  unavailable: '当前状态无法核实',
});
function statusHint({ ready, page, phase, attached, observedPage, continuation }) {
  if (continuation === 'future-only') {
    return '原自有标签已就绪，可以执行新的获授权操作。旧结果仍未知；未刷新、重放或确认登录。';
  }
  if (ready) {
    return page?.background === true
      ? '目标会话网页已就绪，切换对话后仍可操作其自有页面；原生截图另受可见性限制。'
      : '浏览器面板已就绪，直接用 browser_navigate / browser_snapshot 操作页面。';
  }
  if (phase === 'outcome-unknown') {
    return observedPage
      ? `原自有标签：${observationLabels[observedPage.phase]}。上次结果仍未知，后续网页读写仍锁定；不要刷新或重放。`
      : '没有核实到原标签此刻的状态；这不表示页面打不开。上次结果仍未知，可用 browser_diagnose 查看独立回执。不要刷新或重放。';
  }
  if (phase === 'waiting-for-session') return '目标会话尚无已初始化的自有页面，已安全暂停且未执行网页动作；首次初始化后可继续，不会切屏或自动重放。';
  if (phase === 'navigation-pending') return '地址已提交；原自有页面尚未核实。只核对该标签的状态，不重复导航。';
  if (phase === 'page-loading') return '当前自有页面仍在加载；可以另行查看状态，不要重复提交。';
  if (!attached) return '当前会话尚未连接浏览器侧栏。可调用 browser_open_panel 通过原生控制入口展开并连接；不会新开窗口。';
  if (phase === 'rejected') return '侧栏客户端已回应，但状态检查被拒绝；请检查当前会话的目标标签页。';
  if (phase === 'unresponsive') return '侧栏连接有登记，未获状态探测响应；可尝试恢复只读控制通道，不会重放网页操作。';
  if (phase === 'invalid-state') return '侧栏客户端已回应，但未确认可操作页面；请检查当前会话的目标标签页。';
  return '侧栏连接仍有登记，但尚未确认当前页面可操作；请检查状态错误后再操作。';
}

const method = enumeration(
  ...'health state tabs tabNew tabClose tabActivate navigate back forward reload snapshot readText evaluate scroll click type hover press select wait files capture other'.split(
    ' ',
  ),
);
const receiptState = enumeration('pending', 'delivered', 'accepted', 'result-unknown');
const identity = {
  id: proofId,
  panelId: proofId,
  sessionId: sessionToken,
  generationId: proofId,
  commandId: proofId,
};
const policy = enumeration(
  READONLY_PROBE_POLICY,
  NAVIGATION_ADMISSION_POLICY,
  NAVIGATION_POLICY_VERSION,
  CAPTURE_POLICY,
);
const receipt = addRecord({
  ...identity,
  method,
  state: receiptState,
  origin: publicOrigin,
  tabId: tabToken,
  deadline: count,
  receivedAt: count,
  acceptedAt: count,
  lateReturnedAt: count,
  readPolicy: policy,
  navigationPolicy: policy,
  navigationPolicyVersion: policy,
  capturePolicyVersion: policy,
});
const captureReceipt = addRecord({
  ...identity,
  policyVersion: policy,
  origin: publicOrigin,
  tabId: tabToken,
  deadlineAt: count,
  admitted: boolean,
  nativePending: boolean,
  nativeSettled: boolean,
  state: receiptState,
  settledAt: count,
});
const captureStatus = addRecord({
  policyVersion: policy,
  historyLimit: count,
  historyCount: count,
  pending: boolean,
  receipts: list(32, captureReceipt),
});
const diagnosticHost = addRecord({
  sessionId: sessionToken,
  panelId: (value) => (value === null ? null : proofId(value)),
  proofUnavailable: boolean,
  closed: boolean,
  pendingCount: count,
  inflightCount: count,
  unknownCount: count,
  blockingUnknownCount: count,
  receipts: list(160, receipt),
  capture: captureStatus,
});
const diagnosticClient = addRecord({
  generationId: proofId,
  commandId: (value) => (value === '' ? '' : proofId(value)),
  receiptPresent: boolean,
  nativePending: boolean,
  nativeSettled: boolean,
  outcomeUnknown: boolean,
  quarantined: boolean,
  executing: boolean,
  polling: boolean,
  unknown: boolean,
  stopped: boolean,
  startedAt: count,
  elapsedMs: count,
  budgetMs: count,
  ownedCount: count,
  operationCount: count,
  phase: enumeration(
    'idle',
    'received',
    'admission',
    'source',
    'injection',
    'navigation',
    'execution',
    'settlement',
    'complete',
    'quarantined',
  ),
  nativeStage: enumeration('none', 'source', 'injection', 'navigation', 'execution'),
  settlement: enumeration('none', 'pending', 'accepted', 'unknown'),
  rootConnectivity: enumeration('connected', 'disconnected', 'unknown'),
  captureDocumentVisibility: enumeration('visible', 'hidden', 'unknown'),
});
const continuation = addRecord({
  ok: boolean,
  continued: boolean,
  code: publicCode,
  ...identity,
  policyVersion: policy,
  origin: publicOrigin,
  tabId: tabToken,
  continuationEpoch: count,
  oldResult: enumeration('unknown'),
  oldResultUnknown: boolean,
  noReplay: boolean,
  ready: boolean,
});

const unknownStatus = enumeration(
  'outcome-unknown',
  'outcome_unknown',
  'result-unknown',
  'result_unknown',
  'capture_result_unknown',
);
const unknownCode = enumeration(
  'TIMEOUT',
  'RESULT_UNKNOWN',
  'OUTCOME_UNKNOWN',
  'CAPTURE_RESULT_UNKNOWN',
);
export function publicUnknown(value) {
  const status = unknownStatus(ownData(value, 'status'));
  const code = unknownCode(ownData(value, 'code'));
  if (!status && !code && ownData(value, 'outcomeUnknown') !== true) return undefined;
  return {
    status: status ?? 'outcome_unknown',
    code: code ?? 'RESULT_UNKNOWN',
    outcomeUnknown: true,
    ...pick(value, { sessionId: sessionToken }),
  };
}

const consentCodes = enumeration(
  'DENIED',
  'NO_CONFIRMATION_CHANNEL',
  'CONFIRMATION_FAILED',
  'ABORTED',
);
export const CAPTURE_RETENTION =
  '只返回专用用户私有截图目录内的文件名。插件不自动上传或删除截图；请在本机定期清理不再需要的文件。';

export function publicToolResult(name, value) {
  const code = publicCode(ownData(value, 'code'));
  if (pageProjections.has(name)) {
    const unknown = publicUnknown(value);
    if (unknown) return unknown;
    const cold = coldNavigationNotice(value);
    if (cold && (cold.status === 'navigation_pending' || navigationMethods.has(name))) return cold;
    if (ownData(value, 'executed') === false) {
      const sessionId = sessionToken(ownData(value, 'sessionId'));
      if (
        ownData(value, 'status') === 'waiting_for_session' &&
        code === 'SESSION_UNMOUNTED' &&
        sessionId
      ) {
        return {
          executed: false,
          status: 'waiting_for_session',
          code,
          sessionId,
          reason: codeMessage(code),
        };
      }
      if (consentCodes(code) && ownData(value, 'status') === 'confirmation_denied') {
        return { executed: false, status: 'confirmation_denied', code, reason: codeMessage(code) };
      }
    }
    const result = pageProjections.get(name)(value);
    return result && Object.keys(result).length ? result : { status: 'result_unavailable' };
  }
  switch (name) {
    case 'browser_status': {
      const page = addRecord(tabState)(ownData(value, 'page')) ?? null;
      const status = {
        controlProtocol: CONTROL,
        recoveryProtocol: RECOVERY,
        runtimeBuild: RUNTIME_BUILD,
        ...pick(value, {
          attached: boolean,
          responsive: boolean,
          ready: boolean,
          phase: statusPhase,
        }),
        page,
      };
      const continued = status.ready === true && status.phase === 'ready' &&
        ownData(value, 'continuation') === 'future-only' && ownData(value, 'priorOutcome') === 'unknown';
      if (status.phase === 'outcome-unknown' || continued) {
        status.priorOutcome = 'unknown';
        if (continued) status.continuation = 'future-only';
        const observed = observedPageState(ownData(value, 'observedPage'));
        if (observed?.tabId && observed.phase && Object.hasOwn(observed, 'origin')) status.observedPage = observed;
      }
      const pageError = ownData(value, 'pageError');
      if (typeof pageError === 'string') status.pageError = SAFE_ERROR_TEXTS.has(pageError) ? pageError : GENERIC_ERROR;
      return { ...status, hint: statusHint(status) };
    }
    case 'browser_diagnose': {
      const result = pick(value, {
        ok: boolean,
        code: publicCode,
        observationOnly: boolean,
        sessionId: sessionToken,
        panelId: proofId,
        proofUnavailable: boolean,
        host: diagnosticHost,
        client: (data) => (data === null ? null : diagnosticClient(data)),
      });
      if (code && typeof ownData(value, 'message') === 'string') result.message = codeMessage(code);
      return { ...result, recoveryProtocol: RECOVERY, runtimeBuild: RUNTIME_BUILD };
    }
    case 'browser_resume_readonly':
    case 'browser_resume_navigation': {
      const result = continuation(value) ?? {};
      if (code && typeof ownData(value, 'message') === 'string') result.message = codeMessage(code);
      return result;
    }
    case 'browser_screenshot': {
      if (
        ownData(value, 'status') === 'capture_unavailable' &&
        ownData(value, 'outcomeUnknown') !== true &&
        !['CAPTURE_RESULT_UNKNOWN', 'RESULT_UNKNOWN', 'TIMEOUT'].includes(code)
      ) {
        const failure = code ?? 'CAPTURE_UNAVAILABLE';
        return {
          executed: false,
          captured: false,
          status: 'capture_unavailable',
          code: failure,
          ...pick(value, { sessionId: sessionToken }),
          reason: codeMessage(failure),
        };
      }
      const unknown = publicUnknown(value);
      if (unknown) return unknown;
      if (
        ownData(value, 'status') === 'waiting_for_session' &&
        ownData(value, 'executed') === false &&
        code === 'SESSION_UNMOUNTED'
      ) {
        return {
          executed: false,
          status: 'waiting_for_session',
          code,
          ...pick(value, { sessionId: sessionToken }),
          reason: codeMessage(code),
        };
      }
      const saved = pick(value, {
        path: filename,
        width: dimensions,
        height: dimensions,
        bytes: count,
        format: enumeration('png'),
        captureKind: enumeration('native-viewport'),
      });
      return saved.path
        ? { ...saved, retention: CAPTURE_RETENTION }
        : { status: 'result_unavailable' };
    }
    case 'browser_confirm':
      return ownData(value, 'allowed') === true
        ? { allowed: true, reason: '用户已允许本次问询。' }
        : {
          allowed: false,
          reason: codeMessage(consentCodes(code) ?? 'DENIED'),
          code: consentCodes(code) ?? 'DENIED',
        };
    case 'browser_eval':
      return {
        executed: false,
        reason: '隐私版不执行任意网页脚本。',
        hint: '改用 browser_snapshot 或 browser_read_text。',
      };
    case 'browser_upload':
      return { executed: false, reason: '隐私版不提供本机文件上传。' };
    case 'browser_downloads':
      return { executed: false, reason: '隐私版不列出个人下载目录。' };
    case 'browser_reset_profile':
      return {
        executed: false,
        reason: 'DSH 未向插件开放清除浏览器会话的接口',
        howTo: [
          '在侧栏对应站点手动退出登录；本插件不读取或清除 Cookie。',
          '官方侧栏在同工作区共享进程生命周期内存存储；关闭单个标签页不等于退出登录。',
          '完全退出并重新启动 DSH 可重新创建该内存分区；截图目录不是登录资料目录。',
        ],
      };
    default:
      return { status: 'result_unavailable' };
  }
}
