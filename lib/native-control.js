/** Independent native-sidebar control plane; never replays or cancels page work. */
import { randomUUID } from 'node:crypto';
import { validReadonlyRegistration } from './readonly-continuation.js';
import { publicOrigin } from './public-results.js';
import { navigationData } from './navigation-continuation.js';
export const NATIVE_CONTROL_PROVIDER = 'LiveBrowserPrivacyControl';
export const NATIVE_CONTROL_METHOD = 'ensurePanel';
export const NATIVE_DIAGNOSTIC_METHOD = 'diagnose';
export const NATIVE_STATUS_METHOD = 'observeBlockedPage';
const PAGE_PHASES = ['loading', 'ready', 'blank', 'failed', 'unavailable'];
const TAB_ID = /^[A-Za-z0-9_-]{1,200}$/u;
export const NATIVE_READONLY_METHOD = 'resumeReadonly';
export const NATIVE_NAVIGATION_METHOD = 'resumeNavigation';
export const NATIVE_CAPTURE_METHOD = 'inspectCapture';
const CAPTURE_POLICY = 'native-capture-lane-v1';

const SESSION = /^session-[A-Za-z0-9-]{8,100}$/;
const PANEL = /^[A-Za-z0-9_-]{8,100}$/;
// Fixed negative-only diagnostics: these labels never authorize preparation,
// delivery, admission, queue continuation or Native invocation.
const CAPTURE_VISIBILITY_GATES = Object.freeze({
  SID_NOT_MOUNTED: '目标会话不是当前挂载会话',
  TAB_NOT_ACTIVE: '目标不是侧栏全局活动标签',
  SIDEBAR_COLLAPSED: '侧栏逻辑状态为收起',
  GLOBAL_PANEL_OPEN: '主区域不是对话面板',
  SID_NOT_CURRENT: '目标不是当前选择的会话',
  DOCUMENT_HIDDEN: 'DSH 本体文档的 visibilityState 不是 visible',
  INVALID_VIEWPORT: 'DSH 本体视口尺寸无效',
  ANCESTOR_DETACHED: '目标祖先已断开连接',
  ANCESTOR_HIDDEN: '目标祖先带有 hidden 状态',
  ANCESTOR_ARIA_HIDDEN: '目标祖先带有 aria-hidden=true',
  ANCESTOR_DISPLAY_NONE: '目标祖先的 display 为 none',
  ANCESTOR_VISIBILITY_HIDDEN: '目标祖先的 visibility 为 hidden/collapse',
  ROOT_BOX: '会话根的布局矩形为空或不在视口内',
  BODY_BOX: '标签 body 的布局矩形为空或不在视口内',
  NATIVE_BOX: '原生 webview 的布局矩形为空或不在视口内',
});
const MESSAGES = Object.freeze({
  ...Object.fromEntries(
    Object.entries(CAPTURE_VISIBILITY_GATES).map(([gate, detail]) => [
      `CAPTURE_NOT_VISIBLE_V18_${gate}`,
      `本次截图未发起（客户端 local.18 只读定位）：${detail}。未放宽检查，不展开、切页或抢焦点。`,
    ]),
  ),
  SESSION_REQUIRED: '浏览器控制缺少一致的真实发起会话。',
  NOT_CURRENT_SESSION: '请求会话与真实发起上下文不一致；不会跨会话执行。',
  SESSION_UNMOUNTED: '目标会话的原生浏览器尚未初始化；请先在该会话打开侧栏后重试。',
  NATIVE_UNAVAILABLE: '当前原生侧栏控制不可用。',
  NAVIGATION_PENDING: '首航已提交，页面尚未核实；只用 browser_status 检查，不展开或重复提交。',
  DRIVER_BUSY: '当前会话存在未完成的浏览器工作；不会取消或重放。',
  ABORTED: '浏览器控制已取消。',
  DRIVER_STOPPED: '浏览器控制已停止。',
  CONTROL_UNAVAILABLE: '独立浏览器控制通道不可用或返回无效结果。',
  CONTROL_TIMEOUT: '独立浏览器控制通道未在时限内回应。',
  HEALTH_UNCONFIRMED: '浏览器侧栏未通过真实往返确认；不会继续排入网页操作。',
  PROOF_UNAVAILABLE: '没有可验证的原会话精确面板证据；不会广播选择其它客户端。',
  OUTCOME_UNKNOWN: '原操作执行结果仍未知；诊断不会取消、恢复、放行或重放网页操作。',
  CAPTURE_NOT_VISIBLE:
    '本次截图未发起：目标不是当前实际呈现的自有浏览器视口；截图不会展开、切页或抢焦点。',
  CAPTURE_UNAVAILABLE: '本次原生截图能力或精确归属证明不足，未发起截图；不等于登录失败。',
  CAPTURE_PENDING: '已有原生截图尚未确认结束，不会再发起截图；不会取消或重放原截图。',
});
const refusal = (code) => ({ ok: false, code, message: MESSAGES[code] });
const abortCode = (signal) => (signal.reason === 'DRIVER_STOPPED' ? 'DRIVER_STOPPED' : 'ABORTED');
const budget = (value, maximum) =>
  (Number.isFinite(value) ? Math.max(1, Math.min(maximum, Math.floor(value))) : maximum);
