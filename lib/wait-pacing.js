/** Metadata-only pacing for an already delivered, admitted fixed-probe wait.
 * This neither claims a panel nor renews a lease, command budget or receipt.
 */
const POLICY = 'host-paced-fixed-probe-v1';
const CONTINUATION = 'readonly-continuation-v1';
const requests = new WeakMap();
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const valid = (value, pattern) => typeof value === 'string' && pattern.test(value);
const refuse = () => new Error('Original admitted wait pacing is unavailable');
export function validPacePayload(payload) {
  return (
    object(payload) &&
    Object.keys(payload).length === 6 &&
    Object.keys(payload).every((key) =>
      ['panelId', 'sessionId', 'id', 'generationId', 'seq', 'delayMs'].includes(key)) &&
    valid(payload.panelId, /^[A-Za-z0-9_-]{8,100}$/) &&
    valid(payload.sessionId, /^session-[A-Za-z0-9-]{8,100}$/) &&
    valid(payload.id, /^[A-Za-z0-9_-]{1,100}$/) &&
    valid(payload.generationId, /^generation-[A-Za-z0-9-]{8,100}$/) &&
    Number.isSafeInteger(payload.seq) &&
    payload.seq > 0 &&
    Number.isSafeInteger(payload.delayMs) &&
    payload.delayMs >= 1 &&
    payload.delayMs <= 100
  );
}

export async function paceOriginalWait(bridge, payload, signal) {
  if (!validPacePayload(payload) || signal?.aborted) throw refuse();
  const { panelId, sessionId, id, generationId, seq, delayMs } = payload;
  const record = bridge.inflight?.get(id);
  const receipt = bridge.receipts?.get(id);
  const registration = bridge.registrations?.get(panelId);
  const deadlineAt = record?.deadline;
  const stillOriginal = () =>
    !bridge.closed &&
    !signal?.aborted &&
    record &&
    receipt &&
    registration &&
    bridge.inflight?.get(id) === record &&
    bridge.receipts?.get(id) === receipt &&
    bridge.registrations?.get(panelId) === registration &&
    record.id === id &&
    record.panelId === panelId &&
    record.sessionId === sessionId &&
    record.method === 'wait' &&
    receipt.id === id &&
    receipt.panelId === panelId &&
    receipt.sessionId === sessionId &&
    receipt.method === 'wait' &&
    receipt.state === 'delivered' &&
    receipt.generationId === generationId &&
    receipt.readPolicy === POLICY &&
    typeof receipt.tabId === 'string' &&
    receipt.tabId.length > 0 &&
    typeof receipt.origin === 'string' &&
    /^https?:\/\//.test(receipt.origin) &&
    registration.sessionId === sessionId &&
    registration.generationId === generationId &&
    registration.readonlyPolicyVersion === CONTINUATION &&
    Number.isSafeInteger(deadlineAt) &&
    record.deadline === deadlineAt &&
    receipt.deadline === deadlineAt &&
    Date.now() < deadlineAt;
  if (!stillOriginal()) throw refuse();
  let state = requests.get(record);
  if (!state) {
    state = { seq: 0, pending: false, deadlineAt };
    requests.set(record, state);
  }
  if (state.deadlineAt !== deadlineAt || state.pending || seq !== state.seq + 1) throw refuse();
  state.seq = seq;
  state.pending = true;
  try {
    await new Promise((resolve, reject) => {
      let timer;
      const done = (error) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', aborted);
        error ? reject(error) : resolve();
      };
      const aborted = () => done(refuse());
      signal?.addEventListener('abort', aborted, { once: true });
      timer = setTimeout(() => done(), Math.min(delayMs, deadlineAt - Date.now()));
      if (signal?.aborted) aborted();
    });
    if (!stillOriginal()) throw refuse();
    return { panelId, sessionId, id, generationId, seq, deadlineAt, now: Date.now() };
  } finally {
    state.pending = false;
  }
}
