/** Hardened queue for the upstream sidebar client protocol. No processes or windows. */
import { randomUUID } from 'node:crypto';
import { ReadonlyContinuationHost, validReadonlyRegistration } from './readonly-continuation.js';
import { CaptureLaneHost, CAPTURE_POLICY_VERSION } from './capture-lane.js';
import {
  NavigationContinuationHost,
  STATUS_CONTINUATION_POLICY,
  navigationParamsData,
  navigationCallSource,
  navigationFailureCode,
} from './navigation-continuation.js';

const SESSION = /^session-[A-Za-z0-9-]{8,100}$/;
const PANEL = /^[A-Za-z0-9_-]{8,100}$/;
const PANEL_TTL = 35000;
const RECEIPT_LIMIT = 128;
// Never retain arbitrary method strings, page arguments, results or errors in evidence.
const RECEIPT_METHODS = new Set([
  'health',
  'state',
  'tabs',
  'tabNew',
  'tabClose',
  'tabActivate',
  'navigate',
  'back',
  'forward',
  'reload',
  'snapshot',
  'readText',
  'evaluate',
  'scroll',
  'click',
  'type',
  'hover',
  'press',
  'select',
  'wait',
  'files',
  'capture',
]);
const validSession = (value) => typeof value === 'string' && SESSION.test(value);
const validPanel = (value) => typeof value === 'string' && PANEL.test(value);
const failure = (code, message) => Object.assign(new Error(message), { code });
const unknownFailure = () =>
  failure(
    'TIMEOUT',
    '已领取的浏览器操作超过原时限，执行结果未知；不会取消原生操作、转交或自动重放。可用 browser_status 复查原标签，用 browser_diagnose 查看回执，不要刷新或重试提交。',
  );
const captureUnknownFailure = () =>
  failure(
    'CAPTURE_RESULT_UNKNOWN',
    '本次原生截图结果未知，图片导出已撤销；原生是否结束以独立元数据为准，未取消或重放。此新策略截图保留在独立像素故障域；请用 browser_diagnose 核对 blockingUnknownCount，其他操作仍按原安全规则判断，原生未结束前禁止再次截图。',
  );