const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const DIAGNOSTIC_BOOLEAN = [
  'receiptPresent',
  'nativePending',
  'nativeSettled',
  'outcomeUnknown',
  'quarantined',
  'executing',
  'polling',
  'unknown',
  'stopped',
];
const DIAGNOSTIC_NUMBER = ['startedAt', 'elapsedMs', 'budgetMs', 'ownedCount', 'operationCount'];
const DIAGNOSTIC_ENUMS = Object.freeze({
  phase: [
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
  ],
  nativeStage: ['none', 'source', 'injection', 'navigation', 'execution'],
  settlement: ['none', 'pending', 'accepted', 'unknown'],
  rootConnectivity: ['connected', 'disconnected', 'unknown'],
});
const DIAGNOSTIC_KEYS = [
  'generationId',
  'commandId',
  ...DIAGNOSTIC_BOOLEAN,
  ...DIAGNOSTIC_NUMBER,
  ...Object.keys(DIAGNOSTIC_ENUMS),
];
const exactKeys = (value, keys) =>
  record(value) &&
  Object.keys(value).length === keys.length &&
  keys.every((key) => Object.hasOwn(value, key));
/** Reconstruct the fixed, bounded metadata wire; never return arbitrary client JSON. */
function safeDiagnostic(value) {
  if (
    !record(value) ||
    !DIAGNOSTIC_KEYS.every((key) => Object.hasOwn(value, key)) ||
    Object.keys(value).some(
      (key) => !DIAGNOSTIC_KEYS.includes(key) && key !== 'captureDocumentVisibility',
    ) ||
    typeof value.generationId !== 'string' ||
    !PANEL.test(value.generationId) ||
    typeof value.commandId !== 'string' ||
    (value.commandId !== '' && !/^[A-Za-z0-9_-]{1,100}$/.test(value.commandId))
  ) return null;
  if (
    !DIAGNOSTIC_BOOLEAN.every((key) => typeof value[key] === 'boolean') ||
    !DIAGNOSTIC_NUMBER.every(
      (key) =>
        Number.isFinite(value[key]) && value[key] >= 0 && value[key] <= Number.MAX_SAFE_INTEGER,
    ) ||
    !Object.entries(DIAGNOSTIC_ENUMS).every(([key, allowed]) => allowed.includes(value[key])) ||
    !['ownedCount', 'operationCount'].every((key) => Number.isSafeInteger(value[key])) ||
    value.budgetMs > 300000 ||
    (value.receiptPresent ? value.commandId === '' : value.commandId !== '' || value.budgetMs !== 0)
  ) return null;
  const result = Object.fromEntries(DIAGNOSTIC_KEYS.map((key) => [key, value[key]]));
  const visibility = Object.getOwnPropertyDescriptor(value, 'captureDocumentVisibility');
  if (visibility) {
    // Observation only: no caller-selected text, getter invocation, readiness or
    // lease authority. Old exact DTOs without this optional field remain valid.
    if (
      !visibility.enumerable ||
      !Object.hasOwn(visibility, 'value') ||
      !['visible', 'hidden', 'unknown'].includes(visibility.value) ||
      (visibility.value !== 'unknown' &&
        (!value.receiptPresent || value.nativeStage !== 'execution'))
    ) return null;
    result.captureDocumentVisibility = visibility.value;
  }
  return result;
}

/** Bound the actual operation, abort its supplied signal, and consume late rejection. */
function bounded(invoke, signal, timeoutMs, failureCode, rejectionCode = failureCode) {
  return new Promise((resolve) => {
    const operation = new AbortController();
    // The timer is only a wake-up. Event-loop stalls or synchronous Inspect
    // work must not let a late Promise microtask acknowledge an expired phase.
    const deadlineAt = Date.now() + timeoutMs;
    let settled = false;
    let timer;
    const finish = (result, abort = false) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', cancelled);
      if (abort) operation.abort();
      resolve(result);
    };
    const cancelled = () => finish(refusal(abortCode(signal)), true);
    if (signal.aborted) {
      cancelled();
      return;
    }
    signal.addEventListener('abort', cancelled, { once: true });
    const complete = (result) =>
      (Date.now() >= deadlineAt ? finish(refusal(failureCode), true) : finish(result));
    timer = setTimeout(() => finish(refusal(failureCode), true), timeoutMs);
    try {
      Promise.resolve(invoke(operation.signal)).then(
        (value) => complete({ ok: true, value }),
        () => complete(refusal(rejectionCode)),
      );
    } catch {
      complete(refusal(rejectionCode));
    }
  });
}

