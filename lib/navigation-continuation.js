/** Navigation-only Host capabilities. Never upgrade a historical/retagged receipt. */
import { randomUUID } from 'node:crypto';

export const NAVIGATION_POLICY_VERSION = 'navigation-continuation-v1';
export const NAVIGATION_ADMISSION_POLICY = 'native-navigation-origin-v1';
export const STATUS_CONTINUATION_POLICY = 'exact-status-v1';
const NAVIGATION_FAILURE_CODES = new Set([
  'NAVIGATION_INTERRUPTED',
  'NAVIGATION_DNS_FAILED',
  'NAVIGATION_CONNECTION_FAILED',
  'NAVIGATION_NETWORK_TIMEOUT',
  'NAVIGATION_PROXY_FAILED',
  'NAVIGATION_TLS_FAILED',
  'NAVIGATION_NATIVE_REJECTED',
]);

// Negative diagnostics are not receipt or continuation proofs.
export function navigationFailureCode(outcome) {
  try {
    const field = Object.getOwnPropertyDescriptor(outcome, 'navigationFailure');
    if (field?.enumerable === true && Object.hasOwn(field, 'value') &&
        NAVIGATION_FAILURE_CODES.has(field.value)) return field.value;
  } catch {
    // Invalid diagnostic data stays on the generic failure path.
  }
  return undefined;
}

const ID = /^[A-Za-z0-9_-]{8,100}$/;
const TAB = /^[A-Za-z0-9_-]{1,200}$/;
const ADMISSION_KEYS = [
  'panelId',
  'sessionId',
  'id',
  'generationId',
  'policyVersion',
  'origin',
  'tabId',
];
const INFO_KEYS = [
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
const TUPLE_KEYS = [
  'hostInstanceId',
  'sessionId',
  'panelId',
  'generationId',
  'commandId',
  'policyVersion',
  'origin',
  'tabId',
  'continuationEpoch',
];
const INPUT_KEYS = [...TUPLE_KEYS, 'recoveryId', 'phase'];
const ACK_KEYS = [
  'ok',
  ...INPUT_KEYS,
  'nativeStage',
  'nativePending',
  'nativeSettled',
  'operationCount',
  'executing',
  'quarantined',
];
const denied = () => ({ ok: false, code: 'PROOF_UNAVAILABLE' });

/** Read only own data descriptors. Accessors/extra/symbol fields cannot supply proof. */
export function navigationData(value, keys) {
  try {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
    const actual = Reflect.ownKeys(value);
    if (
      actual.length !== keys.length ||
      actual.some((key) => typeof key !== 'string' || !keys.includes(key))
    ) return null;
    const entries = [];
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) return null;
      entries.push([key, descriptor.value]);
    }
    return Object.fromEntries(entries);
  } catch {
    return null;
  }
}
const originOf = (value) => {
  try {
    if (typeof value !== 'string' || value.length > 8192) return null;
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password
      ? url.origin
      : null;
  } catch {
    return null;
  }
};
export function navigationAdmissionData(value) {
  const data = navigationData(value, ADMISSION_KEYS) ?? navigationData(value, [...ADMISSION_KEYS, 'statusContinuation']);
  return data &&
    (!Object.hasOwn(data, 'statusContinuation') || data.statusContinuation === STATUS_CONTINUATION_POLICY) &&
    typeof data.panelId === 'string' &&
    ID.test(data.panelId) &&
    typeof data.sessionId === 'string' &&
    /^session-[A-Za-z0-9-]{8,100}$/.test(data.sessionId) &&
    typeof data.id === 'string' &&
    ID.test(data.id) &&
    typeof data.generationId === 'string' &&
    /^generation-[A-Za-z0-9-]{8,100}$/.test(data.generationId) &&
    data.policyVersion === NAVIGATION_ADMISSION_POLICY &&
    typeof data.origin === 'string' &&
    originOf(data.origin) === data.origin &&
    typeof data.tabId === 'string' &&
    TAB.test(data.tabId)
    ? data
    : null;
}
/** Snapshot before Bridge spreads/serializes params; never run a NAV source getter. */
export function navigationParamsData(value) {
  try {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
    return navigationData(value, Reflect.ownKeys(value));
  } catch {
    return null;
  }
}
export function navigationCallSource(params) {
  const data = navigationParamsData(params);
  if (!data || typeof data.url !== 'string' || !Object.hasOwn(data, 'url')) return null;
  const origin = originOf(data.url);
  const tabId = Object.hasOwn(data, 'tabId') ? data.tabId : undefined;
  if (!origin || (tabId !== undefined && (typeof tabId !== 'string' || !TAB.test(tabId)))) return null;
  return Object.freeze({ url: data.url, origin, tabId });
}