export class BrowserBridge {
  #observationOwners = new WeakMap();
  #readonly = new ReadonlyContinuationHost(
    this,
    (receipt) => this.#capture.isolated(receipt) || this.#navigation.exempt(receipt),
  );
  #capture = new CaptureLaneHost(this, (registration) => this.#readonly.registered(registration));
  #navigation = new NavigationContinuationHost(
    this,
    (registration) => this.#readonly.registered(registration),
    (receipt) => this.#blocking(receipt),
    (sessionId, panelId, registration, expected, next) =>
      this.#readonly.advanceEpoch(sessionId, panelId, registration, expected, next),
  );
  #blocking(receipt) {
    return this.#readonly.blocking(receipt) && !this.#capture.isolated(receipt);
  }
  constructor({ timeoutMs = 30000, applicationOrigins = [] } = {}) {
    this.applicationOrigins = applicationOrigins;
    this.timeoutMs = timeoutMs;
    this.pending = [];
    this.inflight = new Map();
    this.registrations = new Map();
    // Liveness registrations do not prove that commands are being answered.
    this.responses = new Map();
    this.pollEpochs = new Map();
    this.waiters = new Set();
    // Metadata only. Unknown delivery is pinned until explicit future proof exists;
    // neither time, diagnosis, heartbeat nor a late result can silently clear it.
    this.receipts = new Map();
    this.closed = false;
  }
  hasUnknown(sessionId) {
    return [...this.receipts.values()].some(
      (item) => item.sessionId === sessionId && item.state === 'result-unknown',
    );
  }
  hasBlockingUnknown(sessionId) {
    return [...this.receipts.values()].some(
      (item) => item.sessionId === sessionId && this.#blocking(item),
    );
  }
  busyFor(sessionId) {
    return (
      this.hasBlockingUnknown(sessionId) ||
      [...this.pending, ...this.inflight.values()].some((item) => item.sessionId === sessionId)
    );
  }
  pinnedOwner(sessionId) {
    const owners = new Set(
      [...this.receipts.values()]
        .filter((item) => item.sessionId === sessionId && this.#blocking(item))
        .map((item) => item.panelId),
    );
    return owners.size === 1 ? [...owners][0] : undefined;
  }
  receiptRoom() {
    // Privately planned native captures have their own bounded evidence quota.
    const count = () =>
      [...this.receipts.values()].filter((item) => !this.#capture.ownsReceipt(item)).length +
      this.pending.filter((item) => !this.#capture.planned(item)).length;
    for (const [id, item] of this.receipts) {
      if (count() < RECEIPT_LIMIT) break;
      if (item.state === 'accepted' && !this.#capture.ownsReceipt(item)) this.receipts.delete(id);
    }
    return count() < RECEIPT_LIMIT;
  }
  call(method, params = {}, options = {}) {
    if (this.closed) return Promise.reject(failure('CLOSED', '浏览器桥接已关闭'));
    if (!validSession(options.sessionId)) {
      return Promise.reject(
        failure('SESSION_REQUIRED', '必须提供真实发起会话；不会使用默认页、当前页或父会话代替'),
      );
    }
    if (typeof method !== 'string' || !method || method.length > 100) return Promise.reject(failure('INVALID_COMMAND', '浏览器命令无效'));
    if (this.hasBlockingUnknown(options.sessionId)) {
      return Promise.reject(
        failure(
          'RESULT_UNKNOWN',
          '本会话仍有结果未知的操作。请用 browser_status 复查原标签一次；未核实前不会放行或重放。',
        ),
      );
    }
    if (this.pending.length + this.inflight.size >= 128) return Promise.reject(failure('QUEUE_FULL', '浏览器命令队列已满'));
    if (method === 'capture' && this.#capture.blocked()) {
      return Promise.reject(
        failure('CAPTURE_PENDING', '已有未确认结束的原生截图；不会并发调用、取消或重放。'),
      );
    }
    const prepared = Object.hasOwn(options, 'capturePreparation');
    const capturePlan = prepared
      ? this.#capture.consume(options.capturePreparation, method, params, options.sessionId)
      : null;
    if (prepared && (!capturePlan || options.sensitive === true)) return Promise.reject(failure('PROOF_UNAVAILABLE', '截图私有预检证明无效；原生截图未执行。'));
    if (capturePlan ? !this.#capture.room() : !this.receiptRoom()) {
      return Promise.reject(
        failure(
          capturePlan ? 'CAPTURE_LIMIT' : 'RECEIPT_LIMIT',
          '浏览器收据证据已达安全上限；不会清除未知结果以继续执行。',
        ),
      );
    }
    if (capturePlan) params = { tabId: capturePlan.tabId };
    let encoded;
    let navigationSource;
    try {
      if (params === null || typeof params !== 'object' || Array.isArray(params)) throw new Error('invalid params');
      if (method === 'navigate') {
        params = navigationParamsData(params);
        if (!params) throw new Error('navigation params must be own data');
        navigationSource = navigationCallSource(params);
      }
      const origins =
        typeof this.applicationOrigins === 'function'
          ? this.applicationOrigins()
          : this.applicationOrigins;
      if (
        !Array.isArray(origins) ||
        origins.some((value) => !['http:', 'https:'].includes(new URL(value).protocol))
      ) throw new Error('invalid application origin');
      params = { ...params, deniedAppOrigins: [...origins] };
      encoded = JSON.stringify(params);
    } catch {
      return Promise.reject(failure('INVALID_COMMAND', '浏览器参数或应用来源无法安全确定'));
    }
    if (!encoded || Buffer.byteLength(encoded) > 1024 * 1024) return Promise.reject(failure('COMMAND_TOO_LARGE', '浏览器参数超过限制'));
    if (options.signal?.aborted) return Promise.reject(failure('ABORTED', '浏览器操作已取消'));
    if (options.waitForPanel === false && !this.attachedTo(options.sessionId)) {
      return Promise.reject(
        failure('PANEL_NOT_OPEN', '请在当前会话打开 DSH 侧栏；不会打开独立窗口'),
      );
    }
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const ms = Math.max(
        1,
        Math.floor(Math.min(300000, Number(options.timeoutMs ?? this.timeoutMs) || 30000)),
      );
      const createdAt = Date.now();
      const record = {
        id,
        method,
        params,
        sessionId: options.sessionId,
        sensitive: options.sensitive === true,
        ...(navigationSource && options.statusContinuation === true && options.sensitive !== true
          ? { statusContinuation: STATUS_CONTINUATION_POLICY } : {}),
        createdAt,
        deadline: createdAt + ms,
      };
      // The original method and URL, not a later public receipt tag, mint this weak plan.
      this.#navigation.plan(record, navigationSource);
      if (capturePlan && !this.#capture.reserve(record, capturePlan)) {
        reject(failure('CAPTURE_PENDING', '截图预留失败；原生截图未执行。'));
        return;
      }
      let finished = false;
      const finish = (fn, value) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', aborted);
        this.pending = this.pending.filter((r) => r !== record);
        this.inflight.delete(id);
        this.#capture.finished(record);
        // Capture history may retain this exact record identity as evidence.
        // Drop Promise-resolver closures so metadata cannot pin raw PNG/results.
        const forgetResult = () => {};
        record.resolve = forgetResult;
        record.reject = forgetResult;
        fn(value);
        this.wake();
      };
      record.resolve = (value) => finish(resolve, value);
      record.reject = (error) => {
        if (finished) return;
        const receipt = this.receipts.get(id);
        if (this.#capture.unadmitted(record)) {
          if (receipt?.state === 'delivered') {
            receipt.state = 'accepted';
            receipt.acceptedAt = Date.now();
          }
          // A private plan without an admission cannot have invoked the fixed native API.
          const negative = this.#capture.unadmitted(record, 'NEGATIVE_DIAGNOSTIC');
          error = failure(
            error?.code === 'ABORTED' ? 'ABORTED' : 'CAPTURE_NOT_EXECUTED',
            `截图未获原生准入，已知未执行；不会自动重放。${
              negative === undefined ? '' : ` NEGATIVE_DIAGNOSTIC [HOST16_NEGATIVE_${negative}]`
            }`,
          );
        } else if (receipt?.state === 'delivered') receipt.state = 'result-unknown';
        if (
          receipt?.state === 'result-unknown' &&
          method === 'capture' &&
          !this.#capture.planned(record)
        ) this.#capture.markLegacyUnknown(id);
        if (
          receipt?.state === 'result-unknown' &&
          this.#capture.isolated(receipt) &&
          ['TIMEOUT', 'RESULT_UNKNOWN', 'PANEL_DISCONNECTED'].includes(error?.code)
        ) error = captureUnknownFailure();
        if (
          receipt?.state === 'result-unknown' ||
          ['TIMEOUT', 'PANEL_NOT_OPEN', 'PANEL_DISCONNECTED'].includes(error?.code)
        ) this.responses.delete(options.sessionId);
        finish(reject, error);
      };
      const timer = setTimeout(
        () =>
          record.reject(
            record.panelId
              ? unknownFailure()
              : failure(
                'PANEL_NOT_OPEN',
                '浏览器命令在原时限内未被领取，网页动作未开始；不会自动重试。',
              ),
          ),
        ms,
      );
      const aborted = () =>
        record.reject(
          failure(
            'ABORTED',
            record.panelId
              ? '工具等待已取消，但已领取的原生操作未被取消，结果未知；禁止自动重放。'
              : '未领取的浏览器操作已取消',
          ),
        );
      options.signal?.addEventListener('abort', aborted, { once: true });
      this.pending.push(record);
      if (options.signal?.aborted) aborted();
      else this.wake();
    });
  }
  prune() {
    const now = Date.now();
    for (const [id, panel] of this.registrations) {
      if (now - panel.seenAt > PANEL_TTL) {
        const executing = [...this.inflight.values()].filter(
          (item) => item.panelId === id && item.sessionId === panel.sessionId,
        );
        // No poll is expected while the unique consumer is executing. Preserve its
        // exact lease through the ORIGINAL deadline, never a renewed 35-second timer.
        if (executing.some((item) => now < item.deadline)) continue;
        for (const item of executing) item.reject(unknownFailure());
        if (
          [...this.receipts.values()].some(
            (item) =>
              item.panelId === id && item.sessionId === panel.sessionId && this.#blocking(item),
          )
        ) continue;
        this.registrations.delete(id);
      }
    }
  }
  ownerFor(sessionId) {
    if (!validSession(sessionId) || this.closed) return undefined;
    this.prune();
    return (
      this.pinnedOwner(sessionId) ??
      [...this.registrations].find(([, panel]) => panel.sessionId === sessionId)?.[0]
    );
  }
  claimPanel(sessionId, panelId, identity) {
    // Only an actual native-control acknowledgement may mint a trusted generation.
    // Poll/page params and pre-existing legacy workers cannot bootstrap this proof.
    if (
      !validSession(sessionId) ||
      !validPanel(panelId) ||
      this.closed ||
      this.busyFor(sessionId) ||
      (identity !== undefined && !validReadonlyRegistration(identity)) ||
      (identity === undefined
        ? this.#readonly.wasControlled(sessionId)
        : !this.#readonly.canRegister(sessionId))
    ) return false;
    if (
      [...this.receipts.values()].some(
        (item) => item.panelId === panelId && item.sessionId !== sessionId && this.#blocking(item),
      )
    ) return false;
    const existing = this.registrations.get(panelId);
    if (
      existing &&
      (existing.sessionId !== sessionId ||
        (existing.generationId !== undefined && identity === undefined))
    ) return false;
    for (const [id, panel] of this.registrations) if (panel.sessionId === sessionId && id !== panelId) this.registrations.delete(id);
    const registration = {
      sessionId,
      seenAt: Date.now(),
      ...(identity === undefined
        ? {}
        : {
          ...identity,
          continuationEpoch: this.#readonly.epochFor(sessionId, panelId, identity.generationId),
        }),
    };
    this.registrations.set(panelId, registration);
    if (identity !== undefined) {
      this.#readonly.register(registration);
      this.#capture.register(registration, panelId);
    }
    this.responses.delete(sessionId);
    this.pollToken(sessionId, true);
    this.wake();
    return true;
  }
  releaseIdlePanel(sessionId, panelId) {
    if (
      !validSession(sessionId) ||
      !validPanel(panelId) ||
      this.closed ||
      this.registrations.get(panelId)?.sessionId !== sessionId ||
      this.busyFor(sessionId)
    ) return false;
    this.registrations.delete(panelId);
    this.responses.delete(sessionId);
    this.pollToken(sessionId, true);
    this.wake();
    return true;
  }
  poll(panelId, sessionId, identity, continuationEpoch = 0) {
    if (this.closed) return null;
    if (!validPanel(panelId) || !validSession(sessionId)) throw failure('SESSION_REQUIRED', '面板必须明确绑定自己的真实会话');
    // Validate identity BEFORE pruning/heartbeat. An old poll cannot mutate or
    // downgrade a registered generation; an unregistered poll is always legacy.
    let generationId = identity;
    if (identity !== undefined && typeof identity === 'object') {
      if (
        identity === null ||
        Array.isArray(identity) ||
        Object.keys(identity).length !== 2 ||
        !Object.hasOwn(identity, 'generationId') ||
        !Object.hasOwn(identity, 'continuationEpoch')
      ) return null;
      generationId = identity.generationId;
      continuationEpoch = identity.continuationEpoch;
    }
    const current = this.registrations.get(panelId);
    // A modern poll never claims or bootstraps a lease. After prune/release,
    // even the latest epoch must await a fresh authenticated control claim;
    // omitting identity cannot erase the SID's sticky controlled history.
    if (identity !== undefined && current?.generationId === undefined) return null;
    if (identity === undefined && this.#readonly.wasControlled(sessionId)) return null;
    if (
      current?.generationId !== undefined &&
      (!this.#readonly.registered(current) ||
        generationId !== current.generationId ||
        continuationEpoch !== current.continuationEpoch)
    ) return null;
    if (
      identity !== undefined &&
      (typeof generationId !== 'string' ||
        !PANEL.test(generationId) ||
        !Number.isSafeInteger(continuationEpoch) ||
        continuationEpoch < 0)
    ) return null;
    this.prune();
    const existing = this.registrations.get(panelId);
    if (current?.generationId !== undefined && existing !== current) return null;
    if (existing && existing.sessionId !== sessionId) return null;
    if (
      [...this.receipts.values()].some(
        (item) => item.panelId === panelId && item.sessionId !== sessionId && this.#blocking(item),
      )
    ) return null;
    const pinned = this.pinnedOwner(sessionId);
    if (pinned !== undefined && pinned !== panelId) return null;
    const owner = [...this.registrations].find(
      ([id, panel]) => id !== panelId && panel.sessionId === sessionId,
    );
    if (owner) return null;
    const registration = existing ?? { sessionId, seenAt: Date.now() };
    registration.seenAt = Date.now();
    this.registrations.set(panelId, registration);
    if (
      this.hasBlockingUnknown(sessionId) ||
      [...this.inflight.values()].some((r) => r.sessionId === sessionId)
    ) return null;
    const at = this.pending.findIndex((r) => r.sessionId === sessionId);
    if (at < 0) return null;
    const record = this.pending[at];
    const receivedAt = Date.now();
    const budgetMs = Math.max(0, record.deadline - receivedAt);
    if (budgetMs <= 0) {
      record.reject(
        failure('PANEL_NOT_OPEN', '浏览器命令在原时限内未被领取，网页动作未开始；不会自动重试。'),
      );
      return null;
    }
    this.pending.splice(at, 1);
    record.panelId = panelId;
    const receipt = {
      id: record.id,
      sessionId,
      panelId,
      method: RECEIPT_METHODS.has(record.method) ? record.method : 'other',
      receivedAt,
      deadline: record.deadline,
      state: 'delivered',
    };
    this.#readonly.delivered(receipt, registration, record.method);
    if (this.#readonly.registered(registration)) {
      this.#observationOwners.set(receipt, Object.freeze({
        registration,
        generationId: registration.generationId,
        continuationEpoch: registration.continuationEpoch,
      }));
    }
    const navigationDelivered = this.#navigation.delivered(record, receipt, registration);
    const capture = this.#capture.planned(record);
    if (capture && !this.#capture.deliver(record, receipt, registration)) {
      record.reject(failure('PROOF_UNAVAILABLE', '截图预检身份已变化；原生截图未执行。'));
      return null;
    }
    this.receipts.set(record.id, receipt);
    this.inflight.set(record.id, record);
    return {
      id: record.id,
      method: record.method,
      params: record.params,
      sessionId,
      sensitive: record.sensitive,
      budgetMs,
      deadlineAt: record.deadline,
      ...(navigationDelivered && record.statusContinuation === STATUS_CONTINUATION_POLICY
        ? { statusContinuation: STATUS_CONTINUATION_POLICY } : {}),
      ...(capture ? { capturePolicyVersion: CAPTURE_POLICY_VERSION } : {}),
    };
  }
  pollToken(sessionId, replace = false) {
    if (replace || !this.pollEpochs.has(sessionId)) {
      this.pollEpochs.delete(sessionId);
      this.pollEpochs.set(sessionId, randomUUID());
      if (this.pollEpochs.size > 256) this.pollEpochs.delete(this.pollEpochs.keys().next().value);
    }
    return this.pollEpochs.get(sessionId);
  }
  refreshIdlePolls(sessionId) {
    if (!validSession(sessionId) || this.closed || this.busyFor(sessionId)) return false;
    this.pollToken(sessionId, true);
    this.wake();
    return true;
  }
  async pollWait(panelId, sessionId, waitMs = 25000, signal, identity, continuationEpoch = 0) {
    if (this.closed || signal?.aborted) return null;
    if (!validPanel(panelId) || !validSession(sessionId)) throw failure('SESSION_REQUIRED', '面板必须明确绑定自己的真实会话');
    const epoch = this.pollToken(sessionId);
    const immediate = this.poll(panelId, sessionId, identity, continuationEpoch);
    if (immediate !== null || this.closed || signal?.aborted) return immediate;
    if (this.waiters.size >= 64) throw failure('QUEUE_FULL', '侧栏等待连接超过限制');
    await new Promise((resolve) => {
      let timer;
      const cleanup = () => {
        clearTimeout(timer);
        this.waiters.delete(cleanup);
        signal?.removeEventListener('abort', cleanup);
        resolve();
      };
      timer = setTimeout(cleanup, Math.max(0, Math.min(29000, Number(waitMs) || 0)));
      this.waiters.add(cleanup);
      signal?.addEventListener('abort', cleanup, { once: true });
    });
    return this.closed || signal?.aborted || this.pollEpochs.get(sessionId) !== epoch
      ? null
      : this.poll(panelId, sessionId, identity, continuationEpoch);
  }
  wake() {
    for (const wake of [...this.waiters]) wake();
  }
  attachedTo(sessionId) {
    this.prune();
    return this.hasRegistrationFor(sessionId);
  }
  hasRegistrationFor(sessionId) {
    if (!validSession(sessionId) || this.closed) return false;
    return [...this.registrations.values()].some((panel) => panel.sessionId === sessionId);
  }
  responsiveTo(sessionId, maxAgeMs = 30000) {
    return (
      !this.hasBlockingUnknown(sessionId) &&
      this.attachedTo(sessionId) &&
      this.responses.has(sessionId) &&
      Date.now() - this.responses.get(sessionId) <= maxAgeMs
    );
  }
  settle(panelId, id, outcome) {
    const receipt = this.receipts.get(id);
    const record = this.inflight.get(id);
    if (!receipt || receipt.panelId !== panelId) return { accepted: false };
    // Only an already privately planned, unadmitted record uses a no-getter
    // equivalent of the basic outcome check. Leave every other lane unchanged.
    const validOutcome =
      record && this.#capture.unadmitted(record)
        ? recordOutcomeData(outcome)
        : recordOutcome(outcome);
    if (!validOutcome) return { accepted: false };
    const panel = this.registrations.get(panelId);
    if (panel && panel.sessionId !== receipt.sessionId) return { accepted: false };
    if (record && record.panelId === panelId && Date.now() >= record.deadline) record.reject(unknownFailure());
    if (receipt.state === 'result-unknown') {
      // A late exact receipt is evidence ONLY, not a successful old tool result,
      // a heartbeat, readiness proof, or permission to move/clear the lease.
      receipt.lateReturnedAt ??= Date.now();
      return {
        accepted: false,
        receiptRecorded: true,
        ...(this.#capture.isolated(receipt) ? { captureIsolated: true } : {}),
      };
    }
    if (
      !record ||
      record.panelId !== panelId ||
      panel?.sessionId !== record.sessionId ||
      receipt.state !== 'delivered'
    ) return { accepted: false };
    if (this.#capture.unadmitted(record)) {
      receipt.state = 'accepted';
      receipt.acceptedAt = Date.now();
      this.#capture.knownSettlement(receipt, outcome);
      record.reject(failure('CAPTURE_NOT_EXECUTED', '截图未获原生准入，已知未执行。'));
      return { accepted: true };
    }
    if (outcome.outcomeUnknown === true) {
      // The native observer may quarantine before this Host's timer fires. An
      // acknowledgement accepts that evidence, never completion or readiness.
      receipt.state = 'result-unknown';
      if (!this.#capture.isolated(receipt)) panel.seenAt = Date.now();
      this.responses.delete(record.sessionId);
      record.reject(
        failure(
          'RESULT_UNKNOWN',
          '侧栏报告已领取的原生操作仍未确认结束，执行结果未知；不会取消、转交或自动重放。可用 browser_status 复查原标签，用 browser_diagnose 查看回执。',
        ),
      );
      return {
        accepted: false,
        receiptRecorded: true,
        outcomeUnknown: true,
        ...(this.#capture.isolated(receipt) ? { captureIsolated: true } : {}),
      };
    }
    receipt.state = 'accepted';
    receipt.acceptedAt = Date.now();
    this.#capture.knownSettlement(receipt, outcome);
    panel.seenAt = Date.now();
    this.responses.delete(record.sessionId);
    this.responses.set(record.sessionId, Date.now());
    if (this.responses.size > 256) this.responses.delete(this.responses.keys().next().value);
    if (outcome.ok === true) {
      let encoded;
      try {
        encoded = JSON.stringify(outcome.value);
      } catch {
        encoded = undefined;
      }
      if (encoded !== undefined && Buffer.byteLength(encoded) > 8 * 1024 * 1024) record.reject(failure('RESULT_TOO_LARGE', '侧栏结果超过限制'));
      else record.resolve(outcome.value);
    } else {
      const navigationFailure = record.method === 'navigate' ? navigationFailureCode(outcome) : undefined;
      if (navigationFailure) record.reject(failure(navigationFailure, 'Native navigation rejected; raw detail omitted'));
      else record.reject(failure('PANEL_ERROR', String(outcome.error ?? '侧栏操作失败').slice(0, 500)));
    }
    return { accepted: true };
  }
  // Explicit control-plane protocol only. These never dispatch/replay a page command.
  admitReadonly(payload) {
    return this.#readonly.admit(payload);
  }
  admitNavigation(payload) {
    return this.#navigation.admit(payload);
  }
  navigationContinuationInfo(sessionId) {
    if (!validSession(sessionId)) return { ok: false, eligible: false, code: 'SESSION_REQUIRED' };
    return this.#navigation.preview(sessionId);
  }
  statusNavigationContinuationInfo(sessionId, receipt, page) {
    return validSession(sessionId) ? this.#navigation.previewForStatus(sessionId, receipt, page) : null;
  }
  beginNavigationContinuation(sessionId, expected) {
    return validSession(sessionId) ? this.#navigation.begin(sessionId, expected) : null;
  }
  navigationContinuationCurrent(transaction) {
    return this.#navigation.current(transaction);
  }
  navigationContinuationInput(transaction) {
    return this.#navigation.input(transaction);
  }
  acknowledgeNavigationContinuation(transaction, input, answer) {
    return this.#navigation.acknowledge(transaction, input, answer);
  }
  navigationContinuationResult(transaction) {
    return this.#navigation.result(transaction);
  }
  prepareCapture(sessionId, metadata) {
    return validSession(sessionId) ? this.#capture.prepare(sessionId, metadata) : null;
  }
  admitCapture(payload) {
    return this.#capture.admit(payload);
  }
  settleCapture(payload) {
    return this.#capture.settle(payload);
  }
  captureStatusFor(sessionId) {
    if (!validSession(sessionId)) throw failure('SESSION_REQUIRED', '截图诊断必须提供真实发起会话');
    return this.#capture.status(sessionId);
  }
  readonlyContinuationInfo(sessionId) {
    if (!validSession(sessionId)) return { ok: false, eligible: false, code: 'SESSION_REQUIRED' };
    return this.#readonly.preview(sessionId);
  }
  beginReadonlyContinuation(sessionId, expected) {
    return validSession(sessionId) ? this.#readonly.begin(sessionId, expected) : null;
  }
  readonlyContinuationCurrent(transaction) {
    return this.#readonly.current(transaction);
  }
  readonlyContinuationInput(transaction) {
    return this.#readonly.input(transaction);
  }
  acknowledgeReadonlyContinuation(transaction, input, answer) {
    return this.#readonly.acknowledge(transaction, input, answer);
  }
  readonlyContinuationResult(transaction) {
    return this.#readonly.result(transaction);
  }
  /** Exact delivery owner for a bounded page-state read; never changes a receipt or lease. */
  blockedPageObservationFor(sessionId) {
    if (this.closed || !validSession(sessionId)) return null;
    const blocked = [...this.receipts.values()].filter((r) => r.sessionId === sessionId && this.#blocking(r));
    const owners = [...this.registrations].filter(([, r]) => r.sessionId === sessionId);
    if (blocked.length !== 1 || owners.length !== 1) return null;
    const [receipt] = blocked;
    const [[panelId, registration]] = owners;
    const proof = this.#observationOwners.get(receipt);
    if (
      !proof || proof.registration !== registration || !this.#readonly.registered(registration) ||
      receipt.panelId !== panelId || this.receipts.get(receipt.id) !== receipt ||
      receipt.generationId !== proof.generationId || registration.generationId !== proof.generationId ||
      registration.continuationEpoch !== proof.continuationEpoch ||
      [...this.inflight.values()].some((r) => r.sessionId === sessionId)
    ) return null;
    return { registration, receipt };
  }
  /** Pure observation: no pruning, polling, claim, refresh, response or TTL mutation. */
  diagnosticFor(sessionId) {
    if (!validSession(sessionId)) throw failure('SESSION_REQUIRED', '诊断必须提供真实发起会话');
    const rawReceipts = [...this.receipts.values()].filter((item) => item.sessionId === sessionId);
    const receipts = rawReceipts.map((item) => ({ ...item }));
    const inflight = [...this.inflight.values()].filter((item) => item.sessionId === sessionId);
    const owners = new Set([
      ...[...this.registrations]
        .filter(([, item]) => item.sessionId === sessionId)
        .map(([id]) => id),
      ...inflight.map((item) => item.panelId),
      ...rawReceipts.filter((item) => this.#blocking(item)).map((item) => item.panelId),
    ]);
    const only = owners.size === 1 ? [...owners][0] : undefined;
    const panelId =
      validPanel(only) &&
      (!this.registrations.has(only) || this.registrations.get(only).sessionId === sessionId)
        ? only
        : null;
    return {
      sessionId,
      panelId,
      proofUnavailable: panelId === null,
      closed: this.closed,
      pendingCount: this.pending.filter((item) => item.sessionId === sessionId).length,
      inflightCount: inflight.length,
      unknownCount: receipts.filter((item) => item.state === 'result-unknown').length,
      blockingUnknownCount: rawReceipts.filter((item) => this.#blocking(item)).length,
      receipts,
      capture: this.captureStatusFor(sessionId),
    };
  }
  panels() {
    this.prune();
    return [...this.registrations].map(([id, panel]) => ({
      id,
      ...panel,
      ageMs: Date.now() - panel.seenAt,
    }));
  }
  get attached() {
    this.prune();
    return !this.closed && this.registrations.size > 0;
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    for (const record of [...this.pending, ...this.inflight.values()]) record.reject(failure('CLOSED', '浏览器桥接已关闭'));
    this.registrations.clear();
    this.responses.clear();
    this.pollEpochs.clear();
    this.wake();
  }
}

// The private unadmitted lane cannot invoke getters just to deny/classify a
// failure. Preserve ordinary data DTO semantics, including benign extra keys
// and inherited data fields, but an accessor cannot supply a boolean proof.
const recordOutcomeData = (value) => {
  try {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
    const field = (key) => {
      const seen = new Set();
      for (let object = value; object !== null; object = Object.getPrototypeOf(object)) {
        if (seen.has(object) || seen.size >= 128) return { invalid: true };
        seen.add(object);
        const descriptor = Object.getOwnPropertyDescriptor(object, key);
        if (descriptor) {
          return Object.hasOwn(descriptor, 'value')
            ? { value: descriptor.value }
            : { invalid: true };
        }
      }
      return { absent: true };
    };
    const ok = field('ok');
    const unknown = field('outcomeUnknown');
    return (
      !ok.invalid &&
      !unknown.invalid &&
      typeof ok.value === 'boolean' &&
      (unknown.absent || typeof unknown.value === 'boolean') &&
      (unknown.value !== true || ok.value === false)
    );
  } catch {
    return false;
  }
};
const recordOutcome = (value) =>
  value !== null &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  typeof value.ok === 'boolean' &&
  (!('outcomeUnknown' in value) || typeof value.outcomeUnknown === 'boolean') &&
  (value.outcomeUnknown !== true || value.ok === false);
