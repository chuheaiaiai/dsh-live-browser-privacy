/** Hardened upstream RPC envelope on DSH's existing authenticated HTTP listener. */
import { AGENT_SOURCE, WAIT_PROBE_SOURCE } from './agent-script.js';
import { paceOriginalWait } from './wait-pacing.js';
import { CAPTURE_POLICY_VERSION } from './capture-lane.js';
import { navigationAdmissionData } from './navigation-continuation.js';

export const CHANNEL = '/dsh-live-browser-privacy';
const MAX_BODY = 8 * 1024 * 1024;
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const validPanel = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{8,100}$/.test(value);
const validSession = (value) =>
  typeof value === 'string' && /^session-[A-Za-z0-9-]{8,100}$/.test(value);
const validGeneration = (value) =>
  typeof value === 'string' && /^generation-[A-Za-z0-9-]{8,100}$/.test(value);
const exactKeys = (value, required, optional = []) =>
  required.every((key) => Object.hasOwn(value, key)) &&
  Object.keys(value).every((key) => required.includes(key) || optional.includes(key));
const validReadonly = (payload) =>
  exactKeys(payload, [
    'panelId',
    'sessionId',
    'id',
    'generationId',
    'policyVersion',
    'origin',
    'tabId',
  ]) &&
  validPanel(payload.panelId) &&
  validSession(payload.sessionId) &&
  validGeneration(payload.generationId) &&
  typeof payload.id === 'string' &&
  /^[A-Za-z0-9_-]{1,100}$/.test(payload.id) &&
  payload.policyVersion === 'host-paced-fixed-probe-v1' &&
  typeof payload.tabId === 'string' &&
  payload.tabId.length > 0 &&
  payload.tabId.length <= 256 &&
  typeof payload.origin === 'string' &&
  (() => {
    try {
      const url = new URL(payload.origin);
      return (
        ['http:', 'https:'].includes(url.protocol) &&
        url.origin === payload.origin &&
        !url.username &&
        !url.password
      );
    } catch {
      return false;
    }
  })();
const captureMetadata = (payload, settled = false) => {
  const { token, ...metadata } = payload;
  return (
    payload.policyVersion === CAPTURE_POLICY_VERSION &&
    exactKeys(payload, [
      'panelId',
      'sessionId',
      'id',
      'generationId',
      'policyVersion',
      'origin',
      'tabId',
      ...(settled ? ['token'] : []),
    ]) &&
    validReadonly({ ...metadata, policyVersion: 'host-paced-fixed-probe-v1' }) &&
    (!settled || (typeof token === 'string' && /^[a-f0-9-]{36}$/.test(token)))
  );
};
const ok = (value) => ({ ok: true, value });
const fail = (message) => ({ ok: false, error: { message: String(message) } });

/** Fail closed; spoofable browser headers are never an authentication credential. */
export function authorizeRequest(req, connection) {
  if (!connection || typeof connection.admit !== 'function') return 503;
  try {
    const admitted = connection.admit(req);
    if (admitted?.rejection !== undefined) return admitted.rejection === 401 ? 401 : 403;
    return admitted?.peer?.principal?.kind === 'owner' ? undefined : 403;
  } catch {
    return 403;
  }
}

/** These capabilities were arbitrary user-file reads in upstream; not exposed locally. */
export async function readUploadFile() {
  throw new Error('本地安全版不提供任意本机文件上传；不会读取所给路径');
}
export function listDownloads() {
  throw new Error('本地安全版不列出个人下载目录');
}

/** Compatibility import only; the RPC write endpoint remains closed. */
export { saveScreenshot as saveImage } from './screenshot-storage.js';

