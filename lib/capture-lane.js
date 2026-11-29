/** Fixed native pixel-read lane. All authority is captured Host object identity, never DTO tags. */
import { randomUUID } from 'node:crypto';

export const CAPTURE_POLICY_VERSION = 'native-capture-lane-v1';
export const CAPTURE_HISTORY_LIMIT = 32;
const KEYS = ['panelId', 'sessionId', 'id', 'generationId', 'policyVersion', 'origin', 'tabId'];
const INSPECT_KEYS = [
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
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const exact = (value, keys) =>
  object(value) &&
  Reflect.ownKeys(value).length === keys.length &&
  keys.every((key) => Object.hasOwn(value, key));
const originOK = (value) => {
  try {
    const u = new URL(value);
    return (
      typeof value === 'string' &&
      value.length <= 2048 &&
      ['http:', 'https:'].includes(u.protocol) &&
      u.origin === value
    );
  } catch {
    return false;
  }
};
const tabOK = (value) => typeof value === 'string' && value.length > 0 && value.length <= 256;
const denied = (code = 'PROOF_UNAVAILABLE') => ({ ok: false, code });

// Deny-only projection of already-received Client literals. A label describes
// an unauthenticated negative claim, never Client readiness or a native fact.
// No prefix/substring matching, error objects, coercion or caller captureCode.
const NEGATIVE_MESSAGES = new Map([
  ['Native capture capability is unavailable', 'CAPABILITY_UNAVAILABLE'],
  ['Native capture accepts only an original-scale viewport', 'PARAMETERS_REJECTED'],
  ['Native capture requires the original Host deadline', 'ORIGINAL_DEADLINE_REQUIRED'],
  ['Invalid browser receipt absolute deadline', 'INVALID_RECEIPT_DEADLINE'],
  ['Invalid browser receipt observation budget', 'INVALID_RECEIPT_BUDGET'],
  ...[
    'Invalid browser receipt identity',
    'Browser receipt is already executing',
    'Browser receipt generation mismatch',
    'Browser receipt generation is no longer active',
    'Command does not match its explicit polled session',
  ].map((message) => [message, 'RECEIPT_MISMATCH']),
  ...[
    'Target session ownership root was replaced',
    'Owned browser session ownership root was replaced',
  ].map((message) => [message, 'ROOT_MISMATCH']),
  [
    'Target session is not uniquely mounted; browser work is waiting without switching the UI',
    'ROOT_UNAVAILABLE',
  ],
  ...[
    'Invalid application-origin policy',
    'Authenticated application-origin policy is unavailable',
  ].map((message) => [message, 'APPLICATION_POLICY']),
  ...[
    'Current browser URL is invalid',
    'Current browser URL is not a credential-free HTTP(S) page',
    'Current browser URL belongs to the DSH application origin',
    'Current browser URL is unavailable',
  ].map((message) => [message, 'PAGE_ADMISSION']),
  ['Authorized browser worker is unavailable', 'WORKER_UNAVAILABLE'],
  ['Browser driver stopped', 'DRIVER_STOPPED'],
  ['Native capture is already pending', 'CAPTURE_SLOT_PENDING'],
  [
    'Native browser observation deadline exceeded; outcome UNKNOWN. Work was not cancelled and must not be replayed',
    'OBSERVATION_DEADLINE',
  ],
  ['Native browser command failed; details redacted', 'RUNTIME_REDACTED'],
  ...[
    'PROOF_UNAVAILABLE',
    'CAPTURE_NOT_VISIBLE',
    'CAPTURE_UNAVAILABLE',
    'NATIVE_UNAVAILABLE',
    'CAPTURE_PENDING',
    'ABORTED',
    'DRIVER_STOPPED',
    'OUTCOME_UNKNOWN',
  ].map((code) => [`Native viewport capture not executed (${code})`, `GUARD_${code}`]),
]);
const negativeProjection = (outcome) => {
  try {
    // Only the exact JSON-shaped two-data-field failure has diagnostic meaning.
    // Extra otherwise-benign DTO fields keep old settlement semantics, but do
    // not gain this diagnostic. Descriptor reads never invoke field getters.
    if (
      !object(outcome) ||
      Object.getPrototypeOf(outcome) !== Object.prototype ||
      !exact(outcome, ['ok', 'error'])
    ) return undefined;
    const ok = Object.getOwnPropertyDescriptor(outcome, 'ok');
    const error = Object.getOwnPropertyDescriptor(outcome, 'error');
    if (
      !ok?.enumerable ||
      !error?.enumerable ||
      !Object.hasOwn(ok, 'value') ||
      !Object.hasOwn(error, 'value') ||
      ok.value !== false ||
      typeof error.value !== 'string' ||
      error.value.length > 256
    ) return undefined;
    return NEGATIVE_MESSAGES.get(error.value);
  } catch {
    return undefined;
  }
};

// Retain a deny-only global reservation through bridge disposal and module re-evaluation.
// Its opaque owner never leaves this module's private records. No public marker grants admission.
const GLOBAL_SLOT = Symbol.for('dsh-live-browser.native-capture-lane-v1.host-slot');
if (!Object.hasOwn(globalThis, GLOBAL_SLOT)) {
  let owner = null;
  Object.defineProperty(globalThis, GLOBAL_SLOT, {
    value: Object.freeze({
      busy: () => owner !== null,
      reserve: (value) => {
        if (owner !== null) return false;
        owner = value;
        return true;
      },
      release: (value) => {
        if (owner !== value) return false;
        owner = null;
        return true;
      },
    }),
  });
}
const slot = globalThis[GLOBAL_SLOT];

export class CaptureLaneHost {
  #bridge;
  #registered;
  #registrations = new WeakMap();
  #preparations = new WeakMap();
  #plans = new WeakMap();
  #negativeDiagnostics = new WeakMap();
  #deliveries = new WeakMap();
  #history = new Map();
  #legacyUnknown = new Set();
  constructor(bridge, registered) {
    this.#bridge = bridge;
    this.#registered = registered;
  }
  register(registration, panelId) {
    if (this.#registered(registration)) {
      this.#registrations.set(
        registration,
        Object.freeze({
          registration,
          panelId,
          sessionId: registration.sessionId,
          generationId: registration.generationId,
        }),
      );
    }
  }
  #current(source) {
    const b = this.#bridge;
    const r = source?.registration;
    return (
      !!source &&
      !b.closed &&
      this.#registrations.get(r)?.sessionId === source.sessionId &&
      this.#registrations.get(r)?.panelId === source.panelId &&
      this.#registered(r) &&
      b.registrations.get(source.panelId) === r &&
      r.sessionId === source.sessionId &&
      r.generationId === source.generationId &&
      [...b.registrations.values()].filter((v) => v.sessionId === source.sessionId).length === 1
    );
  }
  prepare(sessionId, metadata) {
    const b = this.#bridge;
    if (
      !exact(metadata, INSPECT_KEYS) ||
      metadata.ok !== true ||
      metadata.ready !== true ||
      metadata.visible !== true ||
      metadata.sessionId !== sessionId ||
      metadata.readonlyPolicyVersion !== 'readonly-continuation-v1' ||
      metadata.capturePolicyVersion !== CAPTURE_POLICY_VERSION ||
      !originOK(metadata.origin) ||
      !tabOK(metadata.tabId) ||
      this.blocked() ||
      !this.room() ||
      b.busyFor(sessionId)
    ) return null;
    const registration = b.registrations.get(metadata.panelId);
    const source = registration && this.#registrations.get(registration);
    if (
      !this.#current(source) ||
      source.generationId !== metadata.generationId ||
      source.sessionId !== sessionId
    ) return null;
    const preparation = Object.freeze(Object.create(null));
    this.#preparations.set(
      preparation,
      Object.freeze({
        ...source,
        origin: metadata.origin,
        tabId: metadata.tabId,
        continuationEpoch: registration.continuationEpoch,
      }),
    );
    return preparation;
  }
  consume(preparation, method, params, sessionId) {
    const source = object(preparation) && this.#preparations.get(preparation);
    if (source) this.#preparations.delete(preparation);
    if (
      !source ||
      method !== 'capture' ||
      source.sessionId !== sessionId ||
      !exact(params, ['tabId']) ||
      params.tabId !== source.tabId ||
      !this.#current(source) ||
      source.registration.continuationEpoch !== source.continuationEpoch
    ) return null;
    return source;
  }
  // The original Host call, not a mutable receipt method tag, records this deny.
  markLegacyUnknown(id) {
    this.#legacyUnknown.add(id);
  }
  blocked() {
    const b = this.#bridge;
    return (
      this.#legacyUnknown.size > 0 ||
      slot.busy() ||
      [...b.pending, ...b.inflight.values()].some(
        (record) => record.method === 'capture' && !this.#plans.has(record),
      ) ||
      [...b.receipts.values()].some(
        (receipt) =>
          receipt.method === 'capture' &&
          receipt.state === 'result-unknown' &&
          !this.isolated(receipt),
      )
    );
  }
  pending() {
    return slot.busy();
  }
  room() {
    // Accepted history may be reclaimed, never UNKNOWN or an unsettled reservation.
    for (const [id, entry] of this.#history) {
      if (this.#history.size < CAPTURE_HISTORY_LIMIT) break;
      if (entry.nativeSettled && entry.receipt?.state === 'accepted') {
        this.#history.delete(id);
        if (this.#bridge.receipts.get(id) === entry.receipt) this.#bridge.receipts.delete(id);
      }
    }
    return this.#history.size < CAPTURE_HISTORY_LIMIT;
  }
  reserve(record, source) {
    if (
      !this.room() ||
      !this.#current(source) ||
      source.registration.continuationEpoch !== source.continuationEpoch
    ) return false;
    const entry = {
      source,
      record,
      id: record.id,
      deadlineAt: record.deadline,
      receipt: null,
      admission: null,
      nativeSettled: false,
      reservedAt: Date.now(),
    };
    if (!slot.reserve(entry)) return false;
    this.#plans.set(record, entry);
    this.#history.set(record.id, entry);
    return true;
  }
  planned(record) {
    return this.#plans.has(record);
  }
  ownsReceipt(receipt) {
    return this.#deliveries.has(receipt);
  }
  isolated(receipt) {
    const entry = this.#deliveries.get(receipt);
    return (
      !!entry?.admission &&
      entry.receipt === receipt &&
      this.#history.get(entry.id) === entry &&
      receipt.id === entry.admission.id &&
      receipt.panelId === entry.source.panelId &&
      receipt.sessionId === entry.source.sessionId &&
      receipt.method === 'capture' &&
      receipt.generationId === entry.source.generationId &&
      receipt.deadline === entry.admission.deadlineAt &&
      entry.record.id === entry.admission.id &&
      entry.record.method === 'capture' &&
      entry.record.sessionId === entry.source.sessionId &&
      entry.record.panelId === entry.source.panelId &&
      entry.record.deadline === entry.admission.deadlineAt
    );
  }
  #release(entry) {
    entry.nativeSettled = true;
    entry.settledAt ??= Date.now();
    slot.release(entry);
  }
  unadmitted(record, view) {
    const entry = this.#plans.get(record);
    if (view === 'NEGATIVE_DIAGNOSTIC') return entry && !entry.admission ? this.#negativeDiagnostics.get(entry) : undefined;
    return !!entry && !entry.admission;
  }
  finished(record) {
    const entry = this.#plans.get(record);
    if (!entry || entry.admission) return;
    // There has never been Host authorization to invoke native. Do not invent unknown native work.
    this.#release(entry);
    if (!entry.receipt) this.#history.delete(entry.id);
  }
  deliver(record, receipt, registration) {
    const entry = this.#plans.get(record);
    if (!entry) return false;
    const s = entry.source;
    if (
      !this.#current(s) ||
      registration !== s.registration ||
      registration.continuationEpoch !== s.continuationEpoch ||
      record.id !== entry.id ||
      record.deadline !== entry.deadlineAt ||
      record.method !== 'capture' ||
      record.sessionId !== s.sessionId ||
      record.params.tabId !== s.tabId ||
      Date.now() >= entry.deadlineAt
    ) return false;
    entry.receipt = receipt;
    this.#deliveries.set(receipt, entry);
    receipt.capturePolicyVersion = CAPTURE_POLICY_VERSION;
    return true;
  }
  admit(payload) {
    const b = this.#bridge;
    if (!exact(payload, KEYS) || payload.policyVersion !== CAPTURE_POLICY_VERSION) return denied();
    const receipt = b.receipts.get(payload.id);
    const record = b.inflight.get(payload.id);
    const entry = receipt && this.#deliveries.get(receipt);
    if (
      !entry ||
      entry.record !== record ||
      entry.receipt !== receipt ||
      this.#plans.get(record) !== entry ||
      this.#history.get(payload.id) !== entry ||
      !this.#current(entry.source) ||
      record?.method !== 'capture' ||
      receipt.method !== 'capture' ||
      receipt.state !== 'delivered' ||
      entry.nativeSettled ||
      Date.now() >= entry.deadlineAt ||
      record.deadline !== entry.deadlineAt ||
      receipt.deadline !== entry.deadlineAt ||
      receipt.generationId !== entry.source.generationId ||
      record.params.tabId !== entry.source.tabId ||
      entry.source.registration.continuationEpoch !== entry.source.continuationEpoch ||
      payload.id !== entry.id ||
      receipt.id !== payload.id ||
      record.id !== payload.id ||
      record.panelId !== payload.panelId ||
      receipt.panelId !== payload.panelId ||
      record.sessionId !== payload.sessionId ||
      receipt.sessionId !== payload.sessionId ||
      !['panelId', 'sessionId', 'generationId', 'origin', 'tabId'].every(
        (key) => entry.source[key] === payload[key],
      )
    ) return denied();
    if (entry.admission && KEYS.some((key) => entry.admission[key] !== payload[key])) return denied();
    if (!entry.admission) {
      entry.admission = Object.freeze({
        ...Object.fromEntries(KEYS.map((key) => [key, payload[key]])),
        token: randomUUID(),
        deadlineAt: entry.deadlineAt,
      });
    }
    return { ok: true, ...entry.admission };
  }
  settle(payload) {
    if (!exact(payload, [...KEYS, 'token'])) return denied();
    const entry = this.#history.get(payload.id);
    const proof = entry?.admission;
    if (!proof || [...KEYS, 'token'].some((key) => proof[key] !== payload[key])) return denied();
    // Intentionally no lookup of current registration, receipt map or worker; only the original capsule.
    this.#release(entry);
    return { ok: true, recorded: true };
  }
  knownSettlement(receipt, outcome) {
    const entry = this.#deliveries.get(receipt);
    const b = this.#bridge;
    const record = entry?.record;
    // Project only before release, on this exact privately planned delivery and
    // current in-flight record. The projection has no admission/cleanup branch.
    if (
      entry &&
      !entry.admission &&
      !entry.nativeSettled &&
      entry.receipt === receipt &&
      this.#plans.get(record) === entry &&
      this.#history.get(entry.id) === entry &&
      b.inflight.get(entry.id) === record &&
      b.receipts.get(entry.id) === receipt &&
      this.#current(entry.source) &&
      record.method === 'capture' &&
      receipt.method === 'capture' &&
      receipt.state === 'accepted' &&
      record.id === entry.id &&
      receipt.id === entry.id &&
      record.panelId === entry.source.panelId &&
      receipt.panelId === entry.source.panelId &&
      record.sessionId === entry.source.sessionId &&
      receipt.sessionId === entry.source.sessionId &&
      receipt.generationId === entry.source.generationId &&
      record.deadline === entry.deadlineAt &&
      receipt.deadline === entry.deadlineAt &&
      Date.now() < entry.deadlineAt &&
      record.params.tabId === entry.source.tabId &&
      entry.source.registration.continuationEpoch === entry.source.continuationEpoch
    ) {
      const reason = negativeProjection(outcome);
      if (reason !== undefined) this.#negativeDiagnostics.set(entry, reason);
    }
    // Ordinary business settlement (even ok:true/null) is not the private native
    // terminal proof. Admitted captures release only through their exact token
    // metadata; unadmitted plans are independently known never authorized.
    if (entry && (!entry.admission || entry.nativeSettled)) this.#release(entry);
  }
  status(sessionId) {
    const entries = [...this.#history.values()].filter(
      (entry) => entry.source.sessionId === sessionId,
    );
    return {
      policyVersion: CAPTURE_POLICY_VERSION,
      historyLimit: CAPTURE_HISTORY_LIMIT,
      historyCount: this.#history.size,
      pending: slot.busy(),
      receipts: entries.map((entry) => ({
        id: entry.id,
        panelId: entry.source.panelId,
        sessionId: entry.source.sessionId,
        generationId: entry.source.generationId,
        policyVersion: CAPTURE_POLICY_VERSION,
        origin: entry.source.origin,
        tabId: entry.source.tabId,
        deadlineAt: entry.deadlineAt,
        admitted: entry.admission !== null,
        nativePending: entry.admission !== null && !entry.nativeSettled,
        nativeSettled: entry.nativeSettled,
        state: entry.receipt?.state ?? 'pending',
        ...(entry.settledAt === undefined ? {} : { settledAt: entry.settledAt }),
      })),
    };
  }
}