export function createNativeControl(
  ctx,
  bridge,
  { controlTimeoutMs = 2500, healthTimeoutMs = 1500 } = {},
) {
  const controlBudget = budget(controlTimeoutMs, 2500);
  const healthBudget = budget(healthTimeoutMs, 1500);
  const flights = new Map();
  const diagnoses = new Set();
  const statusObservations = new WeakMap();
  const captureInspections = new Set();
  const resumptions = new Map();
  let closed = false;
  const blockingUnknown = (sessionId) =>
    bridge.hasBlockingUnknown?.(sessionId) ?? bridge.hasUnknown?.(sessionId) ?? false;

  const busy = (sessionId) =>
    (typeof bridge.busyFor === 'function' && bridge.busyFor(sessionId)) ||
    bridge.pending.some((item) => item?.sessionId === sessionId) ||
    [...bridge.inflight.values()].some((item) => item?.sessionId === sessionId);

  async function checkNative(agent, sessionId, signal, wakePoll) {
    let chosenPanel;
    let confirmed = false;
    try {
      if (signal.aborted) return refusal(abortCode(signal));
      if (bridge.closed || closed) return refusal('DRIVER_STOPPED');
      if (wakePoll && busy(sessionId)) return refusal('DRIVER_BUSY');
      const inspect = ctx?.get?.('cordisInspect');
      if (typeof inspect?.query !== 'function') return refusal('CONTROL_UNAVAILABLE');
      const owner = bridge.ownerFor(sessionId);
      if (owner !== undefined && (typeof owner !== 'string' || !PANEL.test(owner))) return refusal('CONTROL_UNAVAILABLE');
      const control = await bounded(
        (operationSignal) =>
          inspect.query(
            'client',
            NATIVE_CONTROL_PROVIDER,
            NATIVE_CONTROL_METHOD,
            { sessionId, wakePoll, ...(owner === undefined ? {} : { panelId: owner }) },
            agent,
            operationSignal,
          ),
        signal,
        controlBudget,
        'CONTROL_TIMEOUT',
        'CONTROL_UNAVAILABLE',
      );
      if (!control.ok) return control;
      const { value } = control;
      if (!record(value) || (value.sessionId !== undefined && value.sessionId !== sessionId)) return refusal('CONTROL_UNAVAILABLE');
      if (value.ok === false) {
        return refusal(Object.hasOwn(MESSAGES, value.code) ? value.code : 'CONTROL_UNAVAILABLE');
      }
      const hasReadonlyIdentity =
        record(value) &&
        (Object.hasOwn(value, 'generationId') || Object.hasOwn(value, 'readonlyPolicyVersion'));
      const readonlyIdentity = hasReadonlyIdentity
        ? { generationId: value.generationId, readonlyPolicyVersion: value.readonlyPolicyVersion }
        : undefined;
      if (
        (hasReadonlyIdentity && !validReadonlyRegistration(readonlyIdentity)) ||
        value.ok !== true ||
        value.sessionId !== sessionId ||
        value.ready !== true ||
        typeof value.panelId !== 'string' ||
        !PANEL.test(value.panelId) ||
        (owner !== undefined && value.panelId !== owner) ||
        typeof value.background !== 'boolean' ||
        value.expanded !== !value.background ||
        typeof value.executing !== 'boolean' ||
        typeof value.resumed !== 'boolean' ||
        (wakePoll && value.executing)
      ) return refusal('CONTROL_UNAVAILABLE');
      if (signal.aborted) return refusal(abortCode(signal));
      if (bridge.closed || closed) return refusal('DRIVER_STOPPED');
      // resumed also marks a newly bound/unconfirmed native worker generation.
      // A recent HTTP response may belong to its retired predecessor, whose
      // delayed idle poll must be fenced before any new business can be queued.
      const recovery = wakePoll || value.resumed;
      if (recovery && value.executing) return refusal('DRIVER_BUSY');
      const result = {
        ok: true,
        sessionId,
        ready: true,
        background: value.background,
        expanded: value.expanded,
        panelId: value.panelId,
        executing: value.executing,
        resumed: value.resumed,
        recovered: recovery,
        ...(readonlyIdentity ?? {}),
      };
      // A confirmed existing worker still allows root-only validation alongside
      // ordinary same-SID FIFO work: never claim, wake, refresh or insert health.
      if (!recovery) {
        if (blockingUnknown(sessionId)) return refusal('DRIVER_BUSY');
        const currentOwner = bridge.ownerFor(sessionId);
        if (currentOwner !== undefined && currentOwner !== value.panelId) return refusal('CONTROL_UNAVAILABLE');
        return result;
      }
      // Native control is independent: business may have entered during its await.
      if (busy(sessionId)) return refusal('DRIVER_BUSY');
      // Select exactly one HTTP consumer atomically, before any health insertion.
      if (bridge.claimPanel(sessionId, value.panelId, readonlyIdentity) !== true) return refusal('DRIVER_BUSY');
      chosenPanel = value.panelId;
      if (bridge.refreshIdlePolls(sessionId) !== true) return refusal('DRIVER_BUSY');
      const health = await bounded(
        (operationSignal) =>
          bridge.call(
            'health',
            {},
            { sessionId, signal: operationSignal, timeoutMs: healthBudget, waitForPanel: true },
          ),
        signal,
        healthBudget,
        'HEALTH_UNCONFIRMED',
      );
      if (!health.ok) return health;
      if (signal.aborted) return refusal(abortCode(signal));
      if (bridge.closed || closed) return refusal('DRIVER_STOPPED');
      if (
        !record(health.value) ||
        health.value.alive !== true ||
        health.value.sessionId !== sessionId ||
        bridge.ownerFor(sessionId) !== chosenPanel
      ) return refusal('HEALTH_UNCONFIRMED');
      confirmed = true;
      return result;
    } catch {
      return refusal('CONTROL_UNAVAILABLE');
    } finally {
      // The bridge rechecks exact ownership and idleness atomically. Never clear
      // a replacement/foreign lease or cancel pending/inflight page work.
      if (chosenPanel && !confirmed) {
        try {
          if (!busy(sessionId) && bridge.ownerFor(sessionId) === chosenPanel) bridge.releaseIdlePanel(sessionId, chosenPanel);
        } catch {
          /* Cleanup cannot leak transport errors or replace the refusal. */
        }
      }
    }
  }

  function join(flight, signal) {
    return new Promise((resolve) => {
      let finished = false;
      const caller = {};
      const finish = (result) => {
        if (finished) return;
        finished = true;
        signal?.removeEventListener('abort', cancelled);
        flight.callers.delete(caller);
        resolve(result);
      };
      const cancelled = () => {
        finish(refusal('ABORTED'));
        // One cancelled observer must not disrupt another caller's recovery.
        if (!flight.callers.size && !flight.settled) flight.controller.abort('ABORTED');
      };
      flight.callers.add(caller);
      signal?.addEventListener('abort', cancelled, { once: true });
      if (signal?.aborted) cancelled();
      flight.promise.then(finish, () => finish(refusal('CONTROL_UNAVAILABLE')));
    });
  }

  async function ensurePanel(exec) {
    try {
      const agent = exec?.agent;
      const sessionId = agent?.session?.id;
      if (typeof sessionId !== 'string' || !SESSION.test(sessionId) || agent?.id !== sessionId) return refusal('SESSION_REQUIRED');
      if (exec?.signal?.aborted) return refusal('ABORTED');
      if (closed || bridge?.closed) return refusal('DRIVER_STOPPED');
      if (blockingUnknown(sessionId)) return refusal('DRIVER_BUSY');
      let flight = flights.get(sessionId);
      if (!flight || flight.controller.signal.aborted) {
        const wakePoll = bridge.responsiveTo(sessionId) !== true;
        if (wakePoll && busy(sessionId)) return refusal('DRIVER_BUSY');
        flight = { controller: new AbortController(), callers: new Set(), settled: false };
        flights.set(sessionId, flight);
        // Defer invocation until the initiating caller has joined the flight.
        flight.promise = Promise.resolve()
          .then(() => checkNative(agent, sessionId, flight.controller.signal, wakePoll))
          .catch(() => refusal('CONTROL_UNAVAILABLE'));
        flight.promise.then(() => {
          flight.settled = true;
          if (flights.get(sessionId) === flight) flights.delete(sessionId);
        });
      }
      return join(flight, exec?.signal);
    } catch {
      return refusal('CONTROL_UNAVAILABLE');
    }
  }

  /** User-confirmation preview: pure retained Host proof, no nonce or transaction. */
  function previewReadonly(exec) {
    try {
      const agent = exec?.agent;
      const sessionId = agent?.session?.id;
      if (typeof sessionId !== 'string' || !SESSION.test(sessionId) || agent?.id !== sessionId) return { ...refusal('SESSION_REQUIRED'), eligible: false };
      if (exec?.signal?.aborted) return { ...refusal('ABORTED'), eligible: false };
      if (closed || bridge?.closed) return { ...refusal('DRIVER_STOPPED'), eligible: false };
      const value = bridge.readonlyContinuationInfo?.(sessionId);
      if (
        !record(value) ||
        value.ok !== true ||
        value.eligible !== true ||
        value.sessionId !== sessionId
      ) return { ...refusal('PROOF_UNAVAILABLE'), eligible: false };
      return value;
    } catch {
      return { ...refusal('PROOF_UNAVAILABLE'), eligible: false };
    }
  }

  /** Explicit three-phase control; never enters pageFIFO, ensurePanel, health or diagnose. */
  async function resumeReadonly(exec, expected) {
    let sessionId; let
      lifetime;
    try {
      const agent = exec?.agent;
      sessionId = agent?.session?.id;
      if (typeof sessionId !== 'string' || !SESSION.test(sessionId) || agent?.id !== sessionId) return refusal('SESSION_REQUIRED');
      if (exec?.signal?.aborted) return refusal('ABORTED');
      if (closed || bridge?.closed) return refusal('DRIVER_STOPPED');
      if (resumptions.has(sessionId) || resumptions.size >= 16) return refusal('DRIVER_BUSY');
      // expected is the entire pure preview confirmed by the user, not a target
      // selector. The bridge derives the genuine session and one retained owner.
      const transaction = bridge.beginReadonlyContinuation?.(sessionId, expected);
      if (!transaction) return refusal('PROOF_UNAVAILABLE');
      const inspect = ctx?.get?.('cordisInspect');
      if (typeof inspect?.query !== 'function') return refusal('CONTROL_UNAVAILABLE');
      lifetime = new AbortController();
      resumptions.set(sessionId, lifetime);
      const signal = exec?.signal
        ? AbortSignal.any([exec.signal, lifetime.signal])
        : lifetime.signal;
      while (true) {
        if (signal.aborted) return refusal(abortCode(signal));
        if (closed || bridge.closed) return refusal('DRIVER_STOPPED');
        const input = bridge.readonlyContinuationInput(transaction);
        if (!input) return refusal('PROOF_UNAVAILABLE');
        const answer = await bounded(
          (operationSignal) =>
            inspect.query(
              'client',
              NATIVE_CONTROL_PROVIDER,
              NATIVE_READONLY_METHOD,
              input,
              agent,
              operationSignal,
            ),
          signal,
          controlBudget,
          'CONTROL_TIMEOUT',
          'CONTROL_UNAVAILABLE',
        );
        // Every await fences the exact captured objects, owner and sole unknown.
        // Resolving an Inspect transport promise is NOT a provider business ACK.
        if (signal.aborted) return refusal(abortCode(signal));
        if (closed || bridge.closed) return refusal('DRIVER_STOPPED');
        if (!bridge.readonlyContinuationCurrent(transaction)) return refusal('PROOF_UNAVAILABLE');
        if (!answer.ok) return answer;
        if (exactKeys(answer.value, ['ok', 'code']) && answer.value.ok === false) {
          return refusal(
            Object.hasOwn(MESSAGES, answer.value.code) ? answer.value.code : 'CONTROL_UNAVAILABLE',
          );
        }
        if (!bridge.acknowledgeReadonlyContinuation(transaction, input, answer.value)) return refusal('CONTROL_UNAVAILABLE');
        const result = bridge.readonlyContinuationResult(transaction);
        if (result) return result;
      }
    } catch {
      return refusal('CONTROL_UNAVAILABLE');
    } finally {
      if (lifetime && resumptions.get(sessionId) === lifetime) resumptions.delete(sessionId);
    }
  }

  /** Navigation has its own retained capability; never route it through readonly. */
  function previewNavigation(exec) {
    try {
      const agent = exec?.agent;
      const sessionId = agent?.session?.id;
      if (typeof sessionId !== 'string' || !SESSION.test(sessionId) || agent?.id !== sessionId) return { ...refusal('SESSION_REQUIRED'), eligible: false };
      if (exec?.signal?.aborted) return { ...refusal('ABORTED'), eligible: false };
      if (closed || bridge?.closed) return { ...refusal('DRIVER_STOPPED'), eligible: false };
      const value = bridge.navigationContinuationInfo?.(sessionId);
      if (
        !record(value) ||
        value.ok !== true ||
        value.eligible !== true ||
        value.sessionId !== sessionId
      ) return { ...refusal('PROOF_UNAVAILABLE'), eligible: false };
      return value;
    } catch {
      return { ...refusal('PROOF_UNAVAILABLE'), eligible: false };
    }
  }

  async function resumeNavigation(exec, expected) {
    let sessionId; let
      lifetime;
    try {
      const agent = exec?.agent;
      sessionId = agent?.session?.id;
      if (typeof sessionId !== 'string' || !SESSION.test(sessionId) || agent?.id !== sessionId) return refusal('SESSION_REQUIRED');
      if (exec?.signal?.aborted) return refusal('ABORTED');
      if (closed || bridge?.closed) return refusal('DRIVER_STOPPED');
      // One shared SID lock across readonly and navigation control transactions.
      if (resumptions.has(sessionId) || resumptions.size >= 16) return refusal('DRIVER_BUSY');
      const transaction = bridge.beginNavigationContinuation?.(sessionId, expected);
      if (!transaction) return refusal('PROOF_UNAVAILABLE');
      const inspect = ctx?.get?.('cordisInspect');
      if (typeof inspect?.query !== 'function') return refusal('CONTROL_UNAVAILABLE');
      lifetime = new AbortController();
      resumptions.set(sessionId, lifetime);
      const signal = exec?.signal
        ? AbortSignal.any([exec.signal, lifetime.signal])
        : lifetime.signal;
      while (true) {
        if (signal.aborted) return refusal(abortCode(signal));
        if (closed || bridge.closed) return refusal('DRIVER_STOPPED');
        const input = bridge.navigationContinuationInput(transaction);
        if (!input) return refusal('PROOF_UNAVAILABLE');
        const answer = await bounded(
          (operationSignal) =>
            inspect.query(
              'client',
              NATIVE_CONTROL_PROVIDER,
              NATIVE_NAVIGATION_METHOD,
              input,
              agent,
              operationSignal,
            ),
          signal,
          controlBudget,
          'CONTROL_TIMEOUT',
          'CONTROL_UNAVAILABLE',
        );
        if (signal.aborted) return refusal(abortCode(signal));
        if (closed || bridge.closed) return refusal('DRIVER_STOPPED');
        if (!bridge.navigationContinuationCurrent(transaction)) return refusal('PROOF_UNAVAILABLE');
        if (!answer.ok) return answer;
        const negative = navigationData(answer.value, ['ok', 'code']);
        if (negative?.ok === false) {
          return refusal(
            typeof negative.code === 'string' && Object.hasOwn(MESSAGES, negative.code)
              ? negative.code
              : 'CONTROL_UNAVAILABLE',
          );
        }
        if (!bridge.acknowledgeNavigationContinuation(transaction, input, answer.value)) return refusal('CONTROL_UNAVAILABLE');
        const result = bridge.navigationContinuationResult(transaction);
        if (result) return result;
      }
    } catch {
      return refusal('CONTROL_UNAVAILABLE');
    } finally {
      if (lifetime && resumptions.get(sessionId) === lifetime) resumptions.delete(sessionId);
    }
  }

  /** Existing exact-owner capture preflight only. No ensurePanel/reveal/health/page work. */
  async function prepareCapture(exec, tabId) {
    let lifetime;
    try {
      const agent = exec?.agent;
      const sessionId = agent?.session?.id;
      if (typeof sessionId !== 'string' || !SESSION.test(sessionId) || agent?.id !== sessionId) return refusal('SESSION_REQUIRED');
      if (exec?.signal?.aborted) return refusal('ABORTED');
      if (closed || bridge?.closed) return refusal('DRIVER_STOPPED');
      if (tabId !== undefined && (typeof tabId !== 'string' || !tabId || tabId.length > 200)) return refusal('CAPTURE_UNAVAILABLE');
      if (busy(sessionId)) return refusal('DRIVER_BUSY');
      if (captureInspections.size >= 16 || typeof bridge.prepareCapture !== 'function') return refusal('CAPTURE_UNAVAILABLE');
      // No untargeted broadcast and no registration creation for screenshot.
      const panelId = bridge.ownerFor?.(sessionId);
      const registration = bridge.registrations?.get(panelId);
      if (
        typeof panelId !== 'string' ||
        !PANEL.test(panelId) ||
        registration?.sessionId !== sessionId ||
        !validReadonlyRegistration({
          generationId: registration.generationId,
          readonlyPolicyVersion: registration.readonlyPolicyVersion,
        })
      ) return refusal('PROOF_UNAVAILABLE');
      const inspect = ctx?.get?.('cordisInspect');
      if (typeof inspect?.query !== 'function') return refusal('CONTROL_UNAVAILABLE');
      lifetime = new AbortController();
      captureInspections.add(lifetime);
      const signal = exec?.signal
        ? AbortSignal.any([exec.signal, lifetime.signal])
        : lifetime.signal;
      const answer = await bounded(
        (operationSignal) =>
          inspect.query(
            'client',
            NATIVE_CONTROL_PROVIDER,
            NATIVE_CAPTURE_METHOD,
            { sessionId, panelId, ...(tabId === undefined ? {} : { tabId }) },
            agent,
            operationSignal,
          ),
        signal,
        controlBudget,
        'CONTROL_TIMEOUT',
        'CONTROL_UNAVAILABLE',
      );
      if (!answer.ok) return answer;
      if (signal.aborted) return refusal(abortCode(signal));
      if (closed || bridge.closed) return refusal('DRIVER_STOPPED');
      if (bridge.registrations?.get(panelId) !== registration || busy(sessionId)) return refusal('DRIVER_BUSY');
      const { value } = answer;
      if (exactKeys(value, ['ok', 'code']) && value.ok === false) return refusal(Object.hasOwn(MESSAGES, value.code) ? value.code : 'CONTROL_UNAVAILABLE');
      const keys = [
        'ok',
        'sessionId',
        'panelId',
        'generationId',
        'readonlyPolicyVersion',
        'capturePolicyVersion',
        'tabId',
        'origin',
        'ready',
        'visible',
      ];
      if (
        !exactKeys(value, keys) ||
        value.ok !== true ||
        value.sessionId !== sessionId ||
        value.panelId !== panelId ||
        value.generationId !== registration.generationId ||
        value.readonlyPolicyVersion !== registration.readonlyPolicyVersion ||
        value.capturePolicyVersion !== CAPTURE_POLICY ||
        value.ready !== true ||
        value.visible !== true ||
        typeof value.tabId !== 'string' ||
        !value.tabId ||
        value.tabId.length > 200 ||
        (tabId !== undefined && value.tabId !== tabId)
      ) return refusal('CAPTURE_UNAVAILABLE');
      try {
        const origin = new URL(value.origin);
        if (
          !['http:', 'https:'].includes(origin.protocol) ||
          origin.origin !== value.origin ||
          origin.username ||
          origin.password
        ) return refusal('CAPTURE_UNAVAILABLE');
        const applicationOrigins =
          typeof bridge.applicationOrigins === 'function'
            ? bridge.applicationOrigins()
            : bridge.applicationOrigins;
        if (Array.isArray(applicationOrigins) && applicationOrigins.includes(origin.origin)) return refusal('CAPTURE_UNAVAILABLE');
      } catch {
        return refusal('CAPTURE_UNAVAILABLE');
      }
      // The DTO remains untrusted data; the bridge rebinds it to captured objects
      // and returns an opaque one-use preparation never sent to page/model JSON.
      const preparation = bridge.prepareCapture(sessionId, value);
      if (!preparation) return refusal('CAPTURE_UNAVAILABLE');
      return { ok: true, sessionId, tabId: value.tabId, origin: value.origin, preparation };
    } catch {
      return refusal('CONTROL_UNAVAILABLE');
    } finally {
      if (lifetime) captureInspections.delete(lifetime);
    }
  }

  /** Fresh page observation under the OLD exact owner only; no queue or continuation. */
  async function observeBlockedPage(exec, tabId) {
    let lifetime;
    try {
      const agent = exec?.agent;
      const sessionId = agent?.session?.id;
      if (
        typeof sessionId !== 'string' || !SESSION.test(sessionId) || agent?.id !== sessionId || exec?.signal?.aborted ||
        (tabId !== undefined && (typeof tabId !== 'string' || !TAB_ID.test(tabId))) ||
        closed || bridge.closed || diagnoses.size >= 16
      ) return null;
      const owner = bridge.blockedPageObservationFor?.(sessionId);
      if (!owner) return null;
      const { registration, receipt } = owner;
      if (tabId !== undefined && receipt.tabId !== undefined && tabId !== receipt.tabId) return null;
      const input = Object.freeze({
        sessionId,
        panelId: receipt.panelId,
        generationId: receipt.generationId,
        commandId: receipt.id,
        continuationEpoch: registration.continuationEpoch,
        requestId: randomUUID(),
        tabId: tabId ?? receipt.tabId ?? null,
      });
      const inspect = ctx?.get?.('cordisInspect');
      if (typeof inspect?.query !== 'function') return null;
      lifetime = new AbortController();
      diagnoses.add(lifetime);
      const signal = exec?.signal ? AbortSignal.any([exec.signal, lifetime.signal]) : lifetime.signal;
      const answer = await bounded(
        (operationSignal) => inspect.query('client', NATIVE_CONTROL_PROVIDER, NATIVE_STATUS_METHOD, input, agent, operationSignal),
        signal,
        controlBudget,
        'CONTROL_TIMEOUT',
        'CONTROL_UNAVAILABLE',
      );
      if (!answer.ok || signal.aborted || closed || bridge.closed) return null;
      const current = bridge.blockedPageObservationFor(sessionId);
      if (current?.registration !== registration || current.receipt !== receipt ||
          registration.continuationEpoch !== input.continuationEpoch || receipt.id !== input.commandId ||
          receipt.panelId !== input.panelId || receipt.generationId !== input.generationId) return null;
      const keys = Object.keys(input);
      const reply = navigationData(answer.value, ['ok', ...keys, 'page']);
      if (reply?.ok !== true || keys.some((key) => reply[key] !== input[key])) return null;
      const page = navigationData(reply.page, ['tabId', 'phase', 'origin']);
      if (!page || typeof page.tabId !== 'string' || !TAB_ID.test(page.tabId) ||
          (input.tabId !== null && input.tabId !== page.tabId) || !PAGE_PHASES.includes(page.phase) ||
          (page.origin !== null && (typeof page.origin !== 'string' || publicOrigin(page.origin) !== page.origin)) ||
          (page.phase === 'ready' && page.origin === null) ||
          (['blank', 'failed', 'unavailable'].includes(page.phase) && page.origin !== null)) return null;
      Object.freeze(page);
      statusObservations.set(page, { sessionId, receipt, observedAt: Date.now() });
      return page;
    } catch {
      return null;
    } finally {
      if (lifetime) diagnoses.delete(lifetime);
    }
  }

  /** Consume one fresh observation to release ONLY future exact-owner work for new ordinary NAV. */
  async function continueObservedNavigation(exec, page) {
    const sample = statusObservations.get(page);
    if (!sample || sample.sessionId !== exec?.agent?.session?.id || Date.now() - sample.observedAt > controlBudget) return null;
    statusObservations.delete(page);
    const expected = bridge.statusNavigationContinuationInfo?.(sample.sessionId, sample.receipt, page);
    if (!expected) return null;
    const outcome = await resumeNavigation(exec, expected);
    return outcome?.ok === true && outcome.continued === true ? outcome : null;
  }

  /** Independent observation only. Never calls the readiness/recovery path or page queue. */
  async function diagnose(exec) {
    let host; let sessionId; let
      lifetime;
    const observation = (extra) => ({
      observationOnly: true,
      ...(sessionId === undefined ? {} : { sessionId }),
      ...(host === undefined ? {} : { host }),
      proofUnavailable: true,
      client: null,
      ...extra,
    });
    try {
      const agent = exec?.agent;
      sessionId = agent?.session?.id;
      if (typeof sessionId !== 'string' || !SESSION.test(sessionId) || agent?.id !== sessionId) return refusal('SESSION_REQUIRED');
      if (exec?.signal?.aborted) return refusal('ABORTED');
      if (closed || bridge?.closed) return refusal('DRIVER_STOPPED');
      if (typeof bridge.diagnosticFor !== 'function') return observation(refusal('PROOF_UNAVAILABLE'));
      host = bridge.diagnosticFor(sessionId);
      const panelId = host?.panelId;
      if (
        host?.sessionId !== sessionId ||
        host.proofUnavailable !== false ||
        typeof panelId !== 'string' ||
        !PANEL.test(panelId)
      ) {
        return observation({ ok: true });
      }
      // No exact retained owner means no query, including no untargeted broadcast.
      if (diagnoses.size >= 16) return observation(refusal('CONTROL_UNAVAILABLE'));
      const inspect = ctx?.get?.('cordisInspect');
      if (typeof inspect?.query !== 'function') return observation(refusal('CONTROL_UNAVAILABLE'));
      lifetime = new AbortController();
      diagnoses.add(lifetime);
      const signal = exec?.signal
        ? AbortSignal.any([exec.signal, lifetime.signal])
        : lifetime.signal;
      const answer = await bounded(
        (operationSignal) =>
          inspect.query(
            'client',
            NATIVE_CONTROL_PROVIDER,
            NATIVE_DIAGNOSTIC_METHOD,
            { sessionId, panelId },
            agent,
            operationSignal,
          ),
        signal,
        controlBudget,
        'CONTROL_TIMEOUT',
        'CONTROL_UNAVAILABLE',
      );
      if (!answer.ok) return observation(answer);
      if (signal.aborted) return observation(refusal(abortCode(signal)));
      if (closed || bridge.closed) return observation(refusal('DRIVER_STOPPED'));
      // Read raw maps again after the await, without pruning or altering ownership.
      host = bridge.diagnosticFor(sessionId);
      if (
        host?.sessionId !== sessionId ||
        host.proofUnavailable !== false ||
        host.panelId !== panelId
      ) return observation(refusal('PROOF_UNAVAILABLE'));
      const { value } = answer;
      if (exactKeys(value, ['ok', 'code']) && value.ok === false) {
        return observation(
          refusal(Object.hasOwn(MESSAGES, value.code) ? value.code : 'CONTROL_UNAVAILABLE'),
        );
      }
      if (
        !exactKeys(value, ['ok', 'sessionId', 'panelId', 'diagnostic']) ||
        value.ok !== true ||
        value.sessionId !== sessionId ||
        value.panelId !== panelId
      ) return observation(refusal('CONTROL_UNAVAILABLE'));
      const diagnostic = safeDiagnostic(value.diagnostic);
      if (diagnostic === null) return observation(refusal('CONTROL_UNAVAILABLE'));
      return observation({ ok: true, panelId, proofUnavailable: false, client: diagnostic });
    } catch {
      return observation(refusal('CONTROL_UNAVAILABLE'));
    } finally {
      if (lifetime) diagnoses.delete(lifetime);
    }
  }

  function close() {
    if (closed) return;
    closed = true;
    for (const flight of flights.values()) flight.controller.abort('DRIVER_STOPPED');
    flights.clear();
    for (const lifetime of diagnoses) lifetime.abort('DRIVER_STOPPED');
    diagnoses.clear();
    for (const lifetime of resumptions.values()) lifetime.abort('DRIVER_STOPPED');
    resumptions.clear();
    for (const lifetime of captureInspections) lifetime.abort('DRIVER_STOPPED');
    captureInspections.clear();
  }

  return {
    ensurePanel,
    previewReadonly,
    resumeReadonly,
    previewNavigation,
    resumeNavigation,
    prepareCapture,
    observeBlockedPage,
    continueObservedNavigation,
    diagnose,
    close,
  };
}