export async function handleEndpoint(bridge, endpoint, payload = {}, services = {}) {
  // The new fixed NAV admission is descriptor-only even when invoked directly
  // by a fixture. Do not run the generic recursive JSON validator on getters.
  if (endpoint === 'beginNavigation') {
    const data = navigationAdmissionData(payload);
    if (!data || typeof bridge.admitNavigation !== 'function' || services.signal?.aborted) return fail('无效导航准入证明');
    try {
      return ok(bridge.admitNavigation(data));
    } catch {
      return fail('导航准入证明不可用');
    }
  }
  if (!object(payload) || !safeKeys(payload)) return fail('payload 必须是安全对象');
  try {
    switch (endpoint) {
      case 'status':
        return ok({ attached: bridge.attached, panels: bridge.panels().length });
      case 'source':
        if (!exactKeys(payload, [])) return fail('无效 source 元数据');
        return ok({
          source: AGENT_SOURCE,
          bytes: Buffer.byteLength(AGENT_SOURCE),
          waitProbeSource: WAIT_PROBE_SOURCE,
        });
      case 'beginReadonly':
        if (
          !validReadonly(payload) ||
          typeof bridge.admitReadonly !== 'function' ||
          services.signal?.aborted
        ) return fail('无效只读准入证明');
        return ok(await bridge.admitReadonly(payload));
      case 'beginCapture':
        if (
          !captureMetadata(payload) ||
          typeof bridge.admitCapture !== 'function' ||
          services.signal?.aborted
        ) return fail('无效截图准入证明');
        return ok(bridge.admitCapture(payload));
      case 'captureSettled':
        if (!captureMetadata(payload, true) || typeof bridge.settleCapture !== 'function') return fail('无效截图结束证明');
        return ok(bridge.settleCapture(payload));
      case 'pace':
        return ok(await paceOriginalWait(bridge, payload, services.signal));
      case 'poll': {
        if (
          !exactKeys(
            payload,
            ['panelId', 'sessionId'],
            ['waitMs', 'generationId', 'continuationEpoch'],
          ) ||
          !validPanel(payload.panelId) ||
          !validSession(payload.sessionId) ||
          (payload.generationId !== undefined && !validGeneration(payload.generationId)) ||
          (payload.continuationEpoch !== undefined &&
            (!validGeneration(payload.generationId) ||
              !Number.isSafeInteger(payload.continuationEpoch) ||
              payload.continuationEpoch < 0))
        ) return fail('面板必须提供明确的真实会话和客户端标识');
        const wait = Number.isFinite(Number(payload.waitMs))
          ? Math.max(0, Math.min(29000, Number(payload.waitMs)))
          : 25000;
        const identity =
          payload.generationId === undefined
            ? undefined
            : {
              generationId: payload.generationId,
              continuationEpoch: payload.continuationEpoch ?? 0,
            };
        return ok(
          await bridge.pollWait(
            payload.panelId,
            payload.sessionId,
            wait,
            services.signal,
            identity,
          ),
        );
      }
      case 'settle':
        if (
          !validPanel(payload.panelId) ||
          typeof payload.id !== 'string' ||
          !object(payload.outcome) ||
          typeof payload.outcome.ok !== 'boolean'
        ) return fail('无效的面板响应');
        return ok(bridge.settle(payload.panelId, payload.id, payload.outcome));
      case 'page':
      case 'readUpload':
      case 'tabCommand':
      case 'downloads':
      case 'saveImage':
        return fail('该直接接口在本地安全版中关闭；请使用经会话隔离的浏览器工具');
      default:
        return fail('未知面板端点');
    }
  } catch {
    return fail('面板操作失败');
  }
}

export function registerRpc(ctx, bridge) {
  const server = ctx.get('webServer');
  const connection = ctx.get('connection');
  if (!server || typeof server.register !== 'function' || !connection) throw new Error('侧栏自动化需要 DSH webServer 和真实 Connection 认证');
  ctx.effect(
    () =>
      server.register({
        kind: 'prefix',
        path: CHANNEL,
        handler: (req, res) => serve(bridge, req, res, { connection }),
      }),
    'dsh-live-browser-privacy: authenticated panel endpoint',
  );
}

function safeKeys(value) {
  if (value === null || typeof value !== 'object') return true;
  return Object.keys(value).every(
    (key) => !['__proto__', 'prototype', 'constructor'].includes(key) && safeKeys(value[key]),
  );
}
async function readBody(req, limit) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    const buffer = Buffer.from(chunk);
    bytes += buffer.length;
    if (bytes > limit) throw Object.assign(new Error('请求体超过限制'), { status: 413 });
    chunks.push(buffer);
  }
  let value;
  try {
    value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new Error('无效 JSON');
  }
  if (!object(value) || !safeKeys(value)) throw new Error('无效请求对象');
  return value;
}

export async function serve(bridge, req, res, services = {}) {
  const send = (status, value) => {
    if (res.destroyed || res.writableEnded) return;
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });
    res.end(JSON.stringify(value));
  };
  const denied = authorizeRequest(req, services.connection);
  if (denied !== undefined) {
    send(denied, fail('需要 DSH 已认证的拥有者会话'));
    return;
  }
  if (req.method !== 'POST') {
    send(405, fail('只接受 POST'));
    return;
  }
  if (
    String(req.headers['content-type'] ?? '')
      .split(';')[0]
      .trim()
      .toLowerCase() !== 'application/json'
  ) {
    send(415, fail('需要 application/json'));
    return;
  }
  const path = String(req.url ?? '').split('?')[0];
  if (!path.startsWith(`${CHANNEL}/`)) {
    send(404, fail('未知路径'));
    return;
  }
  const endpoint = path.slice(CHANNEL.length + 1);
  let envelope;
  try {
    envelope = await readBody(req, endpoint === 'settle' ? MAX_BODY : 8192);
  } catch (error) {
    const status = error.status ?? 400;
    send(status, fail(status === 413 ? '请求体超过限制' : '无效请求体'));
    return;
  }
  if (
    !exactKeys(envelope, ['type', 'rpcId', 'method', 'payload']) ||
    envelope.type !== 'client-request' ||
    typeof envelope.rpcId !== 'string' ||
    envelope.rpcId.length > 100 ||
    envelope.method !== endpoint ||
    !object(envelope.payload)
  ) {
    send(400, fail('无效 RPC envelope'));
    return;
  }
  const lifetime = new AbortController();
  const aborted = () => lifetime.abort();
  res.once?.('close', aborted);
  req.once?.('aborted', aborted);
  try {
    const result = await handleEndpoint(bridge, endpoint, envelope.payload, {
      ...services,
      signal: lifetime.signal,
    });
    send(200, { type: 'server-response', rpcId: envelope.rpcId, result });
  } finally {
    res.off?.('close', aborted);
    req.off?.('aborted', aborted);
  }
}
