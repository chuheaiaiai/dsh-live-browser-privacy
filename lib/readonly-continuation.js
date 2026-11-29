/** Host-only receipt capabilities. Never infer read safety from page params or diagnosis. */
import { randomUUID } from 'node:crypto';

export const READONLY_POLICY_VERSION = 'readonly-continuation-v1';
export const READONLY_PROBE_POLICY = 'host-paced-fixed-probe-v1';
const ID = /^[A-Za-z0-9_-]{8,100}$/;
const TAB = /^[A-Za-z0-9_-]{1,100}$/;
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
const ACK_KEYS = [
  'ok',
  'hostInstanceId',
  'sessionId',
  'panelId',
  'generationId',
  'commandId',
  'policyVersion',
  'origin',
  'tabId',
  'recoveryId',
  'continuationEpoch',
  'phase',
  'nativeStage',
  'nativePending',
  'nativeSettled',
  'operationCount',
  'executing',
  'quarantined',
];
const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const exact = (value, keys) =>
  record(value) &&
  Object.keys(value).length === keys.length &&
  keys.every((key) => Object.hasOwn(value, key));
const denied = () => ({ ok: false, code: 'PROOF_UNAVAILABLE' });
const canonicalOrigin = (value) => {
  try {
    const url = new URL(value);
    return (
      typeof value === 'string' &&
      value.length <= 2048 &&
      ['http:', 'https:'].includes(url.protocol) &&
      url.origin === value
    );
  } catch {
    return false;
  }
};
export const validReadonlyRegistration = (value) =>
  exact(value, ['generationId', 'readonlyPolicyVersion']) &&
  typeof value.generationId === 'string' &&
  ID.test(value.generationId) &&
  value.readonlyPolicyVersion === READONLY_POLICY_VERSION;