export class NavigationContinuationHost {
  #bridge;
  #registered;
  #blocking;
  #advanceEpoch;
  #hostInstanceId = randomUUID();
  #plans = new WeakMap();
  #deliveries = new WeakMap();
  #proofs = new WeakMap();
  #exemptions = new WeakSet();
  #transactions = new Map();
  constructor(bridge, registered, blocking, advanceEpoch) {
    this.#bridge = bridge;
    this.#registered = registered;
    this.#blocking = blocking;
    this.#advanceEpoch = advanceEpoch;
  }
  exempt(receipt) {
    return this.#exemptions.has(receipt);
  }
  /** Called once by Bridge.call, with the ORIGINAL method/params, before enqueue. */
  plan(record, source) {
    if (
      !source ||
      record.method !== 'navigate' ||
      record.sensitive !== false ||
      this.#plans.has(record)
    ) return false;
    this.#plans.set(
      record,
      Object.freeze({
        token: Object.freeze(Object.create(null)),
        id: record.id,
        sessionId: record.sessionId,
        deadlineAt: record.deadline,
        url: source.url,
        origin: source.origin,
        tabId: source.tabId,
        statusContinuation: record.statusContinuation,
      }),
    );
    return true;
  }
  #original(record, plan) {
    const data = record && navigationParamsData(record);
    const params = data && navigationParamsData(data.params);
    return (
      !!plan &&
      !!data &&
      data.method === 'navigate' &&
      data.sensitive === false &&
      data.statusContinuation === plan.statusContinuation &&
      data.id === plan.id &&
      data.sessionId === plan.sessionId &&
      data.deadline === plan.deadlineAt &&
      !!params &&
      Object.hasOwn(params, 'url') &&
      params.url === plan.url &&
      (Object.hasOwn(params, 'tabId') ? params.tabId : undefined) === plan.tabId
    );
  }
  delivered(record, receipt, registration) {
    const b = this.#bridge;
    const plan = this.#plans.get(record);
    if (
      !this.#original(record, plan) ||
      !this.#registered(registration) ||
      b.registrations.get(record.panelId) !== registration ||
      registration.sessionId !== plan.sessionId ||
      Date.now() >= plan.deadlineAt ||
      receipt.id !== plan.id ||
      receipt.sessionId !== plan.sessionId ||
      receipt.panelId !== record.panelId ||
      receipt.method !== 'navigate' ||
      receipt.deadline !== plan.deadlineAt ||
      [...b.registrations.values()].filter((v) => v.sessionId === plan.sessionId).length !== 1
    ) return false;
    // No record/URL/args reference in retained receipt capability; the weak plan
    // disappears with its finished record. Only bounded origin/tab metadata survives.
    this.#deliveries.set(
      receipt,
      Object.freeze({
        token: plan.token,
        registration,
        generationId: registration.generationId,
        continuationEpoch: registration.continuationEpoch,
        id: plan.id,
        sessionId: plan.sessionId,
        panelId: record.panelId,
        deadlineAt: plan.deadlineAt,
        origin: plan.origin,
        selectedTabId: plan.tabId,
        statusContinuation: plan.statusContinuation,
      }),
    );
    receipt.navigationPolicyVersion = NAVIGATION_POLICY_VERSION;
    receipt.navigationPolicy = NAVIGATION_ADMISSION_POLICY;
    return true;
  }
  admit(payload) {
    const data = navigationAdmissionData(payload);
    const b = this.#bridge;
    if (!data || b.closed) return denied();
    const receipt = b.receipts.get(data.id);
    const record = b.inflight.get(data.id);
    const delivery = receipt && this.#deliveries.get(receipt);
    const plan = record && this.#plans.get(record);
    const registration = b.registrations.get(data.panelId);
    if (
      !receipt ||
      !record ||
      !delivery ||
      !this.#original(record, plan) ||
      delivery.token !== plan.token ||
      receipt.state !== 'delivered' ||
      receipt.method !== 'navigate' ||
      record.panelId !== data.panelId ||
      receipt.id !== data.id ||
      receipt.panelId !== data.panelId ||
      receipt.sessionId !== data.sessionId ||
      receipt.generationId !== data.generationId ||
      receipt.deadline !== delivery.deadlineAt ||
      receipt.navigationPolicyVersion !== NAVIGATION_POLICY_VERSION ||
      receipt.navigationPolicy !== NAVIGATION_ADMISSION_POLICY ||
      delivery.registration !== registration ||
      !this.#registered(registration) ||
      registration.sessionId !== data.sessionId ||
      registration.generationId !== data.generationId ||
      registration.continuationEpoch !== delivery.continuationEpoch ||
      delivery.id !== data.id ||
      delivery.panelId !== data.panelId ||
      delivery.sessionId !== data.sessionId ||
      delivery.generationId !== data.generationId ||
      delivery.origin !== data.origin ||
      (data.statusContinuation !== undefined && data.statusContinuation !== delivery.statusContinuation) ||
      (delivery.selectedTabId !== undefined && delivery.selectedTabId !== data.tabId) ||
      Date.now() >= delivery.deadlineAt ||
      [...b.registrations.values()].filter((v) => v.sessionId === data.sessionId).length !== 1
    ) return denied();
    const previous = this.#proofs.get(receipt);
    if (previous && [...ADMISSION_KEYS, 'statusContinuation'].some((key) => previous[key] !== data[key])) return denied();
    if (!previous) {
      this.#proofs.set(
        receipt,
        Object.freeze({ ...data, registration, delivery, deadlineAt: delivery.deadlineAt }),
      );
      receipt.origin = data.origin;
      receipt.tabId = data.tabId;
    }
    return { ok: true, ...data, deadlineAt: delivery.deadlineAt };
  }
  #candidate(sessionId) {
    const b = this.#bridge;
    if (
      b.closed ||
      b.pending.some((v) => v.sessionId === sessionId) ||
      [...b.inflight.values()].some((v) => v.sessionId === sessionId)
    ) return null;
    const blocking = [...b.receipts.values()].filter(
      (v) => v.sessionId === sessionId && this.#blocking(v),
    );
    if (blocking.length !== 1) return null;
    const receipt = blocking[0];
    const proof = this.#proofs.get(receipt);
    const delivery = this.#deliveries.get(receipt);
    if (
      !proof ||
      !delivery ||
      proof.delivery !== delivery ||
      receipt.state !== 'result-unknown' ||
      receipt.method !== 'navigate' ||
      receipt.navigationPolicyVersion !== NAVIGATION_POLICY_VERSION ||
      receipt.navigationPolicy !== NAVIGATION_ADMISSION_POLICY ||
      receipt.id !== proof.id ||
      receipt.sessionId !== proof.sessionId ||
      receipt.panelId !== proof.panelId ||
      receipt.generationId !== proof.generationId ||
      receipt.origin !== proof.origin ||
      receipt.tabId !== proof.tabId ||
      receipt.deadline !== proof.deadlineAt
    ) return null;
    const owners = [...b.registrations].filter(([, r]) => r.sessionId === sessionId);
    const { registration } = proof;
    if (
      owners.length !== 1 ||
      owners[0][0] !== proof.panelId ||
      owners[0][1] !== registration ||
      delivery.registration !== registration ||
      !this.#registered(registration) ||
      registration.generationId !== proof.generationId ||
      registration.continuationEpoch !== delivery.continuationEpoch ||
      registration.continuationEpoch >= Number.MAX_SAFE_INTEGER
    ) return null;
    return { receipt, proof, registration };
  }
  #info({ receipt, proof, registration }) {
    return {
      ok: true,
      eligible: true,
      hostInstanceId: this.#hostInstanceId,
      sessionId: receipt.sessionId,
      panelId: receipt.panelId,
      generationId: proof.generationId,
      commandId: receipt.id,
      policyVersion: NAVIGATION_ADMISSION_POLICY,
      origin: proof.origin,
      tabId: proof.tabId,
      continuationEpoch: registration.continuationEpoch + 1,
      deadlineAt: receipt.deadline,
    };
  }
  preview(sessionId) {
    const candidate = this.#candidate(sessionId);
    return candidate ? this.#info(candidate) : { ...denied(), eligible: false };
  }
  /** Only a new, ordinary navigate that negotiated this policy before invocation. */
  previewForStatus(sessionId, receipt, page) {
    const candidate = this.#candidate(sessionId);
    if (!candidate || candidate.receipt !== receipt ||
        candidate.proof.statusContinuation !== STATUS_CONTINUATION_POLICY ||
        page.phase !== 'ready' || page.origin !== candidate.proof.origin ||
        page.tabId !== candidate.proof.tabId) return null;
    return this.#info(candidate);
  }
  begin(sessionId, expected) {
    const candidate = this.#candidate(sessionId);
    const supplied = navigationData(expected, INFO_KEYS);
    if (
      !candidate ||
      !supplied ||
      INFO_KEYS.some((key) => supplied[key] !== this.#info(candidate)[key])
    ) return null;
    let transaction = this.#transactions.get(candidate.receipt);
    if (transaction) return this.current(transaction) ? transaction : null;
    if (
      this.#transactions.size >= 128 ||
      [...this.#transactions.values()].filter((v) => v.phase !== 'done').length >= 16
    ) return null;
    const info = this.#info(candidate);
    const tuple = Object.freeze(Object.fromEntries(TUPLE_KEYS.map((key) => [key, info[key]])));
    transaction = { ...candidate, tuple, recoveryId: randomUUID(), phase: 'prepare' };
    this.#transactions.set(candidate.receipt, transaction);
    return transaction;
  }
  current(transaction) {
    if (
      !transaction ||
      this.#transactions.get(transaction.receipt) !== transaction ||
      transaction.phase === 'done'
    ) return false;
    const candidate = this.#candidate(transaction.tuple.sessionId);
    return (
      candidate?.receipt === transaction.receipt &&
      candidate?.proof === transaction.proof &&
      candidate?.registration === transaction.registration &&
      TUPLE_KEYS.every((key) => this.#info(candidate)[key] === transaction.tuple[key])
    );
  }
  input(transaction) {
    return this.current(transaction)
      ? Object.freeze({
        ...transaction.tuple,
        recoveryId: transaction.recoveryId,
        phase: transaction.phase,
      })
      : null;
  }
  acknowledge(transaction, input, answer) {
    const request = navigationData(input, INPUT_KEYS);
    const ack = navigationData(answer, ACK_KEYS);
    if (
      !this.current(transaction) ||
      !request ||
      !ack ||
      ack.ok !== true ||
      request.phase !== transaction.phase ||
      request.recoveryId !== transaction.recoveryId ||
      TUPLE_KEYS.some((key) => request[key] !== transaction.tuple[key]) ||
      INPUT_KEYS.some((key) => ack[key] !== request[key]) ||
      ack.nativeStage !== 'navigation' ||
      ack.nativePending !== false ||
      ack.nativeSettled !== true ||
      ack.operationCount !== 0 ||
      ack.executing !== false ||
      ack.quarantined !== (request.phase !== 'release')
    ) return false;
    if (transaction.phase === 'prepare') transaction.phase = 'commit';
    else if (transaction.phase === 'commit') transaction.phase = 'release';
    else if (transaction.phase === 'release') {
      const { sessionId, panelId, continuationEpoch } = transaction.tuple;
      // Shared readonly/NAV epoch CAS, BEFORE any exemption; never manufacture a wait proof.
      if (
        !this.#advanceEpoch(
          sessionId,
          panelId,
          transaction.registration,
          continuationEpoch - 1,
          continuationEpoch,
        )
      ) return false;
      this.#exemptions.add(transaction.receipt);
      transaction.registration.seenAt = Date.now();
      transaction.phase = 'done';
      this.#bridge.pollToken(sessionId, true);
      this.#bridge.wake();
    } else return false;
    return true;
  }
  result(transaction) {
    if (
      this.#transactions.get(transaction?.receipt) !== transaction ||
      transaction.phase !== 'done'
    ) return null;
    const {
      sessionId,
      panelId,
      generationId,
      commandId,
      policyVersion,
      origin,
      tabId,
      continuationEpoch,
    } = transaction.tuple;
    return {
      ok: true,
      continued: true,
      sessionId,
      panelId,
      generationId,
      commandId,
      policyVersion,
      origin,
      tabId,
      continuationEpoch,
    };
  }
}