/** Nonces, captured object identities and exemptions live here, not in diagnostic receipt spreads. */
export class ReadonlyContinuationHost {
  #bridge;
  #hostInstanceId = randomUUID();
  #registrations = new WeakMap();
  #deliveries = new WeakMap();
  #proofs = new WeakMap();
  #exemptions = new WeakSet();
  #transactions = new Map();
  // At most one per successfully continued unknown receipt (receipt cap 128).
  // Reclaiming the SAME real generation after idle TTL must not reset its epoch.
  #continuedEpochs = new Map();
  // Sticky for this Host lifetime: idle lease expiry is not permission to
  // downgrade a previously controlled SID into an unverified legacy consumer.
  #controlledSessions = new Set();
  #captureIsolated;
  // Host supplies only its private native-capture classifier, never diagnostic tags.
  constructor(bridge, captureIsolated = () => false) {
    this.#bridge = bridge;
    this.#captureIsolated = captureIsolated;
  }
  wasControlled(sessionId) {
    return this.#controlledSessions.has(sessionId);
  }
  canRegister(sessionId) {
    return this.wasControlled(sessionId) || this.#controlledSessions.size < 512;
  }
  epochFor(sessionId, panelId, generationId) {
    return this.#continuedEpochs.get(JSON.stringify([sessionId, panelId, generationId])) ?? 0;
  }
  /** Shared continuation epoch CAS. Only exact privately registered objects may advance. */
  advanceEpoch(sessionId, panelId, registration, expected, next) {
    if (!registration || typeof registration !== 'object') return false;
    const fields = ['sessionId', 'generationId', 'readonlyPolicyVersion', 'continuationEpoch'].map(
      (key) => Object.getOwnPropertyDescriptor(registration, key),
    );
    if (
      fields.some((field) => !field || !Object.hasOwn(field, 'value')) ||
      fields[3].writable !== true
    ) return false;
    if (
      !this.registered(registration) ||
      this.#bridge.registrations.get(panelId) !== registration ||
      registration.sessionId !== sessionId ||
      !Number.isSafeInteger(expected) ||
      expected < 0 ||
      !Number.isSafeInteger(next) ||
      next !== expected + 1 ||
      registration.continuationEpoch !== expected ||
      this.epochFor(sessionId, panelId, registration.generationId) > expected
    ) return false;
    registration.continuationEpoch = next;
    this.#continuedEpochs.set(
      JSON.stringify([sessionId, panelId, registration.generationId]),
      next,
    );
    return true;
  }
  register(registration) {
    this.#controlledSessions.add(registration.sessionId);
    this.#registrations.set(
      registration,
      Object.freeze({
        generationId: registration.generationId,
        readonlyPolicyVersion: registration.readonlyPolicyVersion,
      }),
    );
  }
  registered(registration) {
    const source = registration && this.#registrations.get(registration);
    return (
      source &&
      registration.generationId === source.generationId &&
      registration.readonlyPolicyVersion === source.readonlyPolicyVersion &&
      source.readonlyPolicyVersion === READONLY_POLICY_VERSION &&
      Number.isSafeInteger(registration.continuationEpoch) &&
      registration.continuationEpoch >= 0
    );
  }
  delivered(receipt, registration, method) {
    if (!this.registered(registration)) return;
    receipt.generationId = registration.generationId;
    if (method !== 'wait') return;
    receipt.readPolicy = READONLY_PROBE_POLICY;
    this.#deliveries.set(
      receipt,
      Object.freeze({
        registration,
        generationId: registration.generationId,
        continuationEpoch: registration.continuationEpoch,
      }),
    );
  }
  blocking(receipt) {
    return (
      receipt.state === 'result-unknown' &&
      !this.#exemptions.has(receipt) &&
      !this.#captureIsolated(receipt)
    );
  }
  admit(payload) {
    const b = this.#bridge;
    if (
      b.closed ||
      !exact(payload, ADMISSION_KEYS) ||
      payload.policyVersion !== READONLY_PROBE_POLICY ||
      !canonicalOrigin(payload.origin) ||
      typeof payload.tabId !== 'string' ||
      !TAB.test(payload.tabId)
    ) return denied();
    const receipt = b.receipts.get(payload.id);
    const command = b.inflight.get(payload.id);
    const registration = b.registrations.get(payload.panelId);
    const delivered = receipt && this.#deliveries.get(receipt);
    if (
      !receipt ||
      !command ||
      !delivered ||
      receipt.state !== 'delivered' ||
      receipt.method !== 'wait' ||
      command.method !== 'wait' ||
      receipt.sessionId !== payload.sessionId ||
      command.sessionId !== payload.sessionId ||
      registration?.sessionId !== payload.sessionId ||
      receipt.panelId !== payload.panelId ||
      command.panelId !== payload.panelId ||
      receipt.generationId !== payload.generationId ||
      receipt.readPolicy !== READONLY_PROBE_POLICY ||
      registration !== delivered.registration ||
      !this.registered(registration) ||
      registration.generationId !== payload.generationId ||
      registration.continuationEpoch !== delivered.continuationEpoch ||
      receipt.deadline !== command.deadline ||
      Date.now() >= command.deadline ||
      [...b.registrations].filter(([, v]) => v.sessionId === payload.sessionId).length !== 1
    ) return denied();
    const previous = this.#proofs.get(receipt);
    if (previous && ADMISSION_KEYS.some((key) => previous[key] !== payload[key])) return denied();
    if (!previous) {
      this.#proofs.set(
        receipt,
        Object.freeze({ ...payload, registration, deadlineAt: receipt.deadline }),
      );
      // Public fixed metadata only. A tag alone never grants the private capability.
      receipt.origin = payload.origin;
      receipt.tabId = payload.tabId;
    }
    return {
      ok: true,
      ...Object.fromEntries(ADMISSION_KEYS.map((key) => [key, payload[key]])),
      deadlineAt: receipt.deadline,
    };
  }
  #candidate(sessionId) {
    const b = this.#bridge;
    if (
      b.closed ||
      b.pending.some((v) => v.sessionId === sessionId) ||
      [...b.inflight.values()].some((v) => v.sessionId === sessionId)
    ) return null;
    const blocking = [...b.receipts.values()].filter(
      (v) => v.sessionId === sessionId && this.blocking(v),
    );
    if (blocking.length !== 1) return null;
    const receipt = blocking[0];
    const proof = this.#proofs.get(receipt);
    const delivery = this.#deliveries.get(receipt);
    if (
      !proof ||
      !delivery ||
      receipt.method !== 'wait' ||
      receipt.readPolicy !== READONLY_PROBE_POLICY ||
      receipt.generationId !== proof.generationId ||
      receipt.origin !== proof.origin ||
      receipt.tabId !== proof.tabId ||
      receipt.id !== proof.id ||
      receipt.panelId !== proof.panelId ||
      receipt.sessionId !== proof.sessionId ||
      receipt.deadline !== proof.deadlineAt
    ) return null;
    const owners = [...b.registrations].filter(([, v]) => v.sessionId === sessionId);
    if (
      owners.length !== 1 ||
      owners[0][0] !== receipt.panelId ||
      owners[0][1] !== proof.registration ||
      delivery.registration !== proof.registration ||
      !this.registered(proof.registration) ||
      proof.registration.generationId !== proof.generationId ||
      proof.registration.continuationEpoch !== delivery.continuationEpoch ||
      proof.registration.continuationEpoch >= Number.MAX_SAFE_INTEGER
    ) return null;
    return { receipt, proof, registration: proof.registration };
  }
  #info(candidate) {
    const { receipt, proof, registration } = candidate;
    return {
      ok: true,
      eligible: true,
      hostInstanceId: this.#hostInstanceId,
      sessionId: receipt.sessionId,
      panelId: receipt.panelId,
      generationId: proof.generationId,
      commandId: receipt.id,
      policyVersion: READONLY_PROBE_POLICY,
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
  #matches(expected, actual) {
    return exact(expected, INFO_KEYS) && INFO_KEYS.every((key) => expected[key] === actual[key]);
  }
  begin(sessionId, expected) {
    const candidate = this.#candidate(sessionId);
    if (!candidate || !this.#matches(expected, this.#info(candidate))) return null;
    let transaction = this.#transactions.get(candidate.receipt);
    if (transaction) return this.current(transaction) ? transaction : null;
    // Unacknowledged intents cannot be TTL-evicted; at capacity refuse new intents.
    if (
      [...this.#transactions.values()].filter((v) => v.phase !== 'done').length >= 16 ||
      this.#transactions.size >= 128
    ) return null;
    const info = this.#info(candidate);
    const tuple = Object.freeze(
      Object.fromEntries(
        [
          'hostInstanceId',
          'sessionId',
          'panelId',
          'generationId',
          'commandId',
          'policyVersion',
          'origin',
          'tabId',
          'continuationEpoch',
        ].map((key) => [key, info[key]]),
      ),
    );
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
      candidate?.registration === transaction.registration &&
      candidate?.proof === transaction.proof &&
      Object.entries(transaction.tuple).every(
        ([key, value]) => this.#info(candidate)[key] === value,
      )
    );
  }
  input(transaction) {
    if (!this.current(transaction)) return null;
    return Object.freeze({
      ...transaction.tuple,
      recoveryId: transaction.recoveryId,
      phase: transaction.phase,
    });
  }
  acknowledge(transaction, input, answer) {
    if (
      !this.current(transaction) ||
      !exact(answer, ACK_KEYS) ||
      answer.ok !== true ||
      !exact(input, [...Object.keys(transaction.tuple), 'recoveryId', 'phase']) ||
      input.phase !== transaction.phase ||
      input.recoveryId !== transaction.recoveryId ||
      !Object.entries(transaction.tuple).every(([key, value]) => input[key] === value) ||
      !Object.entries(input).every(([key, value]) => answer[key] === value) ||
      answer.nativeStage !== 'execution' ||
      answer.nativePending !== false ||
      answer.nativeSettled !== true ||
      answer.operationCount !== 0 ||
      answer.executing !== false ||
      answer.quarantined !== (input.phase !== 'release')
    ) return false;
    if (transaction.phase === 'prepare') transaction.phase = 'commit';
    else if (transaction.phase === 'commit') {
      // Durable in this Host lifetime BEFORE sending release; lost ACK retries this same intent.
      transaction.phase = 'release';
    } else if (transaction.phase === 'release') {
      // One synchronous compare-and-swap. Original state/tool result never changes.
      if (
        !this.advanceEpoch(
          transaction.tuple.sessionId,
          transaction.tuple.panelId,
          transaction.registration,
          transaction.tuple.continuationEpoch - 1,
          transaction.tuple.continuationEpoch,
        )
      ) return false;
      this.#exemptions.add(transaction.receipt);
      transaction.registration.seenAt = Date.now();
      transaction.phase = 'done';
      this.#bridge.pollToken(transaction.tuple.sessionId, true);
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
