/** dsh-live-browser-privacy client: existing tool protocol, strictly session-owned native sidebar guests. */
(function () {
  'use strict';
  const GUEST_SELECTOR = 'webview[data-sidebar-browser-frame="webview"]';
  const POLL_WAIT_MS = 25000;
  const POLL_RETRY_MS = 250;
  const NAVIGATION_WAKE_EVENTS = ['dom-ready', 'did-navigate', 'did-navigate-in-page', 'did-finish-load', 'did-stop-loading', 'did-fail-load'];
  const CHANNEL = '/dsh-live-browser-privacy';
  const GUEST_METHODS = Object.freeze({ back: 'goBack', forward: 'goForward', reload: 'reload' });

  const isString = (value) => typeof value === 'string';
  const isBoolean = (value) => typeof value === 'boolean';
  const finite = Number.isFinite;
  const TARGET = { ref: isString, selector: isString };
  const POINT = { x: finite, y: finite };
  // Only page arguments go into guest source. Ownership/origin, pacing and
  // control fields are for client admission or authenticated RPC, not the DOM.
  const PAGE_PARAMS = {
    state: {},
    snapshot: { maxNodes: finite },
    readText: { selector: isString, maxChars: finite },
    scroll: { ...TARGET, dx: finite, dy: finite },
    click: { ...TARGET, ...POINT },
    type: { ...TARGET, text: isString, clear: isBoolean },
    hover: { ...TARGET, ...POINT },
    press: { ...TARGET, ...POINT, key: isString },
    select: { ...TARGET, value: isString, label: isString },
    wait: {
      selector: isString,
      text: isString,
      state: (value) => value === 'visible' || value === 'attached',
    },
  };
  const READONLY_INPUT_KEYS = [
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
  ];
  const READONLY_PHASES = ['prepare', 'commit', 'release'];
  const STATUS_INPUT_KEYS = ['sessionId', 'panelId', 'generationId', 'commandId', 'continuationEpoch', 'requestId', 'tabId'];
  const STATUS_PHASES = ['loading', 'ready', 'blank', 'failed', 'unavailable'];
  const statusTab = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,200}$/u.test(value);
  const statusId = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{8,100}$/u.test(value);
  function statusInput(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Reflect.ownKeys(raw).length !== STATUS_INPUT_KEYS.length) return;
    const copy = {};
    for (const key of STATUS_INPUT_KEYS) {
      const field = Object.getOwnPropertyDescriptor(raw, key);
      if (field?.enumerable !== true || !Object.hasOwn(field, 'value')) return;
      copy[key] = field.value;
    }
    if (!validSession(copy.sessionId) || !['panelId', 'generationId', 'requestId'].every((key) => statusId(copy[key])) ||
        !statusId(copy.commandId) || !Number.isSafeInteger(copy.continuationEpoch) || copy.continuationEpoch < 0 ||
        (copy.tabId !== null && !statusTab(copy.tabId))) return;
    return Object.freeze(copy);
  }
  const NAVIGATION_POLICY = 'native-navigation-origin-v1';
  const STATUS_CONTINUATION_POLICY = 'exact-status-v1';
  const COLD_NAVIGATION_PENDING = 'NAVIGATION_PENDING';
  const CAPTURE_POLICY = 'native-capture-lane-v1';
  const CAPTURE_VISIBILITY_PREFIX = 'CAPTURE_NOT_VISIBLE_V18_';
  const CAPTURE_VISIBILITY_GATES = Object.freeze([
    'SID_NOT_MOUNTED',
    'TAB_NOT_ACTIVE',
    'SIDEBAR_COLLAPSED',
    'GLOBAL_PANEL_OPEN',
    'SID_NOT_CURRENT',
    'DOCUMENT_HIDDEN',
    'INVALID_VIEWPORT',
    'ANCESTOR_DETACHED',
    'ANCESTOR_HIDDEN',
    'ANCESTOR_ARIA_HIDDEN',
    'ANCESTOR_DISPLAY_NONE',
    'ANCESTOR_VISIBILITY_HIDDEN',
    'ROOT_BOX',
    'BODY_BOX',
    'NATIVE_BOX',
  ]);
  const CAPTURE_KEYS = [
    'panelId',
    'sessionId',
    'id',
    'generationId',
    'policyVersion',
    'origin',
    'tabId',
  ];
  // A renderer-wide refusal marker survives driver disposal and bundle HMR. It
  // is never an admission capability: only a private, exact Host ACK is one.
  const CAPTURE_SLOT = Symbol.for('dsh-live-browser.native-capture-lane-v1.pending');
  if (!Object.hasOwn(globalThis, CAPTURE_SLOT)) Object.defineProperty(globalThis, CAPTURE_SLOT, { value: { pending: null } });
  const captureRoot = Object.getOwnPropertyDescriptor(globalThis, CAPTURE_SLOT);
  const captureSlot =
    captureRoot &&
    Object.hasOwn(captureRoot, 'value') &&
    captureRoot.writable === false &&
    captureRoot.configurable === false &&
    captureRoot.enumerable === false
      ? captureRoot.value
      : undefined;
  const INVALID_CAPTURE_MARKER = Object.freeze({});
  const markerPending = () => {
    try {
      if (
        !captureSlot ||
        typeof captureSlot !== 'object' ||
        Reflect.ownKeys(captureSlot).length !== 1
      ) return INVALID_CAPTURE_MARKER;
      const entry = Object.getOwnPropertyDescriptor(captureSlot, 'pending');
      if (
        !entry ||
        !Object.hasOwn(entry, 'value') ||
        entry.writable !== true ||
        entry.enumerable !== true ||
        entry.configurable !== true
      ) return INVALID_CAPTURE_MARKER;
      return entry.value;
    } catch {
      return INVALID_CAPTURE_MARKER;
    }
  };
  const captureOccupied = () => markerPending() !== null;
  const reserveCaptureMarker = (marker) => {
    if (captureOccupied()) return false;
    Object.defineProperty(captureSlot, 'pending', { value: marker });
    return true;
  };
  const releaseCaptureMarker = (marker) => {
    if (markerPending() === marker) Object.defineProperty(captureSlot, 'pending', { value: null });
  };
  const pureCaptureCommand = (command) =>
    command?.method === 'capture' && command.capturePolicyVersion === CAPTURE_POLICY;
  function captureAck(value, payload, deadlineAt) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return;
    const keys = [...CAPTURE_KEYS, 'ok', 'token', 'deadlineAt'];
    const own = Reflect.ownKeys(value);
    if (own.length !== keys.length || own.some((key) => !keys.includes(key))) return;
    const copy = {};
    for (const key of keys) {
      const property = Object.getOwnPropertyDescriptor(value, key);
      if (!property || !Object.hasOwn(property, 'value') || !property.enumerable) return;
      copy[key] = property.value;
    }
    if (
      copy.ok !== true ||
      CAPTURE_KEYS.some((key) => copy[key] !== payload[key]) ||
      typeof copy.token !== 'string' ||
      !/^[A-Za-z0-9_-]{8,200}$/.test(copy.token) ||
      !Number.isSafeInteger(copy.deadlineAt) ||
      copy.deadlineAt !== deadlineAt
    ) return;
    return Object.freeze(copy);
  }
  // A local data-only copy prevents getters or later caller mutation from choosing
  // a different tuple halfway through a synchronous compare-and-swap.
  function readonlyInput(value, policyVersion = 'host-paced-fixed-probe-v1') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return;
    const keys = Reflect.ownKeys(value);
    if (
      keys.length !== READONLY_INPUT_KEYS.length ||
      keys.some((key) => !READONLY_INPUT_KEYS.includes(key))
    ) return;
    const copy = {};
    for (const key of READONLY_INPUT_KEYS) {
      const property = Object.getOwnPropertyDescriptor(value, key);
      if (!property || !Object.hasOwn(property, 'value') || !property.enumerable) return;
      copy[key] = property.value;
    }
    const id = (candidate) =>
      typeof candidate === 'string' && /^[A-Za-z0-9_-]{8,100}$/.test(candidate);
    const short = (candidate) =>
      typeof candidate === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(candidate);
    if (
      !id(copy.hostInstanceId) ||
      !validSession(copy.sessionId) ||
      !id(copy.panelId) ||
      !id(copy.generationId) ||
      !short(copy.commandId) ||
      !id(copy.recoveryId) ||
      !short(copy.tabId) ||
      copy.policyVersion !== policyVersion ||
      !Number.isSafeInteger(copy.continuationEpoch) ||
      copy.continuationEpoch <= 0 ||
      !READONLY_PHASES.includes(copy.phase)
    ) return;
    if (typeof copy.origin !== 'string' || copy.origin.length > 2048) return;
    try {
      const url = new URL(copy.origin);
      if (!['http:', 'https:'].includes(url.protocol) || url.origin !== copy.origin) return;
    } catch {
      return;
    }
    return Object.freeze(copy);
  }
  const captureRefused = (value) => {
    if (
      !value ||
      typeof value !== 'object' ||
      Array.isArray(value) ||
      Reflect.ownKeys(value).length !== 2
    ) return false;
    const ok = Object.getOwnPropertyDescriptor(value, 'ok');
    const code = Object.getOwnPropertyDescriptor(value, 'code');
    return (
      ok?.enumerable === true &&
      Object.hasOwn(ok, 'value') &&
      ok.value === false &&
      code?.enumerable === true &&
      Object.hasOwn(code, 'value') &&
      typeof code.value === 'string' &&
      /^[A-Z][A-Z_]{1,80}$/.test(code.value)
    );
  };
  const validSession = (value) =>
    typeof value === 'string' && /^session-[A-Za-z0-9-]{8,100}$/.test(value);
  class ClientGuardError extends Error {}
  class PageAdmissionError extends ClientGuardError {}
  class ObservationDeadlineError extends ClientGuardError {}

  // Only the direct native loadURL rejection may contribute a fixed negative
  // diagnostic. Never classify text that can contain a URL, page data or secrets.
  const navigationFailureCodes = new Map([
    ['ERR_ABORTED', 'NAVIGATION_INTERRUPTED'],
    ['ERR_NAME_NOT_RESOLVED', 'NAVIGATION_DNS_FAILED'],
    ['ERR_CONNECTION_RESET', 'NAVIGATION_CONNECTION_FAILED'],
    ['ERR_CONNECTION_REFUSED', 'NAVIGATION_CONNECTION_FAILED'],
    ['ERR_CONNECTION_TIMED_OUT', 'NAVIGATION_NETWORK_TIMEOUT'],
    ['ERR_TIMED_OUT', 'NAVIGATION_NETWORK_TIMEOUT'],
    ['ERR_PROXY_CONNECTION_FAILED', 'NAVIGATION_PROXY_FAILED'],
    ['ERR_TUNNEL_CONNECTION_FAILED', 'NAVIGATION_PROXY_FAILED'],
    ['ERR_SSL_PROTOCOL_ERROR', 'NAVIGATION_TLS_FAILED'],
    ['ERR_CERT_AUTHORITY_INVALID', 'NAVIGATION_TLS_FAILED'],
    ['ERR_CERT_COMMON_NAME_INVALID', 'NAVIGATION_TLS_FAILED'],
    ['ERR_CERT_DATE_INVALID', 'NAVIGATION_TLS_FAILED'],
  ]);
  const nativeNavigationFailures = new WeakMap();
  function nativeNavigationFailure(error) {
    let code;
    try {
      if (typeof error === 'object' && error !== null) {
        const descriptor = Object.getOwnPropertyDescriptor(error, 'code');
        if (descriptor && Object.hasOwn(descriptor, 'value')) code = navigationFailureCodes.get(descriptor.value);
      }
    } catch {
      // An unexpected error shape grants no diagnostic classification.
    }
    const guarded = new ClientGuardError('Native browser navigation rejected; raw detail redacted');
    nativeNavigationFailures.set(guarded, code ?? 'NAVIGATION_NATIVE_REJECTED');
    return guarded;
  }

  function serializePageParams(method, raw) {
    const params = Object.create(null);
    if (raw !== undefined && raw !== null) {
      if (typeof raw !== 'object' || Array.isArray(raw)) throw new ClientGuardError('Invalid browser page parameters');
      for (const [key, valid] of Object.entries(PAGE_PARAMS[method])) {
        const property = Object.getOwnPropertyDescriptor(raw, key);
        if (!property) continue;
        // Never read accessors or coerce values. Reject malformed known fields
        // rather than drop a target and risk falling back to the wrong element.
        if (!property.enumerable || !Object.hasOwn(property, 'value')) throw new ClientGuardError('Invalid browser page parameters');
        const { value } = property;
        if (value === undefined) continue;
        if (!valid(value)) throw new ClientGuardError('Invalid browser page parameters');
        params[key] = value;
      }
    }
    const serialized = JSON.stringify(params);
    if (serialized.length > 1024 * 1024) {
      throw new ClientGuardError(
        method === 'wait'
          ? 'Browser wait parameters exceed limit'
          : 'Browser command parameters exceed limit',
      );
    }
    return serialized;
  }

  function normalizeAddress(raw) {
    const text = String(raw ?? '').trim();
    if (text === '') return undefined;
    if (/^localhost(:\d+)?(\/|$)/i.test(text)) return `http://${text}`;
    if (/^\d{1,3}(\.\d{1,3}){3}(:\d+)?(\/|$)/.test(text)) return `http://${text}`;
    if (/^[a-z][a-z0-9+.-]*:/i.test(text)) return text;
    return `https://${text}`;
  }
  function normalizeValue(value) {
    if (value === undefined) return null;
    if (value === null || typeof value !== 'object') return value;
    try {
      return JSON.parse(JSON.stringify(value));
    } catch {
      return null;
    }
  }

  /** Preserve the community poll/settle/source RPC envelope; no privileged Electron transport. */
  function createRuntime(signal) {
    const pendingPolls = new Map();
    let waitProbeSource = '';
    const call = async (endpoint, payload = {}, extraSignal) => {
      const rpcId = globalThis.crypto.randomUUID();
      const body = JSON.stringify({ type: 'client-request', rpcId, method: endpoint, payload });
      if (new TextEncoder().encode(body).length > 8 * 1024 * 1024) throw new ClientGuardError('Browser reply exceeds 8 MiB');
      const timeout = new AbortController();
      const abort = () => timeout.abort();
      // Late native completion still owes the original Host authenticated
      // evidence after disposal. This exception applies only to fixed metadata.
      const lifecycle = endpoint === 'captureSettled' ? undefined : signal;
      lifecycle?.addEventListener('abort', abort, { once: true });
      extraSignal?.addEventListener('abort', abort, { once: true });
      if (lifecycle?.aborted || extraSignal?.aborted) timeout.abort();
      const timer = setTimeout(abort, endpoint === 'poll' ? 30000 : 10000);
      try {
        const response = await fetch(`${CHANNEL}/${endpoint}`, {
          method: 'POST',
          credentials: 'same-origin',
          redirect: 'error',
          headers: { 'content-type': 'application/json' },
          body,
          signal: timeout.signal,
        });
        if (!response.ok) throw new ClientGuardError('Authenticated browser bridge is unavailable');
        const text = await response.text();
        if (new TextEncoder().encode(text).length > 2 * 1024 * 1024) throw new ClientGuardError('Browser command exceeds 2 MiB');
        const answer = JSON.parse(text);
        if (answer?.rpcId !== rpcId || answer?.type !== 'server-response') throw new ClientGuardError('Invalid browser RPC response identity');
        const { result } = answer;
        if (result?.ok !== true) throw new ClientGuardError('Authenticated browser RPC was refused');
        return result.value;
      } finally {
        clearTimeout(timer);
        lifecycle?.removeEventListener('abort', abort);
        extraSignal?.removeEventListener('abort', abort);
      }
    };
    return {
      async poll(panelId, sessionId, generationId, continuationEpoch = 0) {
        if (pendingPolls.has(panelId)) throw new ClientGuardError('A read-only browser poll is already pending for this panel');
        const controller = new AbortController();
        pendingPolls.set(panelId, controller);
        try {
          return await call(
            'poll',
            {
              panelId,
              sessionId,
              waitMs: POLL_WAIT_MS,
              ...(generationId === undefined ? {} : { generationId, continuationEpoch }),
            },
            controller.signal,
          );
        } finally {
          if (pendingPolls.get(panelId) === controller) pendingPolls.delete(panelId);
        }
      },
      cancelPoll(panelId) {
        if (panelId === undefined && pendingPolls.size === 1) panelId = pendingPolls.keys().next().value;
        const controller = pendingPolls.get(panelId);
        if (!controller) return false;
        controller.abort();
        return true;
      },
      settle: (panelId, id, outcome) => call('settle', { panelId, id, outcome }),
      source: () =>
        call('source', {}).then((value) => {
          waitProbeSource = String(value?.waitProbeSource ?? '');
          return String(value?.source ?? '');
        }),
      waitSource: async () => {
        if (!waitProbeSource) {
          const value = await call('source', {});
          waitProbeSource = String(value?.waitProbeSource ?? '');
        }
        return waitProbeSource;
      },
      beginCapture: (payload) => call('beginCapture', payload),
      captureSettled: (payload) => call('captureSettled', payload),
      beginReadonly: (payload) => call('beginReadonly', payload),
      beginNavigation: (payload) => call('beginNavigation', payload),
      pace: (payload) => call('pace', payload),
    };
  }

  /** SessionView and its SidebarPanel carry the same marker; only one outer ownership tree is allowed. */
  function sessionRootFor(element, sessionId) {
    let root = element?.closest?.('[data-sidebar-right-session]');
    if (!root || root.dataset?.sidebarRightSession !== sessionId) return undefined;
    for (
      let parent = root.parentElement?.closest?.('[data-sidebar-right-session]');
      parent;
      parent = root.parentElement?.closest?.('[data-sidebar-right-session]')
    ) {
      if (parent.dataset?.sidebarRightSession !== sessionId) return undefined;
      root = parent;
    }
    return root;
  }
  /** Resolve only the caller's official ownership tree; hidden is not unmounted. */
  function requestedSessionRoot(doc, sessionId) {
    if (!validSession(sessionId)) return undefined;
    const markers = Array.from(
      doc?.querySelectorAll?.('[data-sidebar-right-session]') ?? [],
    ).filter((e) => e.dataset?.sidebarRightSession === sessionId);
    if (markers.length === 0 || new Set(markers).size !== markers.length) return undefined;
    const root = sessionRootFor(markers[0], sessionId);
    if (
      !root ||
      root.isConnected === false ||
      markers.some((e) => e.isConnected === false || sessionRootFor(e, sessionId) !== root)
    ) return undefined;
    return root;
  }
  // Sidebar selection stores can change before the keyed SessionView commits.
  // Treat only the official inner panel's collapsed ARIA marker as chrome,
  // never the outer SessionView's hidden state or a hidden ancestor.
  const hiddenSession = '[hidden], [aria-hidden="true"]';
  function presentedSessionRoot(doc, sessionId, allowCollapsed = false) {
    const root = requestedSessionRoot(doc, sessionId);
    if (!root || root.hidden || root.closest(hiddenSession)) return undefined;
    for (const marker of doc.querySelectorAll('[data-sidebar-right-session]')) {
      if (marker === root || marker.dataset?.sidebarRightSession !== sessionId) continue;
      if (marker.hidden) return undefined;
      const hiddenBy = marker.closest(hiddenSession);
      if (!hiddenBy) continue;
      if (
        !allowCollapsed || hiddenBy !== marker ||
        !['push', 'fullscreen'].includes(marker.dataset.sidebarRightPanel) ||
        marker.dataset.sidebarRightOpen !== undefined ||
        marker.getAttribute?.('aria-hidden') !== 'true' ||
        !marker.parentElement || marker.parentElement.closest(hiddenSession)
      ) return undefined;
    }
    return root;
  }
  function readSessionRoot(doc, sidebar) {
    return presentedSessionRoot(doc, sidebar?.mounted?.getSnapshot?.());
  }
  function readSessionId(doc, sidebar) {
    return readSessionRoot(doc, sidebar)?.dataset.sidebarRightSession;
  }

  /** Each command belongs to its polled Session and only to a tab this driver created for it. */
  function createDriver({
    bridge,
    loadSource,
    loadWaitSource,
    sidebar,
    uiSession,
    layout,
    documentRef,
    signal: outerSignal,
    sleep: customSleep,
    waitLimitMs = 10000,
  }) {
    const doc = documentRef ?? globalThis.document;
    const workers = new Map();
    const operations = new Map();
    const admissionWaits = new WeakSet();
    const admittedWaitProofs = new WeakMap();
    // Only this existing-guest loadURL path can mint a NAV capability. Keep the
    // immutable provenance and actual invocation state private, not on receipts.
    const navigationCapsules = new WeakMap();
    // Acknowledging the single cold address submission is not native completion.
    // Keep its exact tab and target origin gated until a new status observation.
    const coldSubmissions = new Map();
    const coldSubmitReceipts = new WeakSet();
    const coldNoticeResults = new WeakSet();
    const coldStatus = (item, status, opened = false) => {
      const value = Object.freeze({
        status,
        sessionId: item.sessionId,
        tabId: item.tabId,
        id: item.tabId,
        ...(status === 'navigation_pending' ? { executed: false } : { ready: false }),
        ...(opened ? { opened: true } : {}),
      });
      coldNoticeResults.add(value);
      return value;
    };
    const captureCapsules = new WeakMap();
    // Fixed local visibility labels only; public error fields cannot mint one.
    const captureVisibilityFailures = new WeakMap();
    // Only this fixed lane can produce this proof. Neither a method name, a
    // public executed:false label, nor even a valid admission ACK is sufficient.
    // The exact local DTO is bound to the exact receipt and a never-invoked cap.
    const captureNoInvokes = new WeakMap();
    const noInvokeCapture = (receipt) => {
      const proof = receipt && captureNoInvokes.get(receipt);
      const cap = proof?.cap;
      return proof &&
        cap?.receipt === receipt &&
        captureCapsules.get(receipt) === cap &&
        cap.nativeInvoked === false &&
        cap.revoked === true
        ? proof
        : undefined;
    };
    const captureNoInvokeResult = (receipt, value) => {
      const proof = noInvokeCapture(receipt);
      return proof !== undefined && proof.value === value;
    };
    const proveCaptureNotInvoked = (cap, code = 'CAPTURE_UNAVAILABLE') => {
      if (captureCapsules.get(cap.receipt) !== cap || cap.nativeInvoked !== false) throw new ClientGuardError('Missing private capture no-invoke proof');
      cap.revoked = true; // Permanent: a late admission response cannot invoke native.
      const existing = noInvokeCapture(cap.receipt);
      if (existing) return existing.value;
      const allowed = [
        'CAPTURE_UNAVAILABLE',
        'CAPTURE_NOT_VISIBLE',
        'CAPTURE_PENDING',
        'PROOF_UNAVAILABLE',
        'NATIVE_UNAVAILABLE',
        'ABORTED',
        'DRIVER_STOPPED',
        'SESSION_UNMOUNTED',
        'OUTCOME_UNKNOWN',
      ];
      const value = Object.freeze({
        executed: false,
        captured: false,
        code: allowed.includes(code) ? code : 'CAPTURE_UNAVAILABLE',
      });
      captureNoInvokes.set(cap.receipt, Object.freeze({ cap, value }));
      cap.receipt.outcomeUnknown = false;
      return value;
    };
    const privateCapture = (receipt) => {
      const cap = receipt && captureCapsules.get(receipt);
      return cap?.validated === true && cap.receipt === receipt ? cap : undefined;
    };
    const detachedCapture = (receipt) => privateCapture(receipt)?.detached === true;
    const blockingNative = (receipt) =>
      receipt?.nativePending === true && !detachedCapture(receipt);
    const revokeCapture = (cap) => {
      cap.revoked = true;
      cap.detached = true;
      cap.receipt.outcomeUnknown = true;
    };
    const MAX_READONLY_COMPLETED = 128;
    // Retired empty roots remember only this renderer's own generated leases.
    // Cover a delayed old long-poll (<=29s) plus the host's 35s lease TTL;
    // never adopt an expected panelId supplied by another renderer/request.
    const retiredPanels = new Map();
    const RETIRED_PANEL_TTL_MS = 70000;
    const MAX_RETIRED_PANELS = 128;
    const MAX_SESSIONS = 16;
    const CONTROL_GRANT_MS = 40000;
    const lifetime = new AbortController();
    const abort = () => lifetime.abort();
    outerSignal?.addEventListener('abort', abort, { once: true });
    if (outerSignal?.aborted) lifetime.abort();
    const owned = new Map();
    const ownedKey = (sessionId, tabId) => JSON.stringify([sessionId, tabId]);
    const activeTabIds = new Map();
    const pageObservationAnchors = new WeakMap();
    const known = new Map();
    const deniedAppOrigins = new Set();
    const deniedLoopbackPorts = new Set();
    const loopback = new Set(['localhost', '127.0.0.1', '[::1]']);
    const addApplicationOrigin = (value) => {
      let url;
      try {
        url = new URL(value);
      } catch {
        throw new PageAdmissionError('Invalid application-origin policy');
      }
      if (
        !['http:', 'https:'].includes(url.protocol) ||
        url.username ||
        url.password ||
        url.pathname !== '/' ||
        url.search ||
        url.hash
      ) throw new PageAdmissionError('Invalid application-origin policy');
      deniedAppOrigins.add(url.origin);
      if (loopback.has(url.hostname)) deniedLoopbackPorts.add(url.port || (url.protocol === 'https:' ? '443' : '80'));
    };
    if (/^https?:/.test(globalThis.location?.href ?? '')) addApplicationOrigin(globalThis.location.origin);
    const registerApplicationPolicy = (params) => {
      const values = params?.deniedAppOrigins;
      if (values !== undefined) {
        if (!Array.isArray(values) || values.length > 12) throw new PageAdmissionError('Invalid application-origin policy');
        for (const value of values) {
          if (typeof value !== 'string') throw new PageAdmissionError('Invalid application-origin policy');
          addApplicationOrigin(value);
        }
      }
      if (deniedAppOrigins.size === 0) throw new PageAdmissionError('Authenticated application-origin policy is unavailable');
    };
    const admittedPageURL = (value) => {
      let url;
      try {
        url = new URL(value);
      } catch {
        throw new PageAdmissionError('Current browser URL is invalid');
      }
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new PageAdmissionError('Current browser URL is not a credential-free HTTP(S) page');
      const port = url.port || (url.protocol === 'https:' ? '443' : '80');
      if (
        deniedAppOrigins.has(url.origin) ||
        (loopback.has(url.hostname) && deniedLoopbackPorts.has(port))
      ) throw new PageAdmissionError('Current browser URL belongs to the DSH application origin');
      return url.href;
    };
    const currentPageURL = (element, receipt) => {
      let value;
      try {
        value = readNative(receipt, element, 'getURL');
      } catch (error) {
        if (error instanceof ClientGuardError) throw error;
        throw new PageAdmissionError('Current browser URL is unavailable');
      }
      return admittedPageURL(value);
    };
    const initialBlankURL = (value) =>
      typeof value === 'string' && /^about:blank(?:#[^\s]*)?$/.test(value);
    let source = '';
    let waitProbeSource = '';
    let stopped = false;
    const sleep =
      customSleep ??
      ((ms) =>
        new Promise((resolve, reject) => {
          if (lifetime.signal.aborted) {
            reject(new ClientGuardError('Browser driver stopped'));
            return;
          }
          const done = () => {
            clearTimeout(handle);
            lifetime.signal.removeEventListener('abort', cancel);
            resolve();
          };
          const cancel = () => {
            clearTimeout(handle);
            lifetime.signal.removeEventListener('abort', cancel);
            reject(new ClientGuardError('Browser driver stopped'));
          };
          const handle = setTimeout(done, ms);
          lifetime.signal.addEventListener('abort', cancel, { once: true });
        }));
    const unmounted = () =>
      new ClientGuardError(
        'Target session or native guest is not initialized; no automatic UI switch is permitted',
      );
    const sessionGuard = (sessionId) => {
      if (stopped || lifetime.signal.aborted) throw new ClientGuardError('Browser driver stopped');
      const root = requestedSessionRoot(doc, sessionId);
      if (!root) {
        throw new ClientGuardError(
          'Target session is not uniquely mounted; browser work is waiting without switching the UI',
        );
      }
      const worker = workers.get(sessionId);
      if (worker && worker.root !== root) throw new ClientGuardError('Target session ownership root was replaced');
      return root;
    };
    const presentationFor = (sessionId) => {
      const root = workers.get(sessionId)?.root;
      return root !== undefined && presentedSessionRoot(doc, sessionId, true) === root;
    };
    const foreground = (sessionId) => {
      sessionGuard(sessionId);
      return (
        sidebar?.mounted?.getSnapshot?.() === sessionId &&
        (uiSession === undefined ||
          uiSession.adapter?.current?.getSnapshot?.()?.key === sessionId) &&
        (layout === undefined || layout.panelInfo?.getSnapshot?.()?.activePanelId === null) &&
        presentationFor(sessionId)
      );
    };
    const pruneRetiredPanels = () => {
      for (const [sessionId, entry] of retiredPanels) if (Date.now() >= entry.expires) retiredPanels.delete(sessionId);
    };
    const hasControlGrant = (worker) => worker.grantUntil > Date.now();
    const releaseControlGrant = (worker) => {
      worker.grantUntil = 0;
      worker.businessSettled = false;
    };
    const canRetire = (worker) =>
      !worker.retired &&
      !worker.executing &&
      !worker.unknown &&
      !worker.quarantined &&
      !blockingNative(worker.receipt) &&
      !hasControlGrant(worker) &&
      !(operations.get(worker.sessionId) > 0) &&
      (!worker.busy || worker.polling) &&
      !Array.from(owned.values()).some((item) => item.sessionId === worker.sessionId);
    const retire = (worker, remember = true) => {
      if (!canRetire(worker)) return false;
      pruneRetiredPanels();
      if (
        remember &&
        !retiredPanels.has(worker.sessionId) &&
        retiredPanels.size >= MAX_RETIRED_PANELS
      ) return false;
      worker.retired = true;
      worker.started = false;
      clearTimeout(worker.timer);
      if (workers.get(worker.sessionId) === worker) workers.delete(worker.sessionId);
      if (remember) {
        retiredPanels.set(worker.sessionId, {
          panelId: worker.panelId,
          expires: Date.now() + RETIRED_PANEL_TTL_MS,
        });
      }
      // Only a pure idle HTTP long-poll may be interrupted. Source, page work,
      // settlement and uncertain prior outcomes never enter this branch.
      if (worker.polling) bridge.cancelPoll?.(worker.panelId);
      activeTabIds.delete(worker.sessionId);
      return true;
    };
    const bindSession = (sessionId, controlGrant) => {
      if (stopped || lifetime.signal.aborted) return { ok: false, code: 'DRIVER_STOPPED' };
      if (workers.get(sessionId)?.quarantined) return { ok: false, code: 'OUTCOME_UNKNOWN' };
      const root = requestedSessionRoot(doc, sessionId);
      if (!root) return { ok: false, code: 'SESSION_UNMOUNTED' };
      pruneRetiredPanels();
      let worker = workers.get(sessionId);
      let panelId;
      let recreated = false;
      if (worker && worker.root !== root) {
        if (!canRetire(worker)) return { ok: false, code: 'SESSION_UNMOUNTED' };
        panelId = worker.panelId;
        recreated = true;
        retire(worker, false);
        worker = undefined;
      }
      if (!worker) {
        if (workers.size >= MAX_SESSIONS) {
          const disposable = Array.from(workers.values()).find(canRetire);
          if (!disposable || !retire(disposable)) return { ok: false, code: 'CONTROL_UNAVAILABLE' };
        }
        const previous = retiredPanels.get(sessionId);
        panelId ??= previous?.panelId;
        recreated ||= previous !== undefined;
        retiredPanels.delete(sessionId);
        worker = {
          sessionId,
          root,
          panelId: panelId ?? `panel-${globalThis.crypto.randomUUID()}`,
          generationId: `generation-${globalThis.crypto.randomUUID()}`,
          continuationEpoch: 0,
          receipt: undefined,
          quarantined: false,
          needsHealth: recreated,
          unknown: false,
          retired: false,
          grantUntil: 0,
          grantVersion: 0,
          businessSettled: false,
          controlGrant: undefined,
          busy: false,
          polling: false,
          executing: false,
          started: false,
          loopRunning: false,
          wakeRequested: false,
          timer: undefined,
        };
        workers.set(sessionId, worker);
      }
      // Only an authenticated root-control query grants transport lifetime.
      // Its repeated synchronous checks share one opaque token; polling never
      // renews the lease, and page payloads cannot acquire a grant.
      if (
        controlGrant &&
        typeof controlGrant === 'object' &&
        worker.controlGrant !== controlGrant
      ) {
        worker.controlGrant = controlGrant;
        worker.grantVersion++;
        worker.grantUntil = Date.now() + CONTROL_GRANT_MS;
        worker.businessSettled = false;
      }
      return {
        ok: true,
        panelId: worker.panelId,
        generationId: worker.generationId,
        readonlyPolicyVersion: 'readonly-continuation-v1',
      };
    };
    const stateFor = (sessionId) => {
      const worker = workers.get(sessionId);
      return Object.freeze({
        coldNavigationPending: coldSubmissions.has(sessionId),
        stopped: stopped || lifetime.signal.aborted,
        panelId: worker?.panelId,
        generationId: worker?.generationId,
        polling: worker?.polling === true,
        executing: worker?.executing === true || blockingNative(worker?.receipt),
        needsHealth: worker?.needsHealth === true,
        quarantined: worker?.quarantined === true,
      });
    };
    /** Pure existing-owner metadata only: no root lookup, guest API, grant, cleanup or lease mutation. */
    const diagnoseFor = (sessionId, expectedPanelId) => {
      if (
        !validSession(sessionId) ||
        typeof expectedPanelId !== 'string' ||
        !/^[A-Za-z0-9_-]{8,100}$/.test(expectedPanelId)
      ) return { ok: false, code: 'PROOF_UNAVAILABLE' };
      const worker = workers.get(sessionId);
      if (!worker) return { ok: false, code: 'PROOF_UNAVAILABLE' };
      if (worker.panelId !== expectedPanelId) return { ok: false, code: 'PANEL_MISMATCH' };
      const { receipt } = worker;
      const connected = worker.root?.isConnected;
      const visibility = receipt?.captureDocumentVisibility;
      let rootConnectivity = 'unknown';
      if (connected === true) rootConnectivity = 'connected';
      else if (connected === false) rootConnectivity = 'disconnected';
      const diagnostic = Object.freeze({
        generationId: worker.generationId,
        receiptPresent: receipt !== undefined,
        commandId: receipt?.commandId ?? '',
        phase: receipt?.phase ?? 'idle',
        nativeStage: receipt?.nativeStage ?? 'none',
        startedAt: receipt?.startedAt ?? 0,
        elapsedMs: receipt ? Math.max(0, Date.now() - receipt.startedAt) : 0,
        budgetMs: receipt?.budgetMs ?? 0,
        nativePending: receipt?.nativePending === true,
        nativeSettled: receipt?.nativeSettled === true,
        ...(['visible', 'hidden', 'unknown'].includes(visibility)
          ? { captureDocumentVisibility: visibility }
          : {}),
        outcomeUnknown: worker.quarantined === true || receipt?.outcomeUnknown === true,
        quarantined: worker.quarantined === true,
        settlement: receipt?.settlement ?? 'none',
        rootConnectivity,
        ownedCount: Array.from(owned.values()).filter((item) => item.sessionId === sessionId)
          .length,
        operationCount: operations.get(sessionId) ?? 0,
        executing: worker.executing === true || blockingNative(receipt),
        polling: worker.polling === true,
        unknown: worker.unknown === true,
        stopped: stopped || lifetime.signal.aborted,
      });
      return Object.freeze({ ok: true, sessionId, panelId: worker.panelId, diagnostic });
    };
    /** Independent recovery metadata, never the expired receipt's readNative/checkReceipt.
     * All stages are synchronous. Native/DOM getters may reenter or replace their
     * owner, so bracket every read and run the full ownership check around getURL.
     */
    const resumeReadonlyFor = (sessionId, rawInput, requestSignal) => {
      const refusal = (code) => ({ ok: false, code });
      let worker;
      let lock;
      try {
        if (stopped || lifetime.signal.aborted) return refusal('DRIVER_STOPPED');
        if (requestSignal?.aborted) return refusal('ABORTED');
        const input = readonlyInput(rawInput);
        if (!input || !validSession(sessionId) || input.sessionId !== sessionId) return refusal('PROOF_UNAVAILABLE');
        worker = workers.get(sessionId);
        if (
          !worker ||
          worker.panelId !== input.panelId ||
          worker.generationId !== input.generationId
        ) return refusal('PROOF_UNAVAILABLE');
        if (worker.readonlyChecking) return refusal('DRIVER_BUSY');
        lock = {};
        worker.readonlyChecking = lock;
        const deny = (code) => {
          throw { readonlyCode: code };
        };
        const tuple = Object.freeze(
          Object.fromEntries(
            READONLY_INPUT_KEYS.filter((key) => key !== 'phase').map((key) => [key, input[key]]),
          ),
        );
        const same = (entry) =>
          entry && Object.keys(tuple).every((key) => entry.tuple[key] === tuple[key]);
        const completed = worker.readonlyCompleted ?? [];
        const done = completed.find(same);
        const active = worker.readonlyIntent;
        if (done && input.phase !== 'release') return refusal('PROOF_UNAVAILABLE');
        if (active && !same(active)) return refusal('PROOF_UNAVAILABLE');
        if (!done && input.phase !== 'prepare' && !active) return refusal('PROOF_UNAVAILABLE');
        if (
          active &&
          ((input.phase === 'prepare' && active.phase !== 'prepare') ||
            (input.phase === 'release' && active.phase !== 'commit'))
        ) return refusal('PROOF_UNAVAILABLE');
        if (!done && !active && completed.length >= MAX_READONLY_COMPLETED) return refusal('CONTROL_UNAVAILABLE');
        const receipt = (done ?? active)?.receipt ?? worker.receipt;
        const proof = receipt?.waitProof;
        const item = proof?.item;
        const element = proof?.element;
        const root = proof?.root;
        const knownState = known.get(element);
        const snapshot =
          (done ?? active)?.snapshot ??
          Object.freeze({
            proof,
            item,
            element,
            root,
            knownState,
            deadlineAt: receipt?.deadlineAt,
            originalDeadlineAt: receipt?.originalDeadlineAt,
          });
        const released = done !== undefined;
        const local = () => {
          if (stopped || lifetime.signal.aborted) deny('DRIVER_STOPPED');
          if (requestSignal?.aborted) deny('ABORTED');
          if (
            workers.get(sessionId) !== worker ||
            worker.readonlyChecking !== lock ||
            worker.retired ||
            worker.panelId !== input.panelId ||
            worker.generationId !== input.generationId ||
            worker.root !== root ||
            !receipt ||
            worker.receipt !== receipt ||
            receipt.worker !== worker ||
            receipt.generationId !== input.generationId ||
            receipt.commandId !== input.commandId ||
            receipt.method !== 'wait' ||
            receipt.readPolicy !== 'host-paced-fixed-probe-v1' ||
            receipt.nativeStage !== 'execution' ||
            receipt.nativePending !== false ||
            receipt.nativeSettled !== true ||
            receipt.outcomeUnknown !== true ||
            !['none', 'accepted', 'unknown'].includes(receipt.settlement) ||
            receipt.deadlineAt !== snapshot.deadlineAt ||
            receipt.originalDeadlineAt !== snapshot.originalDeadlineAt ||
            !Number.isSafeInteger(receipt.originalDeadlineAt) ||
            !proof ||
            !Object.isFrozen(proof) ||
            admittedWaitProofs.get(proof) !== receipt ||
            proof !== snapshot.proof ||
            item !== snapshot.item ||
            element !== snapshot.element ||
            root !== snapshot.root ||
            !item ||
            owned.get(ownedKey(sessionId, input.tabId)) !== item ||
            item.sessionId !== sessionId ||
            item.root !== root ||
            item.tabId !== input.tabId ||
            item.contentId !== proof.contentId ||
            item.occurrence !== proof.occurrence ||
            proof.tabId !== input.tabId ||
            proof.nativeOrigin !== input.origin ||
            receipt.tabId !== input.tabId ||
            receipt.origin !== input.origin ||
            !knownState ||
            known.get(element) !== snapshot.knownState ||
            knownState !== snapshot.knownState ||
            knownState.revision !== proof.revision ||
            !Number.isSafeInteger(proof.revision) ||
            proof.revision < 0 ||
            worker.continuationEpoch !==
              (released ? input.continuationEpoch : input.continuationEpoch - 1) ||
            worker.quarantined !== !released ||
            worker.unknown !== !released
          ) deny('PROOF_UNAVAILABLE');
          if (
            (operations.get(sessionId) ?? 0) !== 0 ||
            worker.executing !== false ||
            worker.polling !== false ||
            worker.busy !== false ||
            worker.loopRunning !== false ||
            receipt.settlement === 'pending'
          ) deny('DRIVER_BUSY');
          if (released) {
            if (!worker.readonlyCompleted?.includes(done) || done.receipt !== receipt) deny('PROOF_UNAVAILABLE');
          } else if (active && worker.readonlyIntent !== active) deny('PROOF_UNAVAILABLE');
        };
        const read = (invoke) => {
          local();
          const value = invoke();
          local();
          return value;
        };
        const property = (object, key) => read(() => object[key]);
        const call = (object, key, ...args) => {
          const invoke = property(object, key);
          if (typeof invoke !== 'function') deny('PROOF_UNAVAILABLE');
          return read(() => Reflect.apply(invoke, object, args));
        };
        const array = (value) => {
          const result = read(() => Array.from(value));
          if (result.length > 8192) deny('PROOF_UNAVAILABLE');
          return result;
        };
        const dataset = (object, key) => property(property(object, 'dataset'), key);
        const rootFor = (node) => {
          let result = call(node, 'closest', '[data-sidebar-right-session]');
          if (!result || dataset(result, 'sidebarRightSession') !== sessionId) deny('PROOF_UNAVAILABLE');
          const seen = new Set();
          while (true) {
            if (seen.has(result) || seen.size >= 128) deny('PROOF_UNAVAILABLE');
            seen.add(result);
            const parent = property(result, 'parentElement');
            const ancestor = parent
              ? call(parent, 'closest', '[data-sidebar-right-session]')
              : null;
            if (!ancestor) return result;
            if (dataset(ancestor, 'sidebarRightSession') !== sessionId) deny('PROOF_UNAVAILABLE');
            result = ancestor;
          }
        };
        const metadata = () => {
          local();
          const markers = array(
            call(doc, 'querySelectorAll', '[data-sidebar-right-session]'),
          ).filter((marker) => dataset(marker, 'sidebarRightSession') === sessionId);
          if (
            !markers.length ||
            new Set(markers).size !== markers.length ||
            markers.some(
              (marker) => property(marker, 'isConnected') !== true || rootFor(marker) !== root,
            ) ||
            property(root, 'isConnected') !== true
          ) deny('PROOF_UNAVAILABLE');
          const openTabs = property(sidebar, 'openTabs');
          const rows = call(openTabs, 'getSnapshot');
          if (!Array.isArray(rows)) deny('PROOF_UNAVAILABLE');
          const matches = array(rows).filter(
            (row) =>
              property(row, 'sessionId') === sessionId && property(row, 'tabId') === input.tabId,
          );
          if (
            matches.length !== 1 ||
            property(matches[0], 'kind') !== 'browser' ||
            property(matches[0], 'contentId') !== proof.contentId
          ) deny('PROOF_UNAVAILABLE');
          const bodies = array(call(root, 'querySelectorAll', '[data-sidebar-right-tab]')).filter(
            (body) =>
              dataset(body, 'sidebarRightTab') === input.tabId &&
              String(property(body, 'tagName')).toLowerCase() === 'div' &&
              rootFor(body) === root,
          );
          if (
            bodies.length !== 1 ||
            dataset(bodies[0], 'sidebarRightOccurrence') !== proof.occurrence
          ) deny('PROOF_UNAVAILABLE');
          const body = bodies[0];
          const views = array(call(body, 'querySelectorAll', GUEST_SELECTOR)).filter(
            (view) =>
              property(view, 'isConnected') === true &&
              call(view, 'closest', '[data-sidebar-right-tab]') === body &&
              rootFor(view) === root,
          );
          if (views.length !== 1 || views[0] !== element) deny('PROOF_UNAVAILABLE');
          // A getter above may replace the document's outer root without touching
          // our captured objects. Re-read the root listing before any native call.
          const current = array(
            call(doc, 'querySelectorAll', '[data-sidebar-right-session]'),
          ).filter((marker) => dataset(marker, 'sidebarRightSession') === sessionId);
          if (
            current.length !== markers.length ||
            current.some((marker, index) => marker !== markers[index])
          ) deny('PROOF_UNAVAILABLE');
          local();
        };
        metadata();
        const getURL = property(element, 'getURL');
        metadata();
        if (typeof getURL !== 'function') deny('PROOF_UNAVAILABLE');
        const nativeURL = read(() => Reflect.apply(getURL, element, []));
        metadata();
        if (
          typeof nativeURL !== 'string' ||
          admittedPageURL(nativeURL) !== proof.nativeURL ||
          new URL(proof.nativeURL).origin !== input.origin
        ) deny('PROOF_UNAVAILABLE');
        local();
        if (done) return done.ack;
        const ack = Object.freeze({
          ok: true,
          ...input,
          nativeStage: 'execution',
          nativePending: false,
          nativeSettled: true,
          operationCount: 0,
          executing: false,
          quarantined: input.phase !== 'release',
        });
        if (input.phase === 'prepare') {
          if (!active) {
            worker.readonlyIntent = {
              tuple,
              receipt,
              snapshot,
              phase: 'prepare',
              acks: { prepare: ack },
            };
          }
          return active?.acks.prepare ?? ack;
        }
        if (input.phase === 'commit') {
          if (active.phase === 'commit') return active.acks.commit;
          if (active.phase !== 'prepare') return refusal('PROOF_UNAVAILABLE');
          active.phase = 'commit';
          active.acks.commit = ack;
          return ack;
        }
        // No new budget, readiness claim, grant, wake, poll, or page continuation.
        // Keep the original unknown receipt and owned ledger exactly as captured.
        worker.continuationEpoch = input.continuationEpoch;
        worker.quarantined = false;
        worker.unknown = false;
        worker.needsHealth = true;
        worker.readonlyCompleted ??= [];
        worker.readonlyCompleted.push(
          Object.freeze({ tuple: active.tuple, receipt, snapshot, ack }),
        );
        worker.readonlyIntent = undefined;
        return ack;
      } catch (error) {
        if (stopped || lifetime.signal.aborted) return refusal('DRIVER_STOPPED');
        if (requestSignal?.aborted) return refusal('ABORTED');
        return refusal(
          ['PROOF_UNAVAILABLE', 'DRIVER_BUSY', 'CONTROL_UNAVAILABLE'].includes(error?.readonlyCode)
            ? error.readonlyCode
            : 'PROOF_UNAVAILABLE',
        );
      } finally {
        if (worker && worker.readonlyChecking === lock) worker.readonlyChecking = undefined;
      }
    };
    /** NAV-only metadata continuation. The old result stays UNKNOWN; no page
     * work, polling, reveal, health, cancellation or replay happens here. */
    const resumeNavigationFor = (sessionId, rawInput, requestSignal) => {
      const refusal = (code) => ({ ok: false, code });
      let worker;
      let lock;
      try {
        if (stopped || lifetime.signal.aborted) return refusal('DRIVER_STOPPED');
        if (requestSignal?.aborted) return refusal('ABORTED');
        if (globalThis.dshDesktop?.protocolVersion !== 1 || !globalThis.dshDesktop.browser) return refusal('NATIVE_UNAVAILABLE');
        const input = readonlyInput(rawInput, NAVIGATION_POLICY);
        if (!input || !validSession(sessionId) || input.sessionId !== sessionId) return refusal('PROOF_UNAVAILABLE');
        worker = workers.get(sessionId);
        if (
          !worker ||
          worker.panelId !== input.panelId ||
          worker.generationId !== input.generationId
        ) return refusal('PROOF_UNAVAILABLE');
        // One synchronous recovery metadata reader across WAIT and NAV, including
        // reentry through DOM/native getters. The protocols never share proof.
        if (worker.readonlyChecking || worker.readonlyIntent) return refusal('DRIVER_BUSY');
        lock = {};
        worker.readonlyChecking = lock;
        const deny = (code) => {
          throw { navigationCode: code };
        };
        const tuple = Object.freeze(
          Object.fromEntries(
            READONLY_INPUT_KEYS.filter((key) => key !== 'phase').map((key) => [key, input[key]]),
          ),
        );
        const same = (entry) =>
          entry && Object.keys(tuple).every((key) => entry.tuple[key] === tuple[key]);
        const completed = worker.navigationCompleted ?? [];
        const done = completed.find(same);
        const active = worker.navigationIntent;
        if (done && input.phase !== 'release') return refusal('PROOF_UNAVAILABLE');
        if (active && !same(active)) return refusal('PROOF_UNAVAILABLE');
        if (!done && input.phase !== 'prepare' && !active) return refusal('PROOF_UNAVAILABLE');
        if (
          active &&
          ((input.phase === 'prepare' && active.phase !== 'prepare') ||
            (input.phase === 'release' && active.phase !== 'commit'))
        ) return refusal('PROOF_UNAVAILABLE');
        if (!done && !active && completed.length >= MAX_READONLY_COMPLETED) return refusal('CONTROL_UNAVAILABLE');
        const receipt = (done ?? active)?.receipt ?? worker.receipt;
        const cap = navigationCapsules.get(receipt);
        const proof = cap?.proof;
        const state = cap?.state;
        const anchor = proof?.statusContinuation ? pageObservationAnchors.get(receipt) : undefined;
        const item = proof?.item;
        const element = proof?.element;
        const root = proof?.root;
        const knownState = proof?.knownState;
        const previous = (done ?? active)?.snapshot;
        const released = done !== undefined;
        // NAV itself changes revision. Capture a NEW stable revision only at
        // prepare, then fence every read, phase and retry against that snapshot.
        const revision = previous?.revision ?? knownState?.revision;
        const local = () => {
          if (stopped || lifetime.signal.aborted) deny('DRIVER_STOPPED');
          if (requestSignal?.aborted) deny('ABORTED');
          if (globalThis.dshDesktop?.protocolVersion !== 1 || !globalThis.dshDesktop.browser) deny('NATIVE_UNAVAILABLE');
          if (
            workers.get(sessionId) !== worker ||
            worker.readonlyChecking !== lock ||
            worker.readonlyIntent ||
            worker.retired ||
            worker.panelId !== input.panelId ||
            worker.generationId !== input.generationId ||
            worker.root !== root ||
            !receipt ||
            worker.receipt !== receipt ||
            receipt.worker !== worker ||
            receipt.generationId !== input.generationId ||
            receipt.commandId !== input.commandId ||
            receipt.method !== 'navigate' ||
            receipt.nativeStage !== 'navigation' ||
            receipt.nativePending !== false ||
            receipt.nativeSettled !== true ||
            receipt.outcomeUnknown !== true ||
            !['none', 'accepted', 'unknown'].includes(receipt.settlement) ||
            !cap ||
            navigationCapsules.get(receipt) !== cap ||
            !proof ||
            !Object.isFrozen(proof) ||
            cap.proof !== proof ||
            cap.state !== state ||
            state?.invoked !== true ||
            state.pending !== false ||
            state.settled !== true ||
            (proof.statusContinuation && (!anchor || anchor.item !== item || anchor.element !== element ||
              pageObservationAnchors.get(receipt) !== anchor || state.fulfilled !== true)) ||
            proof.receipt !== receipt ||
            proof.worker !== worker ||
            proof.generationId !== input.generationId ||
            proof.commandId !== input.commandId ||
            proof.policyVersion !== NAVIGATION_POLICY ||
            receipt.deadlineAt !== proof.deadlineAt ||
            receipt.originalDeadlineAt !== proof.originalDeadlineAt ||
            !Number.isSafeInteger(proof.originalDeadlineAt) ||
            proof.origin !== input.origin ||
            proof.tabId !== input.tabId ||
            !item ||
            owned.get(ownedKey(sessionId, input.tabId)) !== item ||
            item.sessionId !== sessionId ||
            item.root !== root ||
            item.tabId !== input.tabId ||
            item.contentId !== proof.contentId ||
            item.occurrence !== proof.occurrence ||
            !knownState ||
            known.get(element) !== knownState ||
            !Number.isSafeInteger(revision) ||
            revision < 0 ||
            knownState.revision !== revision ||
            (previous &&
              (previous.cap !== cap ||
                previous.proof !== proof ||
                previous.state !== state ||
                previous.knownState !== knownState)) ||
            worker.continuationEpoch !==
              (released ? input.continuationEpoch : input.continuationEpoch - 1) ||
            worker.quarantined !== !released ||
            worker.unknown !== !released
          ) deny('PROOF_UNAVAILABLE');
          if (
            (operations.get(sessionId) ?? 0) !== 0 ||
            worker.executing !== false ||
            worker.polling !== false ||
            worker.busy !== false ||
            worker.loopRunning !== false ||
            receipt.settlement === 'pending'
          ) deny('DRIVER_BUSY');
          if (released) {
            if (!worker.navigationCompleted?.includes(done) || done.receipt !== receipt) deny('PROOF_UNAVAILABLE');
          } else if (active && worker.navigationIntent !== active) deny('PROOF_UNAVAILABLE');
        };
        const read = (invoke) => {
          local();
          const value = invoke();
          local();
          return value;
        };
        const property = (object, key) => read(() => object[key]);
        const call = (object, key, ...args) => {
          const invoke = property(object, key);
          if (typeof invoke !== 'function') deny('PROOF_UNAVAILABLE');
          return read(() => Reflect.apply(invoke, object, args));
        };
        const array = (value) => {
          const result = read(() => Array.from(value));
          if (result.length > 8192) deny('PROOF_UNAVAILABLE');
          return result;
        };
        const dataset = (object, key) => property(property(object, 'dataset'), key);
        const rootFor = (node) => {
          let result = call(node, 'closest', '[data-sidebar-right-session]');
          if (!result || dataset(result, 'sidebarRightSession') !== sessionId) deny('PROOF_UNAVAILABLE');
          const seen = new Set();
          while (true) {
            if (seen.has(result) || seen.size >= 128) deny('PROOF_UNAVAILABLE');
            seen.add(result);
            const parent = property(result, 'parentElement');
            const ancestor = parent
              ? call(parent, 'closest', '[data-sidebar-right-session]')
              : null;
            if (!ancestor) return result;
            if (dataset(ancestor, 'sidebarRightSession') !== sessionId) deny('PROOF_UNAVAILABLE');
            result = ancestor;
          }
        };
        const metadata = () => {
          local();
          const markers = array(
            call(doc, 'querySelectorAll', '[data-sidebar-right-session]'),
          ).filter((marker) => dataset(marker, 'sidebarRightSession') === sessionId);
          if (
            !markers.length ||
            new Set(markers).size !== markers.length ||
            markers.some(
              (marker) => property(marker, 'isConnected') !== true || rootFor(marker) !== root,
            ) ||
            property(root, 'isConnected') !== true
          ) deny('PROOF_UNAVAILABLE');
          const rows = call(property(sidebar, 'openTabs'), 'getSnapshot');
          if (!Array.isArray(rows)) deny('PROOF_UNAVAILABLE');
          const matches = array(rows).filter(
            (row) =>
              property(row, 'sessionId') === sessionId && property(row, 'tabId') === input.tabId,
          );
          if (
            matches.length !== 1 ||
            property(matches[0], 'kind') !== 'browser' ||
            property(matches[0], 'contentId') !== proof.contentId
          ) deny('PROOF_UNAVAILABLE');
          const bodies = array(call(root, 'querySelectorAll', '[data-sidebar-right-tab]')).filter(
            (body) =>
              dataset(body, 'sidebarRightTab') === input.tabId &&
              String(property(body, 'tagName')).toLowerCase() === 'div' &&
              rootFor(body) === root,
          );
          if (
            bodies.length !== 1 ||
            dataset(bodies[0], 'sidebarRightOccurrence') !== proof.occurrence
          ) deny('PROOF_UNAVAILABLE');
          const body = bodies[0];
          const views = array(call(body, 'querySelectorAll', GUEST_SELECTOR)).filter(
            (view) =>
              property(view, 'isConnected') === true &&
              call(view, 'closest', '[data-sidebar-right-tab]') === body &&
              rootFor(view) === root,
          );
          if (views.length !== 1 || views[0] !== element) deny('PROOF_UNAVAILABLE');
          const current = array(
            call(doc, 'querySelectorAll', '[data-sidebar-right-session]'),
          ).filter((marker) => dataset(marker, 'sidebarRightSession') === sessionId);
          if (
            current.length !== markers.length ||
            current.some((marker, index) => marker !== markers[index])
          ) deny('PROOF_UNAVAILABLE');
          local();
        };
        const native = (key) => {
          metadata();
          const invoke = property(element, key);
          metadata();
          if (typeof invoke !== 'function') deny('PROOF_UNAVAILABLE');
          const value = read(() => Reflect.apply(invoke, element, []));
          metadata();
          return value;
        };
        if (anchor) {
          anchoredGuest(anchor);
          if (native('getWebContentsId') !== anchor.guestId) deny('PROOF_UNAVAILABLE');
        }
        const nativeURL = native('getURL');
        if (
          typeof nativeURL !== 'string' ||
          new URL(admittedPageURL(nativeURL)).origin !== input.origin ||
          (previous && nativeURL !== previous.nativeURL)
        ) deny('PROOF_UNAVAILABLE');
        if (native('isLoading') !== false) deny('PROOF_UNAVAILABLE');
        // Catch URL drift caused by a loading/native getter even without a
        // navigation event. Neither URL nor loading values escape this closure.
        if (native('getURL') !== nativeURL) deny('PROOF_UNAVAILABLE');
        // A final getURL can observe a same-URL reload whose native loading
        // transition has not yet delivered a renderer revision event.
        if (native('isLoading') !== false) deny('PROOF_UNAVAILABLE');
        if (anchor) {
          if (native('getWebContentsId') !== anchor.guestId) deny('PROOF_UNAVAILABLE');
          anchoredGuest(anchor);
        }
        local();
        if (done) return done.ack;
        const snapshot =
          previous ?? Object.freeze({ cap, proof, state, knownState, revision, nativeURL });
        const ack = Object.freeze({
          ok: true,
          ...input,
          nativeStage: 'navigation',
          nativePending: false,
          nativeSettled: true,
          operationCount: 0,
          executing: false,
          quarantined: input.phase !== 'release',
        });
        if (input.phase === 'prepare') {
          if (!active) {
            worker.navigationIntent = {
              tuple,
              receipt,
              snapshot,
              phase: 'prepare',
              acks: { prepare: ack },
            };
          }
          return active?.acks.prepare ?? ack;
        }
        if (input.phase === 'commit') {
          if (active.phase === 'commit') return active.acks.commit;
          if (active.phase !== 'prepare') return refusal('PROOF_UNAVAILABLE');
          active.phase = 'commit';
          active.acks.commit = ack;
          return ack;
        }
        worker.continuationEpoch = input.continuationEpoch;
        worker.quarantined = false;
        worker.unknown = false;
        worker.needsHealth = true;
        worker.navigationCompleted ??= [];
        worker.navigationCompleted.push(
          Object.freeze({ tuple: active.tuple, receipt, snapshot, ack }),
        );
        worker.navigationIntent = undefined;
        return ack;
      } catch (error) {
        if (stopped || lifetime.signal.aborted) return refusal('DRIVER_STOPPED');
        if (requestSignal?.aborted) return refusal('ABORTED');
        return refusal(
          [
            'PROOF_UNAVAILABLE',
            'DRIVER_BUSY',
            'CONTROL_UNAVAILABLE',
            'NATIVE_UNAVAILABLE',
          ].includes(error?.navigationCode)
            ? error.navigationCode
            : 'PROOF_UNAVAILABLE',
        );
      } finally {
        if (worker && worker.readonlyChecking === lock) worker.readonlyChecking = undefined;
      }
    };
    const commandBudget = (command) => {
      if (
        Object.hasOwn(command, 'deadlineAt') &&
        (!Number.isSafeInteger(command.deadlineAt) || command.deadlineAt <= 0)
      ) throw new ClientGuardError('Invalid browser receipt absolute deadline');
      if (command.budgetMs === undefined) return 30000;
      if (
        !Number.isSafeInteger(command.budgetMs) ||
        command.budgetMs <= 0 ||
        command.budgetMs > 300000
      ) throw new ClientGuardError('Invalid browser receipt observation budget');
      return command.budgetMs;
    };
    const beginReceipt = (worker, command) => {
      if (typeof command.id !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(command.id)) throw new ClientGuardError('Invalid browser receipt identity');
      if (blockingNative(worker.receipt) || (operations.get(worker.sessionId) ?? 0) > 0) throw new ClientGuardError('Browser receipt is already executing');
      const budgetMs = commandBudget(command);
      const startedAt = Date.now();
      // Coordinated hosts send their original same-machine epoch deadline. A
      // delayed poll response must never mint additional time in this renderer.
      // Legacy commands without it retain only their relative-budget guarantee.
      const deadlineAt =
        command.deadlineAt === undefined
          ? startedAt + budgetMs
          : Math.min(startedAt + budgetMs, command.deadlineAt);
      const receipt = {
        worker,
        generationId: worker.generationId,
        commandId: command.id,
        method: command.method,
        statusContinuation: command.method === 'navigate' && command.sensitive === false &&
          command.statusContinuation === STATUS_CONTINUATION_POLICY,
        originalDeadlineAt: command.deadlineAt,
        readPolicy: undefined,
        waitProof: undefined,
        phase: 'received',
        nativeStage: 'none',
        startedAt,
        budgetMs,
        deadlineAt,
        nativePending: false,
        nativeSettled: false,
        outcomeUnknown: false,
        settlement: 'none',
      };
      worker.receipt = receipt;
      return receipt;
    };
    const currentReceipt = (receipt) =>
      workers.get(receipt.worker.sessionId) === receipt.worker &&
      receipt.worker.generationId === receipt.generationId &&
      receipt.worker.receipt === receipt;
    const unknownOutcome = () =>
      new ObservationDeadlineError(
        'Native browser observation deadline exceeded; outcome UNKNOWN. Work was not cancelled and must not be replayed',
      );
    const quarantine = (receipt, worker = receipt?.worker) => {
      if (
        !worker ||
        workers.get(worker.sessionId) !== worker ||
        (receipt && !currentReceipt(receipt))
      ) return;
      if (receipt) {
        receipt.outcomeUnknown = true;
        receipt.phase = 'quarantined';
      }
      worker.quarantined = true;
      worker.unknown = true;
      worker.wakeRequested = false;
      clearTimeout(worker.timer);
      worker.timer = undefined;
    };
    const checkReceipt = (receipt) => {
      if (stopped || lifetime.signal.aborted) throw new ClientGuardError('Browser driver stopped');
      if (!currentReceipt(receipt)) throw new ClientGuardError('Browser receipt generation is no longer active');
      if (receipt.worker.quarantined) throw unknownOutcome();
      const cap = privateCapture(receipt);
      if (cap?.revoked) throw unknownOutcome();
      if (Date.now() >= Math.min(receipt.deadlineAt, cap?.exportDeadlineAt ?? Infinity)) {
        if (cap) revokeCapture(cap);
        else quarantine(receipt);
        throw unknownOutcome();
      }
    };
    // A produced no-invoke DTO closes only its old result/metadata boundary.
    // It never relaxes checkReceipt for page access, native work or a new call.
    const checkResultReceipt = (receipt, value) => {
      if (!captureNoInvokeResult(receipt, value)) checkReceipt(receipt);
    };
    // Sleeps are locally bounded, never page/native work. Carry the original
    // receipt across each recovery point rather than racing a whole dispatch.
    const receiptSleep = async (receipt, ms) => {
      checkReceipt(receipt);
      await sleep(Math.min(ms, Math.max(0, receipt.deadlineAt - Date.now())));
      checkReceipt(receipt);
    };
    const readNative = (receipt, element, method) => {
      if (receipt) checkReceipt(receipt);
      const invoke = element[method];
      if (receipt) checkReceipt(receipt);
      const result = invoke.call(element);
      if (receipt) checkReceipt(receipt);
      return result;
    };
    /** Observe one native/transport promise, never cancel it or race an entire dispatch continuation. */
    const observeNative = (receipt, stage, invoke, limitMs, timeoutError) =>
      new Promise((resolve, reject) => {
        try {
          checkReceipt(receipt);
        } catch (error) {
          reject(error);
          return;
        }
        const deadlineAt =
          limitMs === undefined
            ? receipt.deadlineAt
            : Math.min(receipt.deadlineAt, Date.now() + limitMs);
        receipt.phase = stage;
        receipt.nativeStage = stage;
        receipt.nativePending = true;
        receipt.nativeSettled = false;
        let observing = true;
        let handle;
        const finish = (ok, value) => {
          if (!observing) return;
          observing = false;
          clearTimeout(handle);
          lifetime.signal.removeEventListener('abort', cancel);
          if (ok) resolve(value);
          else reject(value);
        };
        const cancel = () => {
          if (!observing) return;
          if (currentReceipt(receipt)) receipt.outcomeUnknown = true;
          finish(false, new ClientGuardError('Browser driver stopped; native outcome UNKNOWN'));
        };
        const expired = () => {
          if (!observing) return;
          quarantine(receipt);
          finish(false, timeoutError ? timeoutError() : unknownOutcome());
        };
        lifetime.signal.addEventListener('abort', cancel, { once: true });
        handle = setTimeout(expired, Math.max(0, deadlineAt - Date.now()));
        const settled = (ok, value) => {
          // A late result may update only its captured receipt metadata. It cannot
          // resume the rejected await, export data, settle again or mutate a new worker.
          if (currentReceipt(receipt)) {
            receipt.nativePending = false;
            receipt.nativeSettled = true;
          }
          if (!observing) return;
          if (!currentReceipt(receipt)) {
            finish(false, new ClientGuardError('Browser receipt generation is no longer active'));
            return;
          }
          if (Date.now() >= deadlineAt) {
            expired();
            return;
          }
          finish(ok, value);
        };
        try {
          Promise.resolve(invoke()).then(
            (value) => settled(true, value),
            (error) => settled(false, error),
          );
        } catch (error) {
          settled(false, error);
        }
      });
    const observeCaptureSettlement = (receipt, invoke) =>
      new Promise((resolve, reject) => {
        const noInvoke = noInvokeCapture(receipt);
        const cap = noInvoke?.cap ?? privateCapture(receipt);
        if (!cap || !currentReceipt(receipt)) {
          reject(unknownOutcome());
          return;
        }
        receipt.settlement = 'pending';
        let observing = true;
        let handle;
        const finish = (ok, value) => {
          if (!observing) return;
          observing = false;
          clearTimeout(handle);
          lifetime.signal.removeEventListener('abort', cancel);
          if (ok) resolve(value);
          else reject(value);
        };
        const uncertain = (error) => {
          if (!observing) return;
          if (!noInvoke) revokeCapture(cap);
          receipt.settlement = 'unknown';
          finish(false, error);
        };
        const cancel = () =>
          uncertain(
            new ClientGuardError('Browser driver stopped; capture settlement outcome UNKNOWN'),
          );
        // Evidence may be delivered after the export deadline. This small metadata
        // observation grants no native work, output budget, readiness or replay.
        handle = setTimeout(
          () => uncertain(unknownOutcome()),
          Math.max(1, Math.min(1000, Number.isFinite(waitLimitMs) ? waitLimitMs : 1)),
        );
        lifetime.signal.addEventListener('abort', cancel, { once: true });
        const settled = (ok, value) => {
          if (!observing) return;
          if (!ok) {
            uncertain(value);
            return;
          }
          if (value?.accepted !== true) {
            if (!noInvoke) revokeCapture(cap);
            receipt.settlement = 'unknown';
          } else receipt.settlement = 'accepted';
          finish(true, value);
        };
        try {
          Promise.resolve(invoke()).then(
            (value) => settled(true, value),
            (error) => settled(false, error),
          );
        } catch (error) {
          settled(false, error);
        }
      });
    /** Settlement observes only its ACK; it never fabricates outstanding native work. */
    const observeSettlement = (receipt, worker, invoke) =>
      (privateCapture(receipt) || noInvokeCapture(receipt)
        ? observeCaptureSettlement(receipt, invoke)
        : new Promise((resolve, reject) => {
          if (!receipt || !currentReceipt(receipt)) {
            quarantine(receipt, worker);
            reject(unknownOutcome());
            return;
          }
          receipt.settlement = 'pending';
          if (!worker.quarantined) receipt.phase = 'settlement';
          let observing = true;
          let handle;
          const finish = (ok, value) => {
            if (!observing) return;
            observing = false;
            clearTimeout(handle);
            lifetime.signal.removeEventListener('abort', cancel);
            if (ok) resolve(value);
            else reject(value);
          };
          const uncertain = (error) => {
            if (!observing) return;
            if (currentReceipt(receipt)) {
              receipt.settlement = 'unknown';
              quarantine(receipt, worker);
            }
            finish(false, error);
          };
          const cancel = () =>
            uncertain(new ClientGuardError('Browser driver stopped; settlement outcome UNKNOWN'));
          const remaining = Math.max(0, receipt.deadlineAt - Date.now());
          handle = setTimeout(() => uncertain(unknownOutcome()), remaining);
          lifetime.signal.addEventListener('abort', cancel, { once: true });
          const settled = (ok, value) => {
            // Late ACKs are consumed, never retried and never clear quarantine or
            // nativePending. Only a timely exact ACK may complete this observation.
            if (!observing) return;
            if (!currentReceipt(receipt)) {
              finish(
                false,
                new ClientGuardError('Browser receipt generation is no longer active'),
              );
              return;
            }
            if (Date.now() >= receipt.deadlineAt) {
              uncertain(unknownOutcome());
              return;
            }
            if (!ok) {
              uncertain(value);
              return;
            }
            if (value?.accepted !== true) {
              receipt.settlement = 'unknown';
              quarantine(receipt, worker);
            } else receipt.settlement = 'accepted';
            finish(true, value);
          };
          try {
            Promise.resolve(invoke()).then(
              (value) => settled(true, value),
              (error) => settled(false, error),
            );
          } catch (error) {
            settled(false, error);
          }
          if (remaining === 0) uncertain(unknownOutcome());
        }));
    const panelFor = (sessionId) => {
      pruneRetiredPanels();
      return workers.get(sessionId)?.panelId ?? retiredPanels.get(sessionId)?.panelId;
    };
    const inventory = () => {
      const rows = sidebar?.openTabs?.getSnapshot?.();
      if (!Array.isArray(rows)) throw new ClientGuardError('Official sidebar tab inventory is unavailable');
      return rows;
    };
    const membership = (item) => {
      if (sessionGuard(item.sessionId) !== item.root) throw new ClientGuardError('Owned browser session ownership root was replaced');
      const matches = inventory().filter(
        (row) =>
          row.sessionId === item.sessionId &&
          row.tabId === item.tabId &&
          row.kind === 'browser' &&
          row.contentId === item.contentId,
      );
      if (matches.length !== 1 || owned.get(ownedKey(item.sessionId, item.tabId)) !== item) throw new ClientGuardError('Owned browser tab identity or session membership changed');
    };
    const bodyFor = (item) => {
      membership(item);
      const root = sessionGuard(item.sessionId);
      const bodies = Array.from(root.querySelectorAll('[data-sidebar-right-tab]')).filter(
        (e) =>
          e.dataset.sidebarRightTab === item.tabId &&
          String(e.tagName).toLowerCase() === 'div' &&
          sessionRootFor(e, item.sessionId) === root,
      );
      if (bodies.length !== 1) throw new ClientGuardError('Exact owned browser tab body is not mounted uniquely');
      const occurrence = bodies[0].dataset.sidebarRightOccurrence;
      if (
        typeof occurrence !== 'string' ||
        !occurrence ||
        (item.occurrence !== undefined && occurrence !== item.occurrence)
      ) throw new ClientGuardError('Owned browser tab occurrence changed');
      item.occurrence = occurrence;
      return bodies[0];
    };
    const viewFor = (item, allowMissing = false) => {
      const body = bodyFor(item);
      const root = sessionGuard(item.sessionId);
      const views = Array.from(body.querySelectorAll(GUEST_SELECTOR)).filter(
        (e) =>
          e.isConnected === true &&
          e.closest('[data-sidebar-right-tab]') === body &&
          sessionRootFor(e, item.sessionId) === root,
      );
      if (views.length === 0) {
        if (allowMissing) return undefined;
        throw new ClientGuardError('Owned native webview is unavailable; navigate this tab first');
      }
      if (views.length !== 1) throw new ClientGuardError('Owned native webview identity is ambiguous');
      if (item.firstGuest && item.firstGuest !== views[0]) throw new ClientGuardError('Owned native webview was replaced; do not adopt its replacement');
      item.firstGuest = views[0];
      return views[0];
    };
    // Read-only twin of bodyFor/viewFor: verifies already pinned objects, never adopts one.
    const anchoredGuest = ({ item, root, body, occurrence, element, contentId }) => {
      membership(item);
      const rows = inventory().filter((r) => r.sessionId === item.sessionId && r.tabId === item.tabId);
      const bodies = Array.from(root.querySelectorAll('[data-sidebar-right-tab]')).filter((entry) =>
        entry.dataset.sidebarRightTab === item.tabId && String(entry.tagName).toLowerCase() === 'div' &&
        sessionRootFor(entry, item.sessionId) === root);
      if (rows.length !== 1 || rows[0].kind !== 'browser' || rows[0].contentId !== contentId ||
          item.root !== root || item.contentId !== contentId || item.firstGuest !== element ||
          item.occurrence !== occurrence || bodies.length !== 1 || bodies[0] !== body ||
          body.isConnected !== true || body.dataset.sidebarRightOccurrence !== occurrence) throw unmounted();
      const views = Array.from(body.querySelectorAll(GUEST_SELECTOR)).filter((entry) =>
        entry.isConnected === true && entry.closest('[data-sidebar-right-tab]') === body &&
        sessionRootFor(entry, item.sessionId) === root);
      if (views.length !== 1 || views[0] !== element) throw unmounted();
    };
    const nativeObservationCall = (anchor, guard, method) => {
      guard();
      anchoredGuest(anchor);
      const invoke = anchor.element[method];
      if (typeof invoke !== 'function') throw unmounted();
      guard();
      anchoredGuest(anchor);
      const result = Reflect.apply(invoke, anchor.element, []);
      anchoredGuest(anchor);
      guard();
      return result;
    };
    const anchorPageObservation = (item, element, receipt) => {
      try {
        const anchor = { item, element, root: item.root, body: bodyFor(item), occurrence: item.occurrence, contentId: item.contentId };
        const guestId = nativeObservationCall(anchor, () => checkReceipt(receipt), 'getWebContentsId');
        if (!Number.isSafeInteger(guestId) || guestId <= 0) return undefined;
        const saved = Object.freeze({ ...anchor, guestId });
        pageObservationAnchors.set(receipt, saved);
        return saved;
      } catch {
        // Optional observation evidence cannot weaken the existing action's admission.
        checkReceipt(receipt);
        return undefined;
      }
    };
    const sampleNativePage = (anchor, guard) => {
      const read = (method) => nativeObservationCall(anchor, guard, method);
      const { element, guestId, item } = anchor;
      const unavailable = () => ({ tabId: item.tabId, phase: 'unavailable', origin: null });
      if (read('getWebContentsId') !== guestId) throw unmounted();
      const state = known.get(element);
      const revision = state?.revision;
      const before = read('getURL');
      const loading = read('isLoading');
      const after = read('getURL');
      if (read('isLoading') !== loading || read('getWebContentsId') !== guestId ||
          known.get(element) !== state || state?.revision !== revision || before !== after || typeof loading !== 'boolean') return unavailable();
      if (before === '' || initialBlankURL(before)) return { tabId: item.tabId, phase: loading ? 'loading' : 'blank', origin: null };
      if (before === 'chrome-error://chromewebdata/' || before === 'chrome-error://chromewebdata') return { tabId: item.tabId, phase: loading ? 'loading' : 'failed', origin: null };
      try {
        if (typeof before !== 'string' || before.length > 8192) return unavailable();
        const { origin } = new URL(admittedPageURL(before));
        return { tabId: item.tabId, phase: loading ? 'loading' : 'ready', origin };
      } catch {
        return unavailable();
      }
    };
    const observeBlockedPageFor = (sessionId, input, signal) => {
      const worker = workers.get(sessionId);
      if (!worker || worker.panelId !== input.panelId || worker.generationId !== input.generationId ||
          worker.continuationEpoch !== input.continuationEpoch) return undefined;
      const { receipt } = worker;
      const anchor = pageObservationAnchors.get(receipt);
      if (!anchor || receipt.commandId !== input.commandId ||
          (input.tabId !== null && anchor.item.tabId !== input.tabId)) return undefined;
      const guard = () => {
        if (signal?.aborted || stopped || lifetime.signal.aborted || worker.retired || !currentReceipt(receipt) ||
            worker.root !== anchor.root || worker.continuationEpoch !== input.continuationEpoch ||
            (!worker.quarantined && !receipt.outcomeUnknown && Date.now() < receipt.deadlineAt)) throw unmounted();
      };
      try {
        const page = sampleNativePage(anchor, guard);
        guard();
        return { ...input, ok: true, page };
      } catch {
        return undefined;
      }
    };
    const guardViewIdentity = (item, element, receipt) => {
      if (receipt) checkReceipt(receipt);
      if (viewFor(item) !== element) throw new ClientGuardError('Owned native webview was replaced during the command');
      if (receipt) checkReceipt(receipt);
    };
    const guardView = (item, element, revision, receipt) => {
      guardViewIdentity(item, element, receipt);
      currentPageURL(element, receipt);
      if (revision !== undefined && known.get(element)?.revision !== revision) {
        throw new ClientGuardError(
          'Page navigated during the command; retry against its new document',
        );
      }
      if (receipt) checkReceipt(receipt);
    };
    /** Only a never-navigated owned guest may have no native URL yet; every concrete URL is checked now. */
    const bootstrapPageURL = (item, element, receipt) => {
      guardViewIdentity(item, element, receipt);
      let value;
      let unavailable = false;
      try {
        value = readNative(receipt, element, 'getURL');
      } catch (error) {
        if (error instanceof ClientGuardError) throw error;
        unavailable = true;
      }
      guardViewIdentity(item, element, receipt);
      if (item.hasNavigated !== true) {
        if (unavailable || value === undefined || value === null || value === '') return undefined;
        if (initialBlankURL(value)) return value;
      }
      if (unavailable) throw new PageAdmissionError('Current browser URL is unavailable');
      return admittedPageURL(value);
    };
    const readinessDeadline = (receipt) => Math.min(Date.now() + waitLimitMs, receipt.deadlineAt);
    // Once a navigation has been issued, observe that attempt within the
    // original Host deadline, not a second, shorter mount/readiness limit.
    const navigationDeadline = (receipt) =>
      (receipt.originalDeadlineAt === undefined ? readinessDeadline(receipt) : receipt.deadlineAt);
    // Wake only the original observation. A DOM mutation or Electron event is
    // not evidence of readiness, provenance, or native settlement.
    const waitForNavigationCondition = async (item, body, element, receipt, deadline, probe, message) => {
      const sample = () => {
        checkReceipt(receipt);
        if (Date.now() >= deadline) throw new ClientGuardError(message);
        if (bodyFor(item) !== body) throw new ClientGuardError('Owned browser tab body was replaced during navigation');
        if (element) guardViewIdentity(item, element, receipt);
        const value = probe();
        checkReceipt(receipt);
        if (Date.now() >= deadline) throw new ClientGuardError(message);
        return value;
      };
      checkReceipt(receipt);
      const Observer = element === undefined ? globalThis.MutationObserver : undefined;
      const add = element?.addEventListener;
      const remove = element?.removeEventListener;
      const hasEvents = typeof add === 'function' && typeof remove === 'function';
      if (typeof Observer !== 'function' && !hasEvents) {
        for (;;) {
          const value = sample();
          if (value !== undefined) return value;
          await receiptSleep(receipt, Math.min(25, deadline - Date.now()));
        }
      }
      return new Promise((resolve, reject) => {
        let timer;
        let observer;
        let queued = false;
        let done = false;
        const attached = [];
        const finish = (ok, value) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          lifetime.signal.removeEventListener('abort', abortWait);
          observer?.disconnect();
          for (const name of attached) remove.call(element, name, wake);
          if (ok) resolve(value);
          else reject(value);
        };
        const abortWait = () => finish(false, new ClientGuardError('Browser driver stopped'));
        const recheck = () => {
          if (done) return;
          try {
            const result = sample();
            if (result !== undefined) finish(true, result);
          } catch (error) {
            finish(false, error);
          }
        };
        const wake = () => {
          if (done || queued) return;
          queued = true;
          Promise.resolve().then(() => {
            queued = false;
            recheck();
          });
        };
        const poll = () => {
          recheck();
          if (!done) timer = setTimeout(poll, Math.max(0, Math.min(25, deadline - Date.now())));
        };
        try {
          checkReceipt(receipt);
          if (bodyFor(item) !== body) throw new ClientGuardError('Owned browser tab body was replaced during navigation');
          if (element) guardViewIdentity(item, element, receipt);
          lifetime.signal.addEventListener('abort', abortWait, { once: true });
          if (typeof Observer === 'function') {
            observer = new Observer(wake);
            observer.observe(body, { childList: true, subtree: true });
          }
          if (hasEvents) {
            for (const name of NAVIGATION_WAKE_EVENTS) {
              add.call(element, name, wake);
              attached.push(name);
            }
          }
          // Subscribe before sampling so a fast commit cannot disappear between
          // checking and subscribing. The single fallback timer is cancellable.
          poll();
        } catch (error) {
          finish(false, error);
        }
      });
    };
    const waitForNavigationPage = (
      item,
      body,
      element,
      receipt,
      allowInitialBlank,
      deadline,
    ) => waitForNavigationCondition(item, body, element, receipt, deadline, () => {
      const url = bootstrapPageURL(item, element, receipt);
      if (url === undefined || (!allowInitialBlank && initialBlankURL(url))) return undefined;
      if (!allowInitialBlank) {
        let loading;
        try {
          loading = readNative(receipt, element, 'isLoading');
        } catch (error) {
          if (error instanceof ClientGuardError) throw error;
          return undefined; // Electron can still be attaching its real guest.
        }
        if (loading !== false) return undefined;
      }
      return url;
    }, 'Owned native browser did not become ready with an admitted HTTP(S) page');
    const waitFor = async (
      sessionId,
      check,
      message,
      receipt,
      deadline = readinessDeadline(receipt),
    ) => {
      do {
        checkReceipt(receipt);
        sessionGuard(sessionId);
        try {
          const result = check();
          checkReceipt(receipt);
          if (result) return result;
        } catch (error) {
          if (
            error instanceof PageAdmissionError ||
            error instanceof ObservationDeadlineError ||
            (error instanceof ClientGuardError &&
              /identity|occurrence|replaced/.test(error.message))
          ) throw error;
        }
        await receiptSleep(receipt, 25);
        checkReceipt(receipt);
        sessionGuard(sessionId);
      } while (Date.now() < deadline);
      checkReceipt(receipt);
      throw new ClientGuardError(message);
    };
    const track = (element, receipt) => {
      checkReceipt(receipt);
      if (known.has(element)) return known.get(element);
      const state = { installed: false, revision: 0 };
      known.set(element, state);
      const changed = () => {
        state.installed = false;
        state.revision++;
      };
      const { addEventListener } = element;
      for (const event of [
        'dom-ready',
        'did-navigate',
        'did-navigate-in-page',
        'did-start-navigation',
      ]) {
        checkReceipt(receipt);
        addEventListener.call(element, event, changed, { signal: lifetime.signal });
      }
      checkReceipt(receipt);
      return state;
    };
    const reveal = async (item, receipt) => {
      checkReceipt(receipt);
      membership(item);
      const visible = foreground(item.sessionId);
      checkReceipt(receipt);
      if (!visible) return false;
      const root = sessionGuard(item.sessionId);
      const labels = Array.from(root.querySelectorAll('[data-sidebar-right-tab]')).filter(
        (e) =>
          e.dataset.sidebarRightTab === item.tabId &&
          String(e.tagName).toLowerCase() === 'span' &&
          sessionRootFor(e, item.sessionId) === root,
      );
      if (labels.length !== 1) throw new ClientGuardError('Exact owned tab title is unavailable');
      const titleOccurrence = labels[0].dataset.sidebarRightOccurrence;
      if (titleOccurrence !== undefined && titleOccurrence !== item.occurrence) throw new ClientGuardError('Owned browser tab title occurrence changed');
      const control = labels[0].closest('[role="tab"], [data-dockkit-tab]');
      if (
        !control ||
        sessionRootFor(control, item.sessionId) !== root ||
        (control.dataset?.dockkitTab !== undefined && control.dataset.dockkitTab !== item.tabId)
      ) throw new ClientGuardError('Owned tab control identity mismatch');
      const { click } = control;
      if (!foreground(item.sessionId)) return false;
      checkReceipt(receipt);
      click.call(control);
      checkReceipt(receipt);
      if (sidebar.mounted?.getSnapshot?.() === item.sessionId && sidebar.isExpanded?.() === false) {
        const toggle = sidebar.toggleExpanded;
        const stillForeground = foreground(item.sessionId);
        checkReceipt(receipt);
        if (stillForeground) toggle.call(sidebar);
      }
      checkReceipt(receipt);
      await receiptSleep(receipt, 0);
      checkReceipt(receipt);
      membership(item);
      await waitFor(
        item.sessionId,
        () => bodyFor(item),
        'Owned browser tab did not mount',
        receipt,
      );
      checkReceipt(receipt);
      membership(item);
      return true;
    };
    const checkedAddress = (raw) => {
      const value = normalizeAddress(raw);
      if (!value) throw new ClientGuardError('Page address is empty');
      let url;
      try {
        url = new URL(value);
      } catch {
        throw new ClientGuardError('Invalid page address');
      }
      return admittedPageURL(url.href);
    };
    const createOwned = async (sessionId, receipt) => {
      checkReceipt(receipt);
      const root = sessionGuard(sessionId);
      // keepMounted preserves visited bodies only. Never leave a half-created
      // lazy tab in a hidden Session or switch the main column to initialize it.
      if (!foreground(sessionId)) throw unmounted();
      const { openTabIn } = sidebar;
      if (typeof openTabIn !== 'function') throw new ClientGuardError('Official session-bound openTabIn is unavailable');
      const before = new Set(
        inventory()
          .filter((row) => row.sessionId === sessionId)
          .map((row) => row.tabId),
      );
      const visible = foreground(sessionId);
      checkReceipt(receipt);
      if (!visible) throw unmounted();
      // Never put a target in an open-time URL: that starts an untracked load.
      openTabIn.call(sidebar, sessionId, 'browser', { revealIfOpened: false });
      checkReceipt(receipt);
      sessionGuard(sessionId);
      const added = inventory().filter(
        (row) => row.sessionId === sessionId && row.kind === 'browser' && !before.has(row.tabId),
      );
      if (
        added.length !== 1 ||
        typeof added[0].tabId !== 'string' ||
        typeof added[0].contentId !== 'string'
      ) {
        throw new ClientGuardError(
          'Sidebar creation did not produce exactly one identifiable browser tab',
        );
      }
      const item = { sessionId, root, tabId: added[0].tabId, contentId: added[0].contentId };
      owned.set(ownedKey(sessionId, item.tabId), item);
      activeTabIds.set(sessionId, item.tabId);
      await waitFor(sessionId, () => bodyFor(item), 'New owned browser tab did not mount', receipt);
      checkReceipt(receipt);
      membership(item);
      return item;
    };
    const selectOwned = async (command, receipt) => {
      checkReceipt(receipt);
      sessionGuard(command.sessionId);
      const requested = command.params?.tabId ?? command.params?.id;
      const tabId = requested ?? activeTabIds.get(command.sessionId);
      let item = owned.get(ownedKey(command.sessionId, tabId));
      if (requested !== undefined && (!item || item.sessionId !== command.sessionId)) throw new ClientGuardError('Requested browser tab is not owned by this driver and session');
      if (item) {
        if (item.sessionId !== command.sessionId) throw new ClientGuardError('Owned browser tab does not match the command session');
        membership(item);
        return item;
      }
      if (command.method === 'tabClose' || command.method === 'tabActivate') throw new ClientGuardError('There is no owned browser tab to close or activate');
      if (command.method === 'navigate') checkedAddress(command.params?.url);
      item = await createOwned(command.sessionId, receipt);
      checkReceipt(receipt);
      membership(item);
      return item;
    };
    const describeGuest = (item, receipt, statusOnly = false) => {
      checkReceipt(receipt);
      membership(item);
      bodyFor(item);
      const background = !foreground(item.sessionId);
      const selected = uiSession?.adapter?.current?.getSnapshot?.()?.key;
      const panel = layout?.panelInfo?.getSnapshot?.();
      const mounted = sidebar?.mounted?.getSnapshot?.();
      let backgroundReason = 'foreground';
      if (background) {
        if (panel?.activePanelId !== undefined && panel.activePanelId !== null) {
          backgroundReason = 'global-panel';
        } else if (
          (validSession(selected) && selected !== item.sessionId) ||
          (validSession(mounted) && mounted !== item.sessionId)
        ) {
          backgroundReason = 'other-conversation';
        } else {
          backgroundReason = 'sidebar-transition';
        }
      }
      const metadata = { id: item.tabId, sessionId: item.sessionId, background, backgroundReason };
      let view;
      try {
        view = viewFor(item);
      } catch (error) {
        if (
          !(error instanceof ClientGuardError) ||
          !error.message.startsWith('Owned native webview is unavailable')
        ) throw error;
        return {
          ...metadata,
          url: '',
          title: '',
          canGoBack: false,
          canGoForward: false,
          loading: false,
        };
      }
      checkReceipt(receipt);
      if (statusOnly) anchorPageObservation(item, view, receipt);
      const url = bootstrapPageURL(item, view, receipt);
      if (url === undefined || initialBlankURL(url)) {
        return {
          ...metadata,
          url: '',
          title: '',
          canGoBack: false,
          canGoForward: false,
          loading: true,
        };
      }
      guardView(item, view, undefined, receipt);
      return {
        ...metadata,
        url: statusOnly ? new URL(url).origin : currentPageURL(view, receipt),
        title: statusOnly ? '' : readNative(receipt, view, 'getTitle'),
        canGoBack: readNative(receipt, view, 'canGoBack'),
        canGoForward: readNative(receipt, view, 'canGoForward'),
        loading: readNative(receipt, view, 'isLoading'),
      };
    };
    const ensureInstalled = async (item, element, receipt) => {
      checkReceipt(receipt);
      const state = track(element, receipt);
      const { revision } = state;
      guardView(item, element, revision, receipt);
      if (!source) {
        const loaded = await observeNative(receipt, 'source', () => loadSource());
        checkReceipt(receipt);
        guardView(item, element, revision, receipt);
        source = loaded;
      }
      if (!source || source.length > 1024 * 1024) throw new ClientGuardError('Browser command surface is unavailable or too large');
      if (!state.installed) {
        const execute = element.executeJavaScript;
        guardView(item, element, revision, receipt);
        await observeNative(receipt, 'injection', () => {
          checkReceipt(receipt);
          return execute.call(element, source, false);
        });
        checkReceipt(receipt);
        guardView(item, element, revision, receipt);
        state.installed = true;
      }
      checkReceipt(receipt);
      guardView(item, element, revision, receipt);
      return revision;
    };
    const admitNavigation = async (item, element, url, receipt) => {
      // Legacy fixture/bridge compatibility is execution-only, never a recovery
      // proof. The production runtime always declares beginNavigation.
      if (typeof bridge.beginNavigation !== 'function') return undefined;
      checkReceipt(receipt);
      guardViewIdentity(item, element, receipt);
      const knownState = track(element, receipt);
      const { revision } = knownState;
      const nativeURL = bootstrapPageURL(item, element, receipt);
      const guard = () => {
        checkReceipt(receipt);
        guardViewIdentity(item, element, receipt);
        if (known.get(element) !== knownState || knownState.revision !== revision) throw new ClientGuardError('Navigation admission guest or document changed');
        const observed = bootstrapPageURL(item, element, receipt);
        if (
          known.get(element) !== knownState ||
          knownState.revision !== revision ||
          observed !== nativeURL
        ) throw new ClientGuardError('Navigation admission guest or document changed');
        checkReceipt(receipt);
      };
      guard();
      const payload = Object.freeze({
        panelId: receipt.worker.panelId,
        sessionId: item.sessionId,
        id: receipt.commandId,
        generationId: receipt.generationId,
        policyVersion: NAVIGATION_POLICY,
        origin: new URL(url).origin,
        tabId: item.tabId,
        ...(receipt.statusContinuation && pageObservationAnchors.get(receipt)
          ? { statusContinuation: STATUS_CONTINUATION_POLICY } : {}),
      });
      // Transport settlement is not loadURL settlement. A separate private state
      // below is the sole authority for that exact invocation.
      const admitted = await observeNative(receipt, 'navigation', () => {
        guard();
        return bridge.beginNavigation(payload);
      });
      guard();
      const keys = [...Object.keys(payload), 'ok', 'deadlineAt'];
      const copy = {};
      if (
        !admitted ||
        typeof admitted !== 'object' ||
        Array.isArray(admitted) ||
        Reflect.ownKeys(admitted).length !== keys.length ||
        Reflect.ownKeys(admitted).some((key) => !keys.includes(key))
      ) throw new ClientGuardError('Invalid navigation admission response');
      for (const key of keys) {
        const property = Object.getOwnPropertyDescriptor(admitted, key);
        if (!property?.enumerable || !Object.hasOwn(property, 'value')) throw new ClientGuardError('Invalid navigation admission response');
        copy[key] = property.value;
      }
      if (
        copy.ok !== true ||
        Object.keys(payload).some((key) => copy[key] !== payload[key]) ||
        !Number.isSafeInteger(copy.deadlineAt) ||
        copy.deadlineAt !== receipt.originalDeadlineAt
      ) throw new ClientGuardError('Invalid navigation admission response');
      guard();
      const proof = Object.freeze({
        receipt,
        worker: receipt.worker,
        generationId: receipt.generationId,
        commandId: receipt.commandId,
        policyVersion: NAVIGATION_POLICY,
        item,
        element,
        root: item.root,
        knownState,
        contentId: item.contentId,
        occurrence: item.occurrence,
        tabId: item.tabId,
        origin: payload.origin,
        statusContinuation: payload.statusContinuation === STATUS_CONTINUATION_POLICY,
        deadlineAt: receipt.deadlineAt,
        originalDeadlineAt: receipt.originalDeadlineAt,
      });
      const cap = Object.freeze({
        proof,
        state: { invoked: false, pending: false, settled: false, fulfilled: false },
        guard,
      });
      navigationCapsules.set(receipt, cap);
      return cap;
    };
    // This is a NEW read-only sample of the current native document, not proof
    // that the old load finished, not a late result, and not NAV continuation.
    const observeColdPage = (pending, receipt, requested) => {
      const { item, body, occurrence, origin } = pending;
      const waiting = () => coldStatus(item, 'navigation_pending');
      if (requested !== undefined && requested !== item.tabId) return waiting();
      const identity = () => {
        checkReceipt(receipt);
        if (coldSubmissions.get(item.sessionId) !== pending || activeTabIds.get(item.sessionId) !== item.tabId ||
            item.occurrence !== occurrence || bodyFor(item) !== body) throw new ClientGuardError('Cold navigation tab body or occurrence changed');
        return viewFor(item, true);
      };
      try {
        const element = identity();
        if (!element || (pending.element && pending.element !== element)) return waiting();
        pending.element ??= element; // Never adopt a second guest for this observation.
        const native = (method) => {
          if (identity() !== element) throw new ClientGuardError('Cold navigation guest replaced');
          const invoke = element[method];
          if (typeof invoke !== 'function' || identity() !== element) throw new ClientGuardError('Cold navigation guest replaced or API unavailable');
          const value = Reflect.apply(invoke, element, []);
          if (identity() !== element) throw new ClientGuardError('Cold navigation guest replaced');
          return value;
        };
        const checkedURL = () => {
          const value = native('getURL');
          if (typeof value !== 'string') throw new ClientGuardError('Cold navigation has no native URL');
          return admittedPageURL(value);
        };
        const guestId = native('getWebContentsId');
        if (!Number.isSafeInteger(guestId) || guestId <= 0 || (pending.guestId && pending.guestId !== guestId)) return waiting();
        pending.guestId ??= guestId;
        const url = checkedURL();
        if (new URL(url).origin !== origin || native('isLoading') !== false ||
            checkedURL() !== url || native('isLoading') !== false ||
            native('getWebContentsId') !== guestId) return waiting();
        checkReceipt(receipt);
        item.hasNavigated = true;
        coldSubmissions.delete(item.sessionId);
        // A freshly observed same-origin document may now receive new explicit
        // commands. The first command's acknowledged result remains unchanged.
        return { sessionId: item.sessionId, tabId: item.tabId, url: origin, title: '', loading: false };
      } catch {
        // A stop/expired Host receipt must still take the old fail-closed path.
        checkReceipt(receipt);
        return waiting();
      }
    };
    const navigate = async (item, raw, receipt) => {
      checkReceipt(receipt);
      const url = checkedAddress(raw);
      await reveal(item, receipt);
      checkReceipt(receipt);
      membership(item);
      const body = bodyFor(item);
      const element = viewFor(item, true);
      checkReceipt(receipt);
      if (!element) {
        if (!foreground(item.sessionId) || item.firstGuest || item.hasNavigated === true) throw unmounted();
        const addressControls = () => {
          const forms = Array.from(body.querySelectorAll('form')).filter(
            (form) => form.querySelectorAll('input').length === 1,
          );
          if (forms.length !== 1) throw new ClientGuardError('Official browser address form is unavailable');
          const form = forms[0];
          const input = form.querySelector('input');
          if (!input || form.isConnected === false || input.isConnected === false ||
              ('form' in input && input.form !== form) ||
              (typeof form.closest === 'function' && form.closest('[data-sidebar-right-tab]') !== body)) {
            throw new ClientGuardError('Official browser address form identity changed');
          }
          return { form, input };
        };
        const { form, input } = addressControls();
        const setter = Object.getOwnPropertyDescriptor(
          globalThis.HTMLInputElement?.prototype ?? {},
          'value',
        )?.set;
        const submit = form.requestSubmit;
        const { dispatchEvent } = input;
        if (!setter || typeof submit !== 'function' || typeof dispatchEvent !== 'function') throw new ClientGuardError('Official browser address input API is unavailable');
        checkReceipt(receipt);
        setter.call(input, url);
        checkReceipt(receipt);
        dispatchEvent.call(input, new Event('input', { bubbles: true }));
        await receiptSleep(receipt, 0);
        checkReceipt(receipt);
        if (bodyFor(item) !== body || !foreground(item.sessionId)) throw new ClientGuardError('Owned browser address form no longer has its original foreground and body');
        const latest = addressControls();
        if (latest.form !== form || latest.input !== input || input.value !== url || viewFor(item, true) !== undefined) throw new ClientGuardError('Owned browser address form or guest changed before submit');
        const target = new URL(url);
        const pending = { item, body, occurrence: item.occurrence, origin: target.origin, element: undefined, guestId: undefined };
        checkReceipt(receipt);
        if (coldSubmissions.has(item.sessionId)) throw new ClientGuardError('Cold navigation is already awaiting observation');
        coldSubmissions.set(item.sessionId, pending);
        coldSubmitReceipts.add(receipt);
        try {
          submit.call(form);
          checkReceipt(receipt);
          if (bodyFor(item) !== body || item.occurrence !== pending.occurrence) throw new ClientGuardError('Owned browser address form was replaced during submit');
          checkReceipt(receipt);
          activeTabIds.set(item.sessionId, item.tabId);
        } catch (error) {
          // A throwing or late submit can still have issued the navigation.
          quarantine(receipt);
          throw error;
        }
        // Terminate this command on the known submission, not on a page load or
        // renderer event. A lost/late settlement still follows the old quarantine.
        return coldStatus(item, 'navigation_submitted');
      } else {
        // Only an exact existing-guest loadURL call can mint a NAV continuation.
        await waitForNavigationPage(item, body, element, receipt, true, readinessDeadline(receipt));
        anchorPageObservation(item, element, receipt);
        const guard = () => {
          checkReceipt(receipt);
          if (bodyFor(item) !== body) throw new ClientGuardError('Owned browser tab body was replaced during navigation');
          guardViewIdentity(item, element, receipt);
        };
        guard();
        const { loadURL } = element;
        if (typeof loadURL !== 'function') throw new ClientGuardError('Native browser navigation API is unavailable');
        const cap =
          typeof bridge.beginNavigation === 'function'
            ? await admitNavigation(item, element, url, receipt)
            : undefined;
        await observeNative(receipt, 'navigation', () => {
          guard();
          if (cap) {
            cap.guard();
            if (
              navigationCapsules.get(receipt) !== cap ||
              known.get(element) !== cap.proof.knownState ||
              item.root !== cap.proof.root ||
              item.contentId !== cap.proof.contentId ||
              item.occurrence !== cap.proof.occurrence
            ) throw new ClientGuardError('Navigation invocation proof changed');
          }
          const state = cap?.state;
          if (cap?.proof.statusContinuation) {
            const anchor = pageObservationAnchors.get(receipt);
            if (!anchor || nativeObservationCall(anchor, guard, 'getWebContentsId') !== anchor.guestId) throw unmounted();
            cap.guard();
          }
          if (state) {
            state.invoked = true;
            state.pending = true;
            state.settled = false;
          }
          const settled = () => {
            if (state) {
              state.pending = false;
              state.settled = true;
            }
          };
          try {
            return Promise.resolve(loadURL.call(element, url)).then(
              (value) => {
                if (state) state.fulfilled = true;
                settled();
                return value;
              },
              (error) => {
                settled();
                throw nativeNavigationFailure(error);
              },
            );
          } catch (error) {
            settled();
            throw nativeNavigationFailure(error);
          }
        });
      }
      await waitForNavigationPage(item, body, element, receipt, false, navigationDeadline(receipt));
      checkReceipt(receipt);
      if (bodyFor(item) !== body) throw new ClientGuardError('Owned browser tab body was replaced during navigation');
      guardView(item, element, undefined, receipt);
      const result = describeGuest(item, receipt);
      if (!result.url || result.loading !== false) throw new ClientGuardError('Owned native browser readiness changed before settlement');
      item.hasNavigated = true;
      return result;
    };
    /** Only fixed stage/type labels escape; never native/page exception messages or arbitrary error names. */
    const captureFailure = (stage, error) => {
      if (error instanceof ClientGuardError) return error;
      let category = 'Error';
      try {
        const name = typeof error === 'string' ? error : error?.name;
        if (
          [
            'Error',
            'TypeError',
            'RangeError',
            'ReferenceError',
            'SyntaxError',
            'URIError',
            'EvalError',
            'TimeoutError',
            'AbortError',
          ].includes(name)
        ) category = name;
      } catch {
        // Keep the fixed default if an error cannot be safely classified.
      }
      return new ClientGuardError(`Native viewport capture failed at ${stage} (${category})`);
    };
    const nativeCapture = async (element, capturePage, receipt) => {
      checkReceipt(receipt);
      const budget = Math.max(0, Math.min(8000, Number.isFinite(waitLimitMs) ? waitLimitMs : 0));
      if (budget === 0) throw captureFailure('native-capture', 'TimeoutError');
      try {
        // Reuse the receipt observer: cap expiry is UNKNOWN while native is
        // pending, and a late image/rejection can update only settled evidence.
        return await observeNative(
          receipt,
          'execution',
          () => {
            checkReceipt(receipt);
            return capturePage.call(element);
          },
          budget,
          () => captureFailure('native-capture', 'TimeoutError'),
        );
      } catch (error) {
        throw captureFailure('native-capture', error);
      }
    };
    /** Logical presentation checks, not compositor/GPU readiness or a frame
     * token. No hook calls, guessed data-visible, title lookup or guest script.
     * Reads are bracketed by private identity checks; native getters/calls are
     * additionally fenced by complete inventory/root/visibility/URL checks.
     */
    const captureGuard = (sessionId, tabId, { receipt, requestSignal } = {}) => {
      const worker = workers.get(sessionId);
      const item = owned.get(ownedKey(sessionId, tabId ?? activeTabIds.get(sessionId)));
      const deny = (code, gate) => {
        const error = new ClientGuardError(`Native viewport capture not executed (${code})`);
        error.captureCode = code;
        if (gate !== undefined) captureVisibilityFailures.set(error, gate);
        throw error;
      };
      if (!worker || !item || item.sessionId !== sessionId || item.occurrence === undefined) deny('CAPTURE_UNAVAILABLE');
      const { root } = worker;
      const { contentId } = item;
      const { occurrence } = item;
      const { generationId } = worker;
      const { panelId } = worker;
      let body;
      let element;
      let knownState;
      let revision;
      let nativeURL;
      let nativeId;
      let marker;
      let lastDocumentVisibility = 'unknown';
      const local = () => {
        if (stopped || lifetime.signal.aborted) deny('DRIVER_STOPPED');
        if (requestSignal?.aborted) deny('ABORTED');
        if (globalThis.dshDesktop?.protocolVersion !== 1 || !globalThis.dshDesktop.browser) deny('NATIVE_UNAVAILABLE');
        if (
          workers.get(sessionId) !== worker ||
          worker.retired ||
          worker.root !== root ||
          worker.panelId !== panelId ||
          worker.generationId !== generationId ||
          owned.get(ownedKey(sessionId, item.tabId)) !== item ||
          item.root !== root ||
          item.contentId !== contentId ||
          item.occurrence !== occurrence
        ) deny('PROOF_UNAVAILABLE');
        if (worker.quarantined) deny('OUTCOME_UNKNOWN');
        if (coldSubmissions.has(sessionId)) deny('CAPTURE_UNAVAILABLE');
        if (receipt) {
          if (receipt.worker !== worker || receipt.generationId !== generationId) deny('PROOF_UNAVAILABLE');
          checkReceipt(receipt);
        }
        if (knownState && (known.get(element) !== knownState || knownState.revision !== revision)) deny('PROOF_UNAVAILABLE');
        if (captureOccupied() && (marker === undefined || markerPending() !== marker)) deny('CAPTURE_PENDING');
      };
      const read = (invoke) => {
        local();
        const value = invoke();
        local();
        return value;
      };
      const property = (object, key) => {
        if (!object) deny('CAPTURE_UNAVAILABLE');
        return read(() => object[key]);
      };
      const call = (object, key, ...args) => {
        const invoke = property(object, key);
        if (typeof invoke !== 'function') deny('CAPTURE_UNAVAILABLE');
        return read(() => Reflect.apply(invoke, object, args));
      };
      const array = (value) => {
        const result = read(() => Array.from(value ?? []));
        if (result.length > 8192) deny('PROOF_UNAVAILABLE');
        return result;
      };
      const data = (object, key) => property(property(object, 'dataset'), key);
      const rootFor = (node) => {
        let found = call(node, 'closest', '[data-sidebar-right-session]');
        const seen = new Set();
        while (found) {
          if (
            seen.has(found) ||
            seen.size >= 128 ||
            data(found, 'sidebarRightSession') !== sessionId
          ) deny('PROOF_UNAVAILABLE');
          seen.add(found);
          const parent = property(found, 'parentElement');
          const ancestor = parent ? call(parent, 'closest', '[data-sidebar-right-session]') : null;
          if (!ancestor) return found;
          found = ancestor;
        }
        deny('PROOF_UNAVAILABLE');
      };
      const roots = () =>
        array(call(doc, 'querySelectorAll', '[data-sidebar-right-session]')).filter(
          (node) => data(node, 'sidebarRightSession') === sessionId,
        );
      const presentation = () => {
        if (call(property(sidebar, 'mounted'), 'getSnapshot') !== sessionId) deny('CAPTURE_NOT_VISIBLE', 'SID_NOT_MOUNTED');
        if (property(call(sidebar, 'active'), 'id') !== item.tabId) deny('CAPTURE_NOT_VISIBLE', 'TAB_NOT_ACTIVE');
        if (call(sidebar, 'isExpanded') !== true) deny('CAPTURE_NOT_VISIBLE', 'SIDEBAR_COLLAPSED');
        if (property(call(property(layout, 'panelInfo'), 'getSnapshot'), 'activePanelId') !== null) deny('CAPTURE_NOT_VISIBLE', 'GLOBAL_PANEL_OPEN');
        if (
          property(
            call(property(property(uiSession, 'adapter'), 'current'), 'getSnapshot'),
            'key',
          ) !== sessionId
        ) deny('CAPTURE_NOT_VISIBLE', 'SID_NOT_CURRENT');
        // OS/document foreground is not native pixel availability. Observe only;
        // surrounding private identity checks still fence a reentrant getter.
        lastDocumentVisibility = read(() => {
          try {
            const value = doc.visibilityState;
            return value === 'visible' || value === 'hidden' ? value : 'unknown';
          } catch {
            return 'unknown';
          }
        });
        const win = property(doc, 'defaultView');
        const styleGetter = property(win, 'getComputedStyle');
        if (typeof styleGetter !== 'function') deny('CAPTURE_UNAVAILABLE');
        const viewport = property(doc, 'documentElement');
        const width = property(viewport, 'clientWidth');
        const height = property(viewport, 'clientHeight');
        if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) deny('CAPTURE_NOT_VISIBLE', 'INVALID_VIEWPORT');
        const seen = new Set();
        let node = element;
        let sawBody = false;
        let sawRoot = false;
        while (node) {
          if (seen.has(node) || seen.size >= 256) deny('PROOF_UNAVAILABLE');
          seen.add(node);
          if (node === body) sawBody = true;
          if (node === root) sawRoot = true;
          if (property(node, 'isConnected') !== true) deny('CAPTURE_NOT_VISIBLE', 'ANCESTOR_DETACHED');
          if (property(node, 'hidden') === true) deny('CAPTURE_NOT_VISIBLE', 'ANCESTOR_HIDDEN');
          if (call(node, 'getAttribute', 'aria-hidden') === 'true') deny('CAPTURE_NOT_VISIBLE', 'ANCESTOR_ARIA_HIDDEN');
          const ancestor = node;
          const style = read(() => Reflect.apply(styleGetter, win, [ancestor]));
          const display = property(style, 'display');
          const visibility = property(style, 'visibility');
          if (display === 'none') deny('CAPTURE_NOT_VISIBLE', 'ANCESTOR_DISPLAY_NONE');
          if (visibility === 'hidden' || visibility === 'collapse') deny('CAPTURE_NOT_VISIBLE', 'ANCESTOR_VISIBILITY_HIDDEN');
          node = property(node, 'parentElement');
        }
        if (!sawBody || !sawRoot) deny('PROOF_UNAVAILABLE');
        for (const box of [root, body, element]) {
          // DSH SessionView is display:contents: it owns no principal box.
          // Keep every ancestor/identity check and require the actual native
          // guest's visible viewport; only boxless host wrappers skip this box.
          if (
            box !== element &&
            property(
              read(() => Reflect.apply(styleGetter, win, [box])),
              'display',
            ) === 'contents'
          ) continue;
          const rect = call(box, 'getBoundingClientRect');
          const left = property(rect, 'left');
          const top = property(rect, 'top');
          const right = property(rect, 'right');
          const bottom = property(rect, 'bottom');
          const w = property(rect, 'width');
          const h = property(rect, 'height');
          if (
            ![left, top, right, bottom, w, h].every(Number.isFinite) ||
            w <= 0 ||
            h <= 0 ||
            right <= 0 ||
            bottom <= 0 ||
            left >= width ||
            top >= height
          ) {
            let gate = 'NATIVE_BOX';
            if (box === root) gate = 'ROOT_BOX';
            else if (box === body) gate = 'BODY_BOX';
            deny('CAPTURE_NOT_VISIBLE', gate);
          }
        }
      };
      const metadata = () => {
        local();
        const markers = roots();
        if (
          !markers.length ||
          new Set(markers).size !== markers.length ||
          markers.some((node) => property(node, 'isConnected') !== true || rootFor(node) !== root)
        ) deny('PROOF_UNAVAILABLE');
        const rows = call(property(sidebar, 'openTabs'), 'getSnapshot');
        if (!Array.isArray(rows)) deny('PROOF_UNAVAILABLE');
        const matches = array(rows).filter(
          (row) =>
            property(row, 'sessionId') === sessionId && property(row, 'tabId') === item.tabId,
        );
        if (
          matches.length !== 1 ||
          property(matches[0], 'kind') !== 'browser' ||
          property(matches[0], 'contentId') !== contentId
        ) deny('PROOF_UNAVAILABLE');
        const bodies = array(call(root, 'querySelectorAll', '[data-sidebar-right-tab]')).filter(
          (node) =>
            data(node, 'sidebarRightTab') === item.tabId &&
            String(property(node, 'tagName')).toLowerCase() === 'div' &&
            rootFor(node) === root,
        );
        if (
          bodies.length !== 1 ||
          data(bodies[0], 'sidebarRightOccurrence') !== occurrence ||
          (body && body !== bodies[0])
        ) deny('PROOF_UNAVAILABLE');
        body ??= bodies[0];
        const views = array(call(body, 'querySelectorAll', GUEST_SELECTOR)).filter(
          (node) =>
            property(node, 'isConnected') === true &&
            call(node, 'closest', '[data-sidebar-right-tab]') === body &&
            rootFor(node) === root,
        );
        if (
          views.length !== 1 ||
          (element && element !== views[0]) ||
          (item.firstGuest && item.firstGuest !== views[0])
        ) deny('CAPTURE_UNAVAILABLE');
        element ??= views[0];
        presentation();
        const current = roots();
        if (
          current.length !== markers.length ||
          current.some((node, index) => node !== markers[index])
        ) deny('PROOF_UNAVAILABLE');
        local();
      };
      const nativeRead = (method) => {
        metadata();
        const invoke = property(element, method);
        metadata();
        if (typeof invoke !== 'function') deny('CAPTURE_UNAVAILABLE');
        const value = read(() => Reflect.apply(invoke, element, []));
        metadata();
        return value;
      };
      const check = () => {
        metadata();
        const url = nativeRead('getURL');
        if (typeof url !== 'string' || admittedPageURL(url) !== nativeURL) deny('PROOF_UNAVAILABLE');
        const id = nativeRead('getWebContentsId');
        if (id !== nativeId) deny('PROOF_UNAVAILABLE');
        metadata();
      };
      metadata();
      knownState = known.get(element);
      if (!knownState) {
        knownState = { installed: false, revision: 0 };
        revision = 0;
        known.set(element, knownState);
        const changed = () => {
          knownState.installed = false;
          knownState.revision++;
        };
        // Observe same-URL navigation before the first native URL/ID read.
        // Installing only after getURL would miss a synchronous navigation at
        // precisely that getter boundary. No page script or UI is installed.
        metadata();
        const add = property(element, 'addEventListener');
        metadata();
        if (typeof add !== 'function') deny('CAPTURE_UNAVAILABLE');
        for (const event of [
          'dom-ready',
          'did-navigate',
          'did-navigate-in-page',
          'did-start-navigation',
        ]) {
          metadata();
          const targetElement = element;
          read(() =>
            Reflect.apply(add, targetElement, [event, changed, { signal: lifetime.signal }]));
          metadata();
        }
      } else revision = knownState.revision;
      nativeURL = admittedPageURL(nativeRead('getURL'));
      nativeId = nativeRead('getWebContentsId');
      if (!Number.isSafeInteger(nativeId) || nativeId <= 0) deny('CAPTURE_UNAVAILABLE');
      check();
      const getter = (object, key) => {
        check();
        const value = read(() => object[key]);
        check();
        return value;
      };
      const invoke = (object, method, ...args) => {
        const fn = getter(object, method);
        if (typeof fn !== 'function') deny('CAPTURE_UNAVAILABLE');
        check();
        const value = read(() => Reflect.apply(fn, object, args));
        check();
        return value;
      };
      return {
        worker,
        item,
        element,
        check,
        getter,
        invoke,
        nativeURL,
        origin: new URL(nativeURL).origin,
        panelId,
        generationId,
        setMarker: (value) => {
          marker = value;
        },
        documentVisibility: () => lastDocumentVisibility,
      };
    };
    const inspectCaptureFor = (sessionId, input, requestSignal) => {
      try {
        const worker = workers.get(sessionId);
        if (!worker || worker.panelId !== input.panelId) return { ok: false, code: 'PROOF_UNAVAILABLE' };
        if (worker.executing || (operations.get(sessionId) ?? 0) > 0) return { ok: false, code: 'DRIVER_BUSY' };
        const target = captureGuard(sessionId, input.tabId, { requestSignal });
        target.check();
        const answer = {
          ok: true,
          sessionId,
          panelId: target.panelId,
          generationId: target.generationId,
          readonlyPolicyVersion: 'readonly-continuation-v1',
          capturePolicyVersion: CAPTURE_POLICY,
          tabId: target.item.tabId,
          origin: target.origin,
          ready: true,
          visible: true,
        };
        // Pure Inspect never cancels or nudges transport. Host.call already
        // wakes the existing poll; abort propagation is not a delivery fence.
        target.check();
        if (worker.executing || (operations.get(sessionId) ?? 0) > 0) return { ok: false, code: 'DRIVER_BUSY' };
        return answer;
      } catch (error) {
        const gate = captureVisibilityFailures.get(error);
        const code = error?.captureCode;
        if (gate !== undefined) return { ok: false, code: CAPTURE_VISIBILITY_PREFIX + gate };
        if (typeof code === 'string' && code.startsWith(CAPTURE_VISIBILITY_PREFIX)) {
          return { ok: false, code: 'CAPTURE_UNAVAILABLE' };
        }
        return { ok: false, code: code ?? 'CAPTURE_UNAVAILABLE' };
      }
    };
    const reportCaptureSettled = (cap) => {
      if (!cap.validated || !cap.nativeSettled || cap.metadataStarted) return;
      cap.metadataStarted = true;
      const payload = Object.freeze({ ...cap.payload, token: cap.token });
      // Idempotent metadata only. No native retry, page getter or worker access.
      (async () => {
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            const ack = await bridge.captureSettled(payload);
            if (ack?.ok === true && ack.recorded === true && Reflect.ownKeys(ack).length === 2) return;
          } catch {
            // Keep the existing bounded retry for authenticated metadata only.
          }
        }
      })();
    };
    const finishCaptureNative = (cap) => {
      cap.nativeSettled = true;
      cap.receipt.nativePending = false;
      cap.receipt.nativeSettled = true;
      releaseCaptureMarker(cap.marker);
      reportCaptureSettled(cap);
    };
    const admitPureCapture = (cap, target) =>
      new Promise((resolve) => {
        const deadlineAt = Math.min(cap.receipt.deadlineAt, Date.now() + 2500);
        let observing = true;
        let handle;
        const finish = (value) => {
          if (!observing) return;
          observing = false;
          clearTimeout(handle);
          lifetime.signal.removeEventListener('abort', cancel);
          resolve(value);
        };
        const notInvoked = (code) => {
          const value = proveCaptureNotInvoked(cap, code);
          finish(value);
          return value;
        };
        const cancel = () => notInvoked('ABORTED');
        // Admission is metadata, not native execution. Missing/ambiguous ACKs
        // retain the capture marker, but cannot turn a proven zero-effect command
        // into a generic FIFO quarantine. No new Native budget is created here.
        handle = setTimeout(
          () => notInvoked('CAPTURE_UNAVAILABLE'),
          Math.max(0, deadlineAt - Date.now()),
        );
        lifetime.signal.addEventListener('abort', cancel, { once: true });
        const attempt = async () => {
          for (let count = 0; count < 2; count++) {
            if (
              !observing ||
              cap.revoked ||
              stopped ||
              lifetime.signal.aborted ||
              Date.now() >= deadlineAt
            ) {
              notInvoked(lifetime.signal.aborted ? 'ABORTED' : 'CAPTURE_UNAVAILABLE');
              return;
            }
            let answer;
            try {
              answer = await bridge.beginCapture(cap.payload);
            } catch {
              if (count === 0 && observing && !cap.revoked && Date.now() < deadlineAt) continue;
              return;
            }
            const ack = captureAck(answer, cap.payload, cap.receipt.originalDeadlineAt);
            if (!ack) {
              // Only an exact explicit refusal establishes Host did not admit.
              // No ACK/malformed ACK does not release the conservative marker.
              if (captureRefused(answer)) {
                releaseCaptureMarker(cap.marker);
                notInvoked(Object.getOwnPropertyDescriptor(answer, 'code').value);
                return;
              }
              if (count === 0 && observing && !cap.revoked && Date.now() < deadlineAt) continue;
              return;
            }
            cap.validated = true;
            cap.token = ack.token;
            if (
              !observing ||
              cap.revoked ||
              stopped ||
              lifetime.signal.aborted ||
              Date.now() >= deadlineAt
            ) {
              // Late ACK: captured capsule + authenticated metadata only. Do not
              // look up a current worker, page, URL/title, or any NativeImage.
              notInvoked(lifetime.signal.aborted ? 'ABORTED' : 'CAPTURE_UNAVAILABLE');
              finishCaptureNative(cap);
              return;
            }
            try {
              target.check();
              finish(ack);
            } catch (error) {
              notInvoked(error?.captureCode);
              finishCaptureNative(cap);
            }
            return;
          }
        };
        // A malformed object must not leak an unhandled rejection. The bounded
        // metadata observer still produces the private no-invoke terminal DTO.
        attempt().catch(() => {});
      });
    const observePureCapture = (cap, target, capturePage) =>
      new Promise((resolve, reject) => {
        const { receipt } = cap;
        const deadlineAt = Math.min(
          receipt.deadlineAt,
          Date.now() + Math.max(0, Math.min(8000, Number.isFinite(waitLimitMs) ? waitLimitMs : 0)),
        );
        cap.exportDeadlineAt = deadlineAt;
        let observing = true;
        let handle;
        const finish = (ok, value) => {
          if (!observing) return;
          observing = false;
          clearTimeout(handle);
          lifetime.signal.removeEventListener('abort', cancel);
          if (ok) resolve(value);
          else reject(value);
        };
        const expired = () => {
          revokeCapture(cap);
          finish(false, unknownOutcome());
        };
        const cancel = () => {
          revokeCapture(cap);
          finish(
            false,
            new ClientGuardError('Browser driver stopped; native capture outcome UNKNOWN'),
          );
        };
        lifetime.signal.addEventListener('abort', cancel, { once: true });
        handle = setTimeout(expired, Math.max(0, deadlineAt - Date.now()));
        const settled = (ok, value) => {
          // Do not even inspect the late NativeImage/error. Only the captured
          // original capsule receives evidence; no current receipt/root lookup.
          finishCaptureNative(cap);
          if (!observing) return;
          if (cap.revoked || stopped || lifetime.signal.aborted || Date.now() >= deadlineAt) {
            expired();
            return;
          }
          finish(ok, value);
        };
        try {
          target.check();
          if (Date.now() >= deadlineAt) {
            finishCaptureNative(cap);
            expired();
            return;
          }
          receipt.phase = 'execution';
          receipt.nativeStage = 'execution';
          receipt.nativePending = true;
          receipt.nativeSettled = false;
          cap.nativeInvoked = true;
          // Same-command observation at the actual raw native invoke boundary,
          // not a preflight/readiness proof or an admission/cleanup condition.
          receipt.captureDocumentVisibility = target.documentVisibility();
          // Raw official webview method, no options, cancellation or fallback.
          Promise.resolve(Reflect.apply(capturePage, target.element, [])).then(
            (value) => settled(true, value),
            (error) => settled(false, error),
          );
        } catch (error) {
          settled(false, error);
        }
      });
    const pureCapture = async (command, receipt) => {
      const params = command.params ?? {};
      if (
        params.ref !== undefined ||
        params.selector !== undefined ||
        (params.scale !== undefined && params.scale !== 1)
      ) throw new ClientGuardError('Native capture accepts only an original-scale viewport');
      if (!Number.isSafeInteger(receipt.originalDeadlineAt)) throw new ClientGuardError('Native capture requires the original Host deadline');
      const target = captureGuard(command.sessionId, params.tabId, { receipt });
      const capturePage = target.getter(target.element, 'capturePage');
      if (
        typeof capturePage !== 'function' ||
        typeof bridge.beginCapture !== 'function' ||
        typeof bridge.captureSettled !== 'function'
      ) throw new ClientGuardError('Native capture capability is unavailable');
      target.check();
      if (captureOccupied()) throw new ClientGuardError('Native capture is already pending');
      const marker = Object.freeze({});
      const payload = Object.freeze({
        panelId: target.panelId,
        sessionId: command.sessionId,
        id: command.id,
        generationId: target.generationId,
        policyVersion: CAPTURE_POLICY,
        origin: target.origin,
        tabId: target.item.tabId,
      });
      const cap = {
        receipt,
        marker,
        payload,
        validated: false,
        detached: false,
        revoked: false,
        nativeInvoked: false,
        nativeSettled: false,
        metadataStarted: false,
      };
      if (!reserveCaptureMarker(marker)) throw new ClientGuardError('Native capture is already pending');
      captureCapsules.set(receipt, cap);
      target.setMarker(marker);
      const admission = await admitPureCapture(cap, target);
      if (captureNoInvokeResult(receipt, admission)) return admission;
      const guard = () => {
        if (
          cap.revoked ||
          stopped ||
          lifetime.signal.aborted ||
          Date.now() >= (cap.exportDeadlineAt ?? receipt.deadlineAt)
        ) {
          revokeCapture(cap);
          throw unknownOutcome();
        }
        target.check();
      };
      let image;
      try {
        guard();
        image = await observePureCapture(cap, target, capturePage);
        guard();
      } catch (error) {
        if (!cap.nativeInvoked) {
          const value = proveCaptureNotInvoked(cap, error?.captureCode);
          if (!cap.nativeSettled) finishCaptureNative(cap);
          return value;
        }
        throw captureFailure('native-capture', error);
      }
      // Only timely native-returned images are read. Each getter/call and each
      // conversion boundary revalidates the exact guest and current visibility.
      // Negative diagnostics only: local assignments add no native reads/calls.
      // GuardErrors remain the original errors; all other exception text stays private.
      let stage = 'V18_DATAURL_GETTER';
      try {
        const get = (key) => {
          stage = key === 'toDataURL' ? 'V18_DATAURL_GETTER' : 'V18_SIZE_GETTER';
          guard();
          const value = target.getter(image, key);
          guard();
          return value;
        };
        const invoke = (key) => {
          const fn = get(key);
          if (typeof fn !== 'function') throw new ClientGuardError('NativeImage method unavailable');
          guard();
          stage = key === 'toDataURL' ? 'V18_DATAURL_INVOKE' : 'V18_SIZE_INVOKE';
          const value = Reflect.apply(fn, image, []);
          guard();
          return value;
        };
        // One encoder on this exact native-returned image, never a toPNG fallback.
        const dataUrl = invoke('toDataURL');
        guard();
        stage = 'V18_DATAURL_VALIDATE';
        const prefix = 'data:image/png;base64,';
        const maxBytes = 5 * 1024 * 1024;
        // Cap primitive length BEFORE prefix parsing, slicing or regex work.
        if (typeof dataUrl !== 'string') throw new TypeError();
        if (dataUrl.length > prefix.length + 4 * Math.ceil(maxBytes / 3)) throw new RangeError();
        if (!dataUrl.startsWith(prefix)) throw new TypeError();
        const encodedLength = dataUrl.length - prefix.length;
        if (encodedLength === 0 || encodedLength % 4 !== 0) throw new TypeError();
        const encoded = dataUrl.slice(prefix.length);
        if (/[^A-Za-z0-9+/=]/.test(encoded)) throw new TypeError();
        let padding = 0;
        if (encoded.endsWith('==')) padding = 2;
        else if (encoded.endsWith('=')) padding = 1;
        if (encoded.indexOf('=') !== (padding === 0 ? -1 : encodedLength - padding)) throw new TypeError();
        if (
          (padding === 2 && !'AQgw'.includes(encoded[encodedLength - 3])) ||
          (padding === 1 && !'AEIMQUYcgkosw048'.includes(encoded[encodedLength - 2]))
        ) throw new TypeError();
        const decodedLength = (encodedLength / 4) * 3 - padding;
        if (decodedLength < 1 || decodedLength > maxBytes) throw new RangeError();
        const size = invoke('getSize');
        guard();
        stage = 'V18_SIZE_WIDTH';
        const width = target.getter(size, 'width');
        guard();
        stage = 'V18_SIZE_HEIGHT';
        const height = target.getter(size, 'height');
        guard();
        stage = 'V18_SIZE_VALIDATE';
        if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) throw new ClientGuardError('Invalid native image dimensions');
        stage = 'V18_TITLE';
        const title = target.invoke(target.element, 'getTitle');
        guard();
        return {
          dataUrl,
          width,
          height,
          url: target.nativeURL,
          title,
          tag: 'viewport',
          captureKind: 'native-viewport',
        };
      } catch (error) {
        // A synchronous native/image operation can cross its deadline or abort
        // before throwing any value. Revoke using only the old private capsule;
        // never inspect that late value (not even instanceof/name) or a new root.
        const cancelled = stopped || lifetime.signal.aborted;
        if (
          cap.revoked ||
          cancelled ||
          Date.now() >= Math.min(receipt.deadlineAt, cap.exportDeadlineAt ?? receipt.deadlineAt)
        ) {
          revokeCapture(cap);
          if (cancelled) throw new ClientGuardError('Browser driver stopped; native capture outcome UNKNOWN');
          throw unknownOutcome();
        }
        throw captureFailure(stage, error);
      }
    };
    const capture = async (item, element, params, receipt) => {
      checkReceipt(receipt);
      if (params.ref !== undefined || params.selector !== undefined) {
        throw new ClientGuardError(
          'Native viewport capture does not accept chart/element selectors',
        );
      }
      if (params.scale !== undefined && params.scale !== 1) throw new ClientGuardError('Native viewport capture supports its original scale only');
      let capturePage;
      try {
        capturePage = element.capturePage;
        if (typeof capturePage !== 'function') {
          throw new ClientGuardError(
            'Native sidebar capturePage is unavailable; no chart image will be substituted',
          );
        }
      } catch (error) {
        guardView(item, element, undefined, receipt);
        throw captureFailure('native-capture', error);
      }
      const { revision } = track(element, receipt);
      guardView(item, element, revision, receipt);
      let image;
      try {
        image = await nativeCapture(element, capturePage, receipt);
      } catch (error) {
        if (!receipt.worker.quarantined) guardView(item, element, revision, receipt);
        throw error;
      }
      checkReceipt(receipt);
      guardView(item, element, revision, receipt);
      let dataUrl;
      try {
        const prefix = 'data:image/png;base64,';
        const maxBytes = 5 * 1024 * 1024;
        if (image && typeof image.toDataURL === 'function') {
          dataUrl = readNative(receipt, image, 'toDataURL');
          if (
            typeof dataUrl !== 'string' ||
            !dataUrl.startsWith(prefix) ||
            dataUrl.length === prefix.length
          ) throw new TypeError();
          if (dataUrl.length > prefix.length + 4 * Math.ceil(maxBytes / 3)) throw new RangeError();
        } else {
          if (!image || typeof image.toPNG !== 'function') throw new TypeError();
          const raw = readNative(receipt, image, 'toPNG');
          let bytes;
          if (Array.isArray(raw)) {
            if (raw.length === 0 || raw.length > maxBytes) throw new RangeError();
            for (let i = 0; i < raw.length; i++) if (!Number.isInteger(raw[i]) || raw[i] < 0 || raw[i] > 255) throw new TypeError();
            bytes = new Uint8Array(raw);
          } else if (ArrayBuffer.isView(raw)) {
            if (raw.byteLength === 0 || raw.byteLength > maxBytes) throw new RangeError();
            bytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
          } else throw new TypeError();
          let binary = '';
          for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
          dataUrl = prefix + btoa(binary);
        }
      } catch (error) {
        guardView(item, element, revision, receipt);
        throw captureFailure('PNG-encode', error);
      }
      checkReceipt(receipt);
      guardView(item, element, revision, receipt);
      let size;
      let info;
      try {
        if (typeof image.getSize !== 'function') throw new TypeError();
        const { width, height } = readNative(receipt, image, 'getSize');
        if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) throw new TypeError();
        size = { width, height };
        info = describeGuest(item, receipt);
      } catch (error) {
        guardView(item, element, revision, receipt);
        throw captureFailure('image-metadata', error);
      }
      checkReceipt(receipt);
      guardView(item, element, revision, receipt);
      // No resize, DOM/chart fallback, or synthetic image; the Host validates PNG bytes and original dimensions.
      return {
        dataUrl,
        width: size.width,
        height: size.height,
        url: info.url,
        title: info.title,
        tag: 'viewport',
        captureKind: 'native-viewport',
      };
    };
    /** Dedicated wait: only an already owned guest, fixed synchronous probes and
     * authenticated Node pacing. Neither renderer timer advances the loop.
     */
    const fixedWait = async (command, receipt, waiting) => {
      checkReceipt(receipt);
      const startedAt = Date.now();
      const timeoutMs = Math.min(Math.max(Number(command.params?.timeoutMs) || 10000, 50), 120000);
      const params = serializePageParams('wait', command.params);
      const deadlineAt = Math.min(startedAt + timeoutMs, receipt.deadlineAt);
      receipt.waitStartedAt = startedAt;
      receipt.waitDeadlineAt = deadlineAt;
      const requested = command.params?.tabId ?? command.params?.id;
      const item = owned.get(
        ownedKey(command.sessionId, requested ?? activeTabIds.get(command.sessionId)),
      );
      if (!item) {
        if (requested !== undefined) {
          throw new ClientGuardError(
            'Requested browser tab is not owned by this driver and session',
          );
        }
        return waiting();
      }
      membership(item);
      const element = viewFor(item);
      const { revision } = track(element, receipt);
      guardView(item, element, revision, receipt);
      anchorPageObservation(item, element, receipt);
      const nativeURL = currentPageURL(element, receipt);
      const nativeOrigin = new URL(nativeURL).origin;
      const guard = () => {
        guardView(item, element, revision, receipt);
        if (currentPageURL(element, receipt) !== nativeURL) throw new ClientGuardError('Page URL changed during the wait');
        checkReceipt(receipt);
      };
      const metadata = async (invoke) => {
        guard();
        try {
          const value = await invoke();
          guard();
          return value;
        } catch (error) {
          guard();
          throw error;
        }
      };
      guard();
      if (!waitProbeSource) {
        const loaded = await metadata(() =>
          (loadWaitSource ? loadWaitSource() : bridge.waitSource()));
        guard();
        if (typeof loaded !== 'string' || loaded.length === 0 || loaded.length > 65536) throw new ClientGuardError('Fixed wait probe source is unavailable or too large');
        waitProbeSource = loaded;
      }
      guard();
      const proof = {
        panelId: receipt.worker.panelId,
        sessionId: command.sessionId,
        id: command.id,
        generationId: receipt.generationId,
        policyVersion: 'host-paced-fixed-probe-v1',
        origin: nativeOrigin,
        tabId: item.tabId,
      };
      const admitted = await metadata(() => bridge.beginReadonly(proof));
      guard();
      if (
        admitted?.ok !== true ||
        Object.keys(proof).some((key) => admitted[key] !== proof[key]) ||
        !Number.isSafeInteger(admitted.deadlineAt) ||
        admitted.deadlineAt !== receipt.originalDeadlineAt
      ) throw new ClientGuardError('Invalid fixed wait admission response');
      receipt.readPolicy = proof.policyVersion;
      receipt.tabId = item.tabId;
      receipt.origin = nativeOrigin;
      receipt.waitProof = Object.freeze({
        item,
        element,
        revision,
        root: item.root,
        contentId: item.contentId,
        occurrence: item.occurrence,
        tabId: item.tabId,
        nativeOrigin,
        nativeURL,
      });
      admittedWaitProofs.set(receipt.waitProof, receipt);
      const expression = `(${waitProbeSource})(${params})`;
      let seq = 0;
      let last;
      while (true) {
        guard();
        const execute = element.executeJavaScript;
        guard();
        let value;
        try {
          value = await observeNative(receipt, 'execution', () => {
            guard();
            return execute.call(element, expression, false);
          });
        } catch (error) {
          if (error instanceof ClientGuardError) throw error;
          guard();
          throw new ClientGuardError('Fixed wait probe failed; page exception text was redacted');
        }
        guard();
        const result = normalizeValue(value);
        guard();
        if (typeof result?.matched !== 'boolean') throw new ClientGuardError('Invalid fixed wait probe result');
        last = result;
        if (result.matched || Date.now() >= deadlineAt) return { ...last, waitedMs: Math.max(0, Date.now() - startedAt) };
        const delayMs = Math.min(100, Math.max(1, Math.ceil(deadlineAt - Date.now())));
        const pace = {
          panelId: proof.panelId,
          sessionId: proof.sessionId,
          id: proof.id,
          generationId: proof.generationId,
          seq: ++seq,
          delayMs,
        };
        // Transport metadata is not nativePending. The original command remains
        // busy, owns its receipt and blocks the same-SID FIFO throughout.
        receipt.phase = 'admission';
        const pacedAt = Date.now();
        const answer = await metadata(() => bridge.pace(pace));
        guard();
        if (
          ['panelId', 'sessionId', 'id', 'generationId', 'seq'].some(
            (key) => answer?.[key] !== pace[key],
          ) ||
          answer.deadlineAt !== receipt.originalDeadlineAt ||
          !Number.isSafeInteger(answer.now) ||
          answer.now < pacedAt ||
          answer.now > Date.now() ||
          answer.now >= receipt.deadlineAt
        ) throw new ClientGuardError('Invalid original wait pacing response');
        if (Date.now() >= deadlineAt) return { ...last, matched: false, waitedMs: Math.max(0, Date.now() - startedAt) };
      }
    };
    const dispatch = async (command, expectedSession = command?.sessionId, received) => {
      if (
        !command ||
        !validSession(command.sessionId) ||
        command.sessionId !== expectedSession ||
        typeof command.id !== 'string'
      ) throw new ClientGuardError('Command does not match its explicit polled session');
      commandBudget(command);
      const waiting = () => {
        const value = {
          executed: false,
          status: 'waiting_for_session',
          code: 'SESSION_UNMOUNTED',
          sessionId: expectedSession,
          reason:
            'Target native session or guest is not initialized; activate it once manually, then retry. No browser action was executed.',
        };
        admissionWaits.add(value);
        return value;
      };
      if (stopped || lifetime.signal.aborted) throw new ClientGuardError('Browser driver stopped');
      if (received) checkReceipt(received); // Even cold/unmounted admission cannot turn an expired delivery into notExecuted.
      if (workers.get(expectedSession)?.quarantined) throw unknownOutcome();
      // The private capture lane can use only a pre-existing exact worker. A
      // capture delivery is never permission to bind or initialize a cold SID.
      let binding;
      if (pureCaptureCommand(command)) {
        binding = workers.has(expectedSession)
          ? { ok: true }
          : { ok: false, code: 'CAPTURE_UNAVAILABLE' };
      } else {
        binding = bindSession(expectedSession);
      }
      if (!binding.ok) {
        if (binding.code === 'SESSION_UNMOUNTED') return waiting();
        throw new ClientGuardError('Authorized browser worker is unavailable');
      }
      const worker = workers.get(expectedSession);
      const receipt = received ?? beginReceipt(worker, command);
      if (receipt.worker !== worker || receipt.commandId !== command.id) throw new ClientGuardError('Browser receipt generation mismatch');
      checkReceipt(receipt);
      receipt.phase = 'admission';
      operations.set(expectedSession, (operations.get(expectedSession) ?? 0) + 1);
      try {
        const value = await dispatchAdmitted(command, expectedSession, waiting, receipt);
        checkResultReceipt(receipt, value);
        if (['navigation_submitted', 'navigation_pending'].includes(value?.status) && !coldNoticeResults.has(value)) throw new ClientGuardError('Page returned a reserved cold navigation result');
        return value;
      } catch (error) {
        if (currentReceipt(receipt)) receipt.outcomeUnknown = true;
        if (coldSubmitReceipts.has(receipt)) quarantine(receipt);
        throw error;
      } finally {
        if (currentReceipt(receipt) && !worker.quarantined) receipt.phase = 'complete';
        if (workers.get(expectedSession) === worker) {
          const remaining = (operations.get(expectedSession) ?? 1) - 1;
          if (remaining > 0) operations.set(expectedSession, remaining);
          else operations.delete(expectedSession);
        }
      }
    };
    const dispatchAdmitted = async (command, expectedSession, waiting, receipt) => {
      checkReceipt(receipt);
      sessionGuard(expectedSession);
      registerApplicationPolicy(command.params);
      checkReceipt(receipt);
      const { method } = command;
      if (method === 'health') return { alive: true, sessionId: expectedSession };
      const pending = coldSubmissions.get(expectedSession);
      if (pending) {
        if (method === 'tabs') {
          const items = Array.from(owned.values()).filter((item) => item.sessionId === expectedSession);
          return {
            tabs: items.map((item) => (item === pending.item
              ? coldStatus(item, 'navigation_submitted')
              : { id: item.tabId, tabId: item.tabId, sessionId: expectedSession })),
          };
        }
        if (method === 'state') return observeColdPage(pending, receipt, command.params?.tabId ?? command.params?.id);
        if (!pureCaptureCommand(command)) return coldStatus(pending.item, 'navigation_pending');
        // The independent capture guard also refuses pending cold loads.
      }
      const pageMethod = typeof method === 'string' && Object.hasOwn(PAGE_PARAMS, method);
      if (
        !pageMethod &&
        ![
          'navigate',
          'tabs',
          'tabNew',
          'tabClose',
          'tabActivate',
          'capture',
          ...Object.keys(GUEST_METHODS),
        ].includes(method)
      ) {
        throw new ClientGuardError('Unsupported browser command');
      }
      if (method === 'wait') return fixedWait(command, receipt, waiting);
      if (pureCaptureCommand(command)) return pureCapture(command, receipt);
      const pageParams = pageMethod ? serializePageParams(method, command.params) : undefined;
      // Even a legacy caller must not create a second native promise while the
      // new renderer-wide slot is occupied. Legacy unknowns get no exemption.
      if (method === 'capture' && captureOccupied()) throw new ClientGuardError('Native capture is already pending');
      // Status is read-only even in the foreground: it must never recreate a
      // task tab after the last one closed. Explicit initialization commands
      // retain their normal createOwned path; foreign explicit IDs still fail.
      if (method === 'state') {
        const requested = command.params?.tabId ?? command.params?.id;
        if (
          requested === undefined &&
          !owned.has(ownedKey(expectedSession, activeTabIds.get(expectedSession)))
        ) return waiting();
      }
      // Only pre-admission may claim notExecuted. Once reveal/navigation/page
      // work starts, all root/guest changes are ordinary unknown-result errors.
      if (!foreground(expectedSession) && !['tabs', 'tabClose', 'tabActivate'].includes(method)) {
        const requested = command.params?.tabId ?? command.params?.id;
        const item = owned.get(
          ownedKey(expectedSession, requested ?? activeTabIds.get(expectedSession)),
        );
        if (method === 'tabNew' || (requested === undefined && !item)) return waiting();
        if (item?.sessionId === expectedSession) {
          membership(item);
          try {
            viewFor(item);
          } catch (error) {
            if (
              error instanceof ClientGuardError &&
              error.message.startsWith('Owned native webview is unavailable')
            ) return waiting();
            throw error;
          }
        }
      }
      if (method === 'tabs') {
        const tabs = [];
        for (const item of owned.values()) {
          if (item.sessionId === expectedSession) {
            checkReceipt(receipt);
            membership(item);
            tabs.push(describeGuest(item, receipt));
          }
        }
        return { tabs };
      }
      if (method === 'tabNew') {
        const url = command.params?.url === undefined ? undefined : checkedAddress(command.params.url);
        const item = await createOwned(expectedSession, receipt);
        checkReceipt(receipt);
        membership(item);
        if (url !== undefined) {
          const result = await navigate(item, url, receipt);
          if (coldNoticeResults.has(result)) return coldStatus(item, 'navigation_submitted', true);
          return { opened: true, ...result };
        }
        await reveal(item, receipt);
        checkReceipt(receipt);
        membership(item);
        return {
          opened: true,
          sessionId: expectedSession,
          tabId: item.tabId,
          ...describeGuest(item, receipt),
        };
      }
      const item = await selectOwned(command, receipt);
      checkReceipt(receipt);
      if (item.sessionId !== expectedSession) throw new ClientGuardError('Owned browser tab does not match the command session');
      membership(item);
      if (method === 'tabClose') {
        const { closeIn } = sidebar;
        if (typeof closeIn !== 'function') throw new ClientGuardError('Official session-bound closeIn is unavailable');
        bodyFor(item); // root/content/occurrence admission before the sole effect
        checkReceipt(receipt);
        closeIn.call(sidebar, expectedSession, item.tabId);
        checkReceipt(receipt);
        const stillPresent = () => {
          checkReceipt(receipt);
          const present = inventory().some(
            (row) =>
              row.sessionId === expectedSession &&
              row.tabId === item.tabId &&
              row.kind === 'browser' &&
              row.contentId === item.contentId,
          );
          checkReceipt(receipt);
          return present;
        };
        const deadline = Math.min(Date.now() + waitLimitMs, receipt.deadlineAt);
        while (stillPresent()) {
          checkReceipt(receipt);
          if (Date.now() >= deadline) throw new ClientGuardError('Owned browser tab did not close');
          await receiptSleep(receipt, 25);
          checkReceipt(receipt);
        }
        checkReceipt(receipt);
        // Closing the last retained tab may destroy its hidden SessionView.
        // Exact same-SID inventory removal confirms the close without looking
        // up, adopting, revealing or otherwise touching a replacement root.
        owned.delete(ownedKey(expectedSession, item.tabId));
        if (activeTabIds.get(expectedSession) === item.tabId) activeTabIds.delete(expectedSession);
        return { closed: true, tabId: item.tabId };
      }
      if (method === 'navigate') return navigate(item, command.params?.url, receipt);
      if (method === 'state') return describeGuest(item, receipt, true);
      await reveal(item, receipt);
      checkReceipt(receipt);
      membership(item);
      checkReceipt(receipt);
      if (method === 'tabActivate') {
        activeTabIds.set(expectedSession, item.tabId);
        return { activated: true, tabId: item.tabId };
      }
      const element = viewFor(item);
      checkReceipt(receipt);
      track(element, receipt);
      guardView(item, element, undefined, receipt);
      anchorPageObservation(item, element, receipt);
      if (Object.hasOwn(GUEST_METHODS, method)) {
        const invoke = element[GUEST_METHODS[method]];
        guardView(item, element, undefined, receipt);
        await observeNative(receipt, 'navigation', () => {
          checkReceipt(receipt);
          return invoke.call(element);
        });
        checkReceipt(receipt);
        guardView(item, element, undefined, receipt);
        return describeGuest(item, receipt);
      }
      if (method === 'capture') {
        const { revision } = track(element, receipt);
        const result = await capture(item, element, command.params ?? {}, receipt);
        checkReceipt(receipt);
        guardView(item, element, revision, receipt);
        return result;
      }
      const revision = await ensureInstalled(item, element, receipt);
      checkReceipt(receipt);
      guardView(item, element, revision, receipt);
      const expression = `(async () => { ${source}; return await window.__dshBrowserAgent[${JSON.stringify(method)}](${pageParams}); })()`;
      let value;
      const execute = element.executeJavaScript;
      guardView(item, element, revision, receipt);
      try {
        value = await observeNative(receipt, 'execution', () => {
          checkReceipt(receipt);
          return execute.call(element, expression, true);
        });
      } catch (error) {
        if (error instanceof ObservationDeadlineError) throw error;
        guardView(item, element, revision, receipt);
        throw new ClientGuardError('Owned page command failed; page exception text was redacted');
      }
      checkReceipt(receipt);
      guardView(item, element, revision, receipt);
      const result = normalizeValue(value);
      checkReceipt(receipt);
      if (
        result?.executed === false &&
        result.status === 'waiting_for_session' &&
        result.code === 'SESSION_UNMOUNTED'
      ) throw new ClientGuardError('Owned page command returned a reserved native control result');
      return result;
    };
    const tick = async (sessionId = readSessionId(doc, sidebar), expectedWorker) => {
      if (stopped || lifetime.signal.aborted || !validSession(sessionId)) return;
      let worker = workers.get(sessionId);
      if (worker?.quarantined) return;
      if (!worker || !hasControlGrant(worker)) {
        const binding = bindSession(sessionId);
        if (!binding.ok) return;
        worker = workers.get(sessionId);
      }
      if (
        worker.retired ||
        worker.quarantined ||
        (expectedWorker && expectedWorker !== worker) ||
        worker.busy
      ) return;
      worker.busy = true;
      try {
        // The exact caller already authorized this consumer through root
        // control. A disappearing root cannot strand its queued command:
        // transport may receive it, but dispatch still performs all admission
        // checks and can return only a locally marked nonexecuted wait.
        if (!hasControlGrant(worker)) sessionGuard(sessionId);
        const { grantVersion } = worker;
        let command;
        worker.polling = true;
        try {
          command = await bridge.poll(
            worker.panelId,
            sessionId,
            worker.generationId,
            worker.continuationEpoch,
          );
        } finally {
          worker.polling = false;
        }
        if (worker.retired || workers.get(sessionId) !== worker) return;
        if (command === null || command === undefined) {
          // A singleflight root grant may precede multiple FIFO business calls.
          // Retire early only after an accepted non-health reply AND a later
          // idle poll in the same grant generation. An old idle response must
          // never release a newer root-control grant.
          if (worker.businessSettled && worker.grantVersion === grantVersion) releaseControlGrant(worker);
          return;
        }
        // Per-SID FIFO: receipt through settlement is one unknown-result
        // boundary. Visibility changes never cancel, replay or rebind it.
        worker.executing = true;
        let outcome;
        let receipt;
        try {
          receipt = beginReceipt(worker, command);
          const value = await dispatch(command, sessionId, receipt);
          checkResultReceipt(receipt, value);
          // A private zero-native terminal result needs only its old metadata
          // boundary, never another root/page getter after permanent revocation.
          // A session-addressed confirmed close retains its existing exception.
          if (
            !captureNoInvokeResult(receipt, value) &&
            !admissionWaits.has(value) &&
            (command.method !== 'tabClose' || value?.closed !== true)
          ) sessionGuard(sessionId);
          checkResultReceipt(receipt, value);
          outcome = { ok: true, value: normalizeValue(value) };
          checkResultReceipt(receipt, value);
        } catch (error) {
          if (receipt) receipt.outcomeUnknown = true;
          if (coldSubmitReceipts.has(receipt)) quarantine(receipt);
          const navigationFailure =
            command.method === 'navigate' && receipt && currentReceipt(receipt) &&
            !worker.quarantined && !receipt.nativePending && Date.now() < receipt.deadlineAt
              ? nativeNavigationFailures.get(error)
              : undefined;
          outcome = {
            ok: false,
            error:
              error instanceof ClientGuardError
                ? error.message
                : 'Native browser command failed; details redacted',
            ...(navigationFailure ? { navigationFailure } : {}),
          };
        }
        if (stopped || lifetime.signal.aborted) return;
        // This is native-driver evidence, never a guest result or a generic
        // guard error flag. Send it only on the original, sole settlement.
        if (worker.quarantined || receipt?.nativePending) outcome.outcomeUnknown = true;
        try {
          const settled = await observeSettlement(receipt, worker, () =>
            bridge.settle(worker.panelId, command.id, outcome));
          if (settled?.accepted !== true && !detachedCapture(receipt) && !noInvokeCapture(receipt)) quarantine(receipt, worker);
          else if (
            !worker.quarantined &&
            command.method === 'health' &&
            outcome.ok === true &&
            outcome.value?.alive === true &&
            outcome.value.sessionId === sessionId
          ) worker.needsHealth = false;
          else if (
            !noInvokeCapture(receipt) &&
            !worker.quarantined &&
            command.method !== 'health' &&
            hasControlGrant(worker)
          ) worker.businessSettled = true;
          if (receipt && !worker.quarantined) receipt.phase = 'complete';
        } catch (error) {
          if (!detachedCapture(receipt) && !noInvokeCapture(receipt)) quarantine(receipt, worker);
          if (receipt) receipt.settlement = 'unknown';
          if (!noInvokeCapture(receipt)) throw error;
        }
      } finally {
        worker.polling = false;
        worker.executing = false;
        worker.busy = false;
      }
    };
    const schedule = (worker, delay) => {
      if (
        worker.retired ||
        worker.quarantined ||
        workers.get(worker.sessionId) !== worker ||
        !worker.started ||
        stopped ||
        lifetime.signal.aborted
      ) return;
      clearTimeout(worker.timer);
      worker.timer = setTimeout(() => {
        worker.timer = undefined;
        loop(worker);
      }, delay);
    };
    const loop = async (worker) => {
      if (
        worker.retired ||
        worker.quarantined ||
        workers.get(worker.sessionId) !== worker ||
        worker.loopRunning ||
        !worker.started ||
        stopped ||
        lifetime.signal.aborted
      ) return;
      worker.loopRunning = true;
      try {
        await tick(worker.sessionId, worker);
      } catch {
        // Retry scheduling below still refuses stopped, retired or quarantined workers.
      } finally {
        worker.loopRunning = false;
        const delay = worker.wakeRequested ? 0 : POLL_RETRY_MS;
        worker.wakeRequested = false;
        schedule(worker, delay);
      }
    };
    const startWorker = (worker) => {
      if (
        worker.retired ||
        worker.quarantined ||
        workers.get(worker.sessionId) !== worker ||
        worker.started ||
        stopped ||
        lifetime.signal.aborted
      ) return;
      worker.started = true;
      loop(worker);
    };
    let discovering = false;
    let discoveryTimer;
    const discover = () => {
      if (!discovering || stopped || lifetime.signal.aborted) return;
      // Lightweight foreground discovery is not authorization to scan/bind
      // hidden conversations. Root control binds only its explicit caller SID.
      try {
        const sessionId = readSessionId(doc, sidebar);
        for (const worker of workers.values()) if (worker.sessionId !== sessionId && canRetire(worker)) retire(worker);
        // An empty SessionView is pruned by the official shell on departure.
        // Do not mint persistent workers just because the user browsed chats.
        if (
          sessionId &&
          workers.has(sessionId) &&
          foreground(sessionId) &&
          bindSession(sessionId).ok
        ) startWorker(workers.get(sessionId));
      } catch {
        // Retain the lightweight discovery schedule if the current root is unavailable.
      }
      discoveryTimer = setTimeout(discover, POLL_RETRY_MS);
    };
    const start = (sessionId) => {
      if (stopped || lifetime.signal.aborted) return;
      if (sessionId !== undefined) {
        if (bindSession(sessionId).ok) startWorker(workers.get(sessionId));
        return;
      }
      if (discovering) return;
      discovering = true;
      discover();
    };
    const nudge = (sessionId = readSessionId(doc, sidebar)) => {
      if (stopped || lifetime.signal.aborted) return { ok: false, code: 'DRIVER_STOPPED' };
      const binding = bindSession(sessionId);
      if (!binding.ok) return binding;
      const worker = workers.get(sessionId);
      if (worker.executing) return { ok: false, code: 'DRIVER_BUSY' };
      if (worker.polling) {
        // This POST may already be entering Host delivery. A local fetch abort
        // cannot prove that it did not receive the newly queued health or page
        // command. Leave the consumer attached; Host wakes its idle polls.
        worker.wakeRequested = true;
      } else if (!worker.started) startWorker(worker);
      else if (worker.loopRunning || worker.busy) worker.wakeRequested = true;
      else schedule(worker, 0);
      return { ok: true, resumed: true };
    };
    const stop = () => {
      if (stopped) return;
      stopped = true;
      lifetime.abort();
      clearTimeout(discoveryTimer);
      for (const worker of workers.values()) {
        clearTimeout(worker.timer);
        if (worker.polling) bridge.cancelPoll?.(worker.panelId);
      }
      workers.clear();
      retiredPanels.clear();
      operations.clear();
      owned.clear();
      coldSubmissions.clear();
      activeTabIds.clear();
      known.clear();
      outerSignal?.removeEventListener('abort', abort);
    };
    lifetime.signal.addEventListener('abort', stop, { once: true });
    return {
      dispatch,
      tick,
      start,
      bindSession,
      stateFor,
      diagnoseFor,
      panelFor,
      nudge,
      stop,
      observeBlockedPageFor,
      presentationFor,
      resumeReadonlyFor,
      resumeNavigationFor,
      inspectCaptureFor,
      // Compatibility views always peek at the current foreground SID; the
      // production provider uses only the explicit per-SID APIs above.
      get panelId() {
        return panelFor(readSessionId(doc, sidebar));
      },
      get controlState() {
        return stateFor(readSessionId(doc, sidebar));
      },
    };
  }

  /** Root control never enters the guest-command queue or discovers a page. */
  function createControlProvider({ sidebar, uiSession, layout, driver, signal }) {
    const codes = [
      'SESSION_REQUIRED',
      'NOT_CURRENT_SESSION',
      'NATIVE_UNAVAILABLE',
      'DRIVER_BUSY',
      'ABORTED',
      'DRIVER_STOPPED',
      'CONTROL_UNAVAILABLE',
      'SESSION_UNMOUNTED',
      'PROOF_UNAVAILABLE',
      'OUTCOME_UNKNOWN',
      COLD_NAVIGATION_PENDING,
      'CAPTURE_NOT_VISIBLE',
      'CAPTURE_UNAVAILABLE',
      'CAPTURE_PENDING',
    ];
    const captureCodes = Object.freeze([
      ...codes,
      ...CAPTURE_VISIBILITY_GATES.map((gate) => CAPTURE_VISIBILITY_PREFIX + gate),
    ]);
    const validPanel = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{8,100}$/.test(value);
    const refusal = (code) => ({ ok: false, code });
    const diagnosticProperties = {
      generationId: { type: 'string' },
      receiptPresent: { type: 'boolean' },
      commandId: { type: 'string' },
      phase: {
        type: 'string',
        enum: [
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
      },
      nativeStage: {
        type: 'string',
        enum: ['none', 'source', 'injection', 'navigation', 'execution'],
      },
      startedAt: { type: 'number' },
      elapsedMs: { type: 'number' },
      budgetMs: { type: 'number' },
      nativePending: { type: 'boolean' },
      nativeSettled: { type: 'boolean' },
      captureDocumentVisibility: { type: 'string', enum: ['visible', 'hidden', 'unknown'] },
      outcomeUnknown: { type: 'boolean' },
      quarantined: { type: 'boolean' },
      settlement: { type: 'string', enum: ['none', 'pending', 'accepted', 'unknown'] },
      rootConnectivity: { type: 'string', enum: ['connected', 'disconnected', 'unknown'] },
      ownedCount: { type: 'number' },
      operationCount: { type: 'number' },
      executing: { type: 'boolean' },
      polling: { type: 'boolean' },
      unknown: { type: 'boolean' },
      stopped: { type: 'boolean' },
    };
    const readonlyProperties = {
      hostInstanceId: { type: 'string' },
      sessionId: { type: 'string' },
      panelId: { type: 'string' },
      generationId: { type: 'string' },
      commandId: { type: 'string' },
      policyVersion: { type: 'string', const: 'host-paced-fixed-probe-v1' },
      origin: { type: 'string' },
      tabId: { type: 'string' },
      recoveryId: { type: 'string' },
      continuationEpoch: { type: 'integer' },
      phase: { type: 'string', enum: READONLY_PHASES },
    };
    const readonlyAckProperties = {
      ok: { type: 'boolean', const: true },
      ...readonlyProperties,
      nativeStage: { type: 'string', const: 'execution' },
      nativePending: { type: 'boolean', const: false },
      nativeSettled: { type: 'boolean', const: true },
      operationCount: { type: 'integer', const: 0 },
      executing: { type: 'boolean', const: false },
      quarantined: { type: 'boolean' },
    };
    const navigationProperties = {
      ...readonlyProperties,
      policyVersion: { type: 'string', const: NAVIGATION_POLICY },
    };
    const navigationAckProperties = {
      ...readonlyAckProperties,
      ...navigationProperties,
      nativeStage: { type: 'string', const: 'navigation' },
    };
    const captureProperties = {
      ok: { type: 'boolean', const: true },
      sessionId: { type: 'string' },
      panelId: { type: 'string' },
      generationId: { type: 'string' },
      readonlyPolicyVersion: { type: 'string', const: 'readonly-continuation-v1' },
      capturePolicyVersion: { type: 'string', const: CAPTURE_POLICY },
      tabId: { type: 'string' },
      origin: { type: 'string' },
      ready: { type: 'boolean', const: true },
      visible: { type: 'boolean', const: true },
    };
    const statusProperties = {
      sessionId: { type: 'string' },
      panelId: { type: 'string' },
      generationId: { type: 'string' },
      commandId: { type: 'string' },
      continuationEpoch: { type: 'integer' },
      requestId: { type: 'string' },
      tabId: { oneOf: [{ type: 'string' }, { type: 'null' }] },
    };
    const statusAnswerProperties = {
      ...statusProperties,
      ok: { type: 'boolean', const: true },
      page: {
        type: 'object',
        properties: {
          tabId: { type: 'string' },
          phase: { type: 'string', enum: STATUS_PHASES },
          origin: { oneOf: [{ type: 'string' }, { type: 'null' }] },
        },
        required: ['tabId', 'phase', 'origin'],
        additionalProperties: false,
      },
    };
    const waitForRequestAbort = (requestSignal) =>
      new Promise((resolve) => {
        // No timers or worker/lifetime listeners. Even disposal of this foreign
        // renderer must not produce a response that beats the selected owner.
        if (!requestSignal) return;
        const finish = () => {
          requestSignal.removeEventListener('abort', finish);
          resolve();
        };
        requestSignal.addEventListener('abort', finish, { once: true });
        if (requestSignal.aborted) finish();
      });
    return {
      manifest: {
        id: 'LiveBrowserPrivacyControl',
        description:
          'Reach only the authenticated caller Session retained native sidebar without running page commands or switching conversations.',
        methods: [
          {
            name: 'ensurePanel',
            description:
              'Bind the caller Session stable worker; expand only if foreground, and optionally wake only its idle read-only poll.',
            inputSchema: {
              type: 'object',
              properties: {
                sessionId: { type: 'string' },
                wakePoll: { type: 'boolean' },
                panelId: { type: 'string' },
              },
              required: ['sessionId', 'wakePoll'],
              additionalProperties: false,
            },
            outputSchema: {
              oneOf: [
                {
                  type: 'object',
                  properties: {
                    ok: { type: 'boolean', const: true },
                    sessionId: { type: 'string' },
                    ready: { type: 'boolean', const: true },
                    background: { type: 'boolean' },
                    expanded: { type: 'boolean' },
                    panelId: { type: 'string' },
                    generationId: { type: 'string' },
                    readonlyPolicyVersion: { type: 'string', const: 'readonly-continuation-v1' },
                    executing: { type: 'boolean' },
                    resumed: { type: 'boolean' },
                  },
                  required: [
                    'ok',
                    'sessionId',
                    'ready',
                    'background',
                    'expanded',
                    'panelId',
                    'generationId',
                    'readonlyPolicyVersion',
                    'executing',
                    'resumed',
                  ],
                  additionalProperties: false,
                },
                {
                  type: 'object',
                  properties: {
                    ok: { type: 'boolean', const: false },
                    code: { type: 'string', enum: codes },
                  },
                  required: ['ok', 'code'],
                  additionalProperties: false,
                },
              ],
            },
          },
          {
            name: 'resumeReadonly',
            description:
              'Three-phase exact-owner continuation for an admitted settled fixed read-only probe; never replays or starts browser work.',
            inputSchema: {
              type: 'object',
              properties: readonlyProperties,
              required: READONLY_INPUT_KEYS,
              additionalProperties: false,
            },
            outputSchema: {
              oneOf: [
                {
                  type: 'object',
                  properties: readonlyAckProperties,
                  required: Object.keys(readonlyAckProperties),
                  additionalProperties: false,
                },
                {
                  type: 'object',
                  properties: {
                    ok: { type: 'boolean', const: false },
                    code: { type: 'string', enum: codes },
                  },
                  required: ['ok', 'code'],
                  additionalProperties: false,
                },
              ],
            },
          },
          {
            name: 'resumeNavigation',
            description:
              'Three-phase exact-owner continuation for one admitted settled native navigation; preserves the UNKNOWN result and never replays browser work.',
            inputSchema: {
              type: 'object',
              properties: navigationProperties,
              required: READONLY_INPUT_KEYS,
              additionalProperties: false,
            },
            outputSchema: {
              oneOf: [
                {
                  type: 'object',
                  properties: navigationAckProperties,
                  required: Object.keys(navigationAckProperties),
                  additionalProperties: false,
                },
                {
                  type: 'object',
                  properties: {
                    ok: { type: 'boolean', const: false },
                    code: { type: 'string', enum: codes },
                  },
                  required: ['ok', 'code'],
                  additionalProperties: false,
                },
              ],
            },
          },
          {
            name: 'diagnose',
            description:
              'Read only existing exact-owner receipt metadata; never initialize, wake, cancel or run browser work.',
            inputSchema: {
              type: 'object',
              properties: { sessionId: { type: 'string' }, panelId: { type: 'string' } },
              required: ['sessionId', 'panelId'],
              additionalProperties: false,
            },
            outputSchema: {
              oneOf: [
                {
                  type: 'object',
                  properties: {
                    ok: { type: 'boolean', const: true },
                    sessionId: { type: 'string' },
                    panelId: { type: 'string' },
                    diagnostic: {
                      type: 'object',
                      properties: diagnosticProperties,
                      required: Object.keys(diagnosticProperties).filter(
                        (key) => key !== 'captureDocumentVisibility',
                      ),
                      additionalProperties: false,
                    },
                  },
                  required: ['ok', 'sessionId', 'panelId', 'diagnostic'],
                  additionalProperties: false,
                },
                {
                  type: 'object',
                  properties: {
                    ok: { type: 'boolean', const: false },
                    code: { type: 'string', enum: codes },
                  },
                  required: ['ok', 'code'],
                  additionalProperties: false,
                },
              ],
            },
          },
          {
            name: 'observeBlockedPage',
            description: 'Sample only the exact original native guest for one blocked status check; no navigation or continuation.',
            inputSchema: {
              type: 'object', properties: statusProperties, required: STATUS_INPUT_KEYS, additionalProperties: false,
            },
            outputSchema: {
              oneOf: [
                { type: 'object', properties: statusAnswerProperties, required: Object.keys(statusAnswerProperties), additionalProperties: false },
                {
                  type: 'object',
                  properties: { ok: { type: 'boolean', const: false }, code: { type: 'string', enum: codes } },
                  required: ['ok', 'code'],
                  additionalProperties: false,
                },
              ],
            },
          },
          {
            name: 'inspectCapture',
            description:
              'Inspect only an existing exact-owner logically visible native guest; never initialize or reveal a page. Logical checks do not prove GPU readiness.',
            inputSchema: {
              type: 'object',
              properties: {
                sessionId: { type: 'string' },
                panelId: { type: 'string' },
                tabId: { type: 'string' },
              },
              required: ['sessionId', 'panelId'],
              additionalProperties: false,
            },
            outputSchema: {
              oneOf: [
                {
                  type: 'object',
                  properties: captureProperties,
                  required: Object.keys(captureProperties),
                  additionalProperties: false,
                },
                {
                  type: 'object',
                  properties: {
                    ok: { type: 'boolean', const: false },
                    code: { type: 'string', enum: captureCodes },
                  },
                  required: ['ok', 'code'],
                  additionalProperties: false,
                },
              ],
            },
          },
        ],
      },
      async query(method, input, context) {
        try {
          const sessionId = context?.sessionId;
          if (method === 'observeBlockedPage') {
            const requestSignal = context?.signal;
            const target = statusInput(input);
            if (requestSignal?.aborted) return refusal('ABORTED');
            let answer;
            if (target?.sessionId === sessionId && !signal?.aborted &&
                globalThis.dshDesktop?.protocolVersion === 1 && globalThis.dshDesktop.browser) {
              answer = driver?.observeBlockedPageFor?.(sessionId, target, requestSignal);
            }
            if (!answer) {
              // rc5 broadcasts this query; do not race the exact owner with a negative answer.
              await waitForRequestAbort(requestSignal);
              return refusal('ABORTED');
            }
            return requestSignal?.aborted ? refusal('ABORTED') : answer;
          }
          if (method === 'inspectCapture') {
            if (!validSession(sessionId)) return refusal('SESSION_REQUIRED');
            const own = (key) =>
              (input && typeof input === 'object'
                ? Object.getOwnPropertyDescriptor(input, key)?.value
                : undefined);
            const state = driver?.stateFor?.(sessionId);
            if (
              own('sessionId') !== sessionId ||
              !validPanel(state?.panelId) ||
              !validPanel(state?.generationId) ||
              state.panelId !== own('panelId')
            ) {
              await waitForRequestAbort(context.signal);
              return refusal('ABORTED');
            }
            if (context.signal?.aborted) return refusal('ABORTED');
            if (signal?.aborted || state.stopped === true) return refusal('DRIVER_STOPPED');
            if (
              !input ||
              typeof input !== 'object' ||
              Array.isArray(input) ||
              Reflect.ownKeys(input).some(
                (key) => !['sessionId', 'panelId', 'tabId'].includes(key),
              ) ||
              Reflect.ownKeys(input).some((key) => {
                const d = Object.getOwnPropertyDescriptor(input, key);
                return !d || !Object.hasOwn(d, 'value') || !d.enumerable;
              }) ||
              (Object.hasOwn(input, 'tabId') &&
                (typeof own('tabId') !== 'string' ||
                  !/^[A-Za-z0-9_-]{1,100}$/.test(own('tabId')))) ||
              typeof driver?.inspectCaptureFor !== 'function'
            ) return refusal('CONTROL_UNAVAILABLE');
            if (globalThis.dshDesktop?.protocolVersion !== 1 || !globalThis.dshDesktop.browser) return refusal('NATIVE_UNAVAILABLE');
            const answer = driver.inspectCaptureFor(
              sessionId,
              {
                sessionId,
                panelId: own('panelId'),
                ...(Object.hasOwn(input, 'tabId') ? { tabId: own('tabId') } : {}),
              },
              context.signal,
            );
            return answer?.ok === true || captureCodes.includes(answer?.code)
              ? answer
              : refusal('CAPTURE_UNAVAILABLE');
          }
          if (method === 'resumeReadonly' || method === 'resumeNavigation') {
            if (!validSession(sessionId)) return refusal('SESSION_REQUIRED');
            // Inspect broadcasts. Neither another SID nor a nonexact generation
            // may win the query with a schema-valid failure, even on disposal.
            const own = (key) =>
              (input && typeof input === 'object'
                ? Object.getOwnPropertyDescriptor(input, key)?.value
                : undefined);
            const state = driver?.stateFor?.(sessionId);
            if (
              own('sessionId') !== sessionId ||
              !validPanel(state?.panelId) ||
              !validPanel(state?.generationId) ||
              state.panelId !== own('panelId') ||
              state.generationId !== own('generationId')
            ) {
              await waitForRequestAbort(context.signal);
              return refusal('ABORTED');
            }
            if (context.signal?.aborted) return refusal('ABORTED');
            if (signal?.aborted || state.stopped === true) return refusal('DRIVER_STOPPED');
            const navigation = method === 'resumeNavigation';
            const tuple = readonlyInput(
              input,
              navigation ? NAVIGATION_POLICY : 'host-paced-fixed-probe-v1',
            );
            const resume = navigation ? driver.resumeNavigationFor : driver.resumeReadonlyFor;
            if (!tuple || typeof resume !== 'function') return refusal('CONTROL_UNAVAILABLE');
            if (
              navigation &&
              (globalThis.dshDesktop?.protocolVersion !== 1 || !globalThis.dshDesktop.browser)
            ) return refusal('NATIVE_UNAVAILABLE');
            return resume(sessionId, tuple, context.signal);
          }
          if (!validSession(sessionId) || !validSession(input?.sessionId)) return refusal('SESSION_REQUIRED');
          if (sessionId !== input.sessionId) return refusal('NOT_CURRENT_SESSION');
          if (method === 'diagnose') {
            if (
              typeof input !== 'object' ||
              Array.isArray(input) ||
              !Object.hasOwn(input, 'sessionId') ||
              !Object.hasOwn(input, 'panelId') ||
              !validPanel(input.panelId) ||
              Object.keys(input).some((key) => !['sessionId', 'panelId'].includes(key)) ||
              typeof driver?.diagnoseFor !== 'function'
            ) return refusal('CONTROL_UNAVAILABLE');
            const answer = driver.diagnoseFor(sessionId, input.panelId);
            if (
              answer?.ok !== true ||
              answer.sessionId !== sessionId ||
              answer.panelId !== input.panelId
            ) {
              await waitForRequestAbort(context.signal);
              return refusal('ABORTED');
            }
            if (context.signal?.aborted) return refusal('ABORTED');
            return answer?.ok === true ? answer : refusal('PROOF_UNAVAILABLE');
          }
          if (
            method !== 'ensurePanel' ||
            typeof input !== 'object' ||
            Array.isArray(input) ||
            !Object.hasOwn(input, 'sessionId') ||
            !Object.hasOwn(input, 'wakePoll') ||
            typeof input.wakePoll !== 'boolean' ||
            Object.keys(input).some((key) => !['sessionId', 'wakePoll', 'panelId'].includes(key)) ||
            (Object.hasOwn(input, 'panelId') && !validPanel(input.panelId))
          ) return refusal('CONTROL_UNAVAILABLE');
          if (
            typeof driver?.bindSession !== 'function' ||
            typeof driver?.stateFor !== 'function' ||
            typeof driver?.presentationFor !== 'function' ||
            typeof driver?.panelFor !== 'function' ||
            typeof driver?.nudge !== 'function'
          ) return refusal('CONTROL_UNAVAILABLE');
          // Inspect broadcasts root queries to native clients. A known owner is
          // an exclusive lease: another client must not win by answering even
          // an error. Wait for the real request cancellation, never time out
          // locally or start/cancel a worker for the foreign panel.
          if (input.panelId !== undefined && driver.panelFor(sessionId) !== input.panelId) {
            await waitForRequestAbort(context.signal);
            return refusal('ABORTED');
          }
          const controlGrant = {};
          const check = () => {
            const state = driver.stateFor(sessionId);
            if (signal?.aborted || state?.stopped === true) return { code: 'DRIVER_STOPPED' };
            if (context.signal?.aborted) return { code: 'ABORTED' };
            if (state?.quarantined === true) return { code: 'OUTCOME_UNKNOWN' };
            if (state?.coldNavigationPending === true) return { code: COLD_NAVIGATION_PENDING };
            if (globalThis.dshDesktop?.protocolVersion !== 1 || !globalThis.dshDesktop.browser) return { code: 'NATIVE_UNAVAILABLE' };
            if (
              !state ||
              typeof state.executing !== 'boolean' ||
              typeof sidebar?.mounted?.getSnapshot !== 'function' ||
              typeof layout?.panelInfo?.getSnapshot !== 'function' ||
              typeof uiSession?.adapter?.current?.getSnapshot !== 'function'
            ) return { code: 'CONTROL_UNAVAILABLE' };
            const binding = driver.bindSession(sessionId, controlGrant);
            if (binding?.ok !== true) return { code: codes.includes(binding?.code) ? binding.code : 'CONTROL_UNAVAILABLE' };
            const panelId = driver.panelFor(sessionId);
            if (!validPanel(panelId)) return { code: 'CONTROL_UNAVAILABLE' };
            const panel = layout.panelInfo.getSnapshot();
            if (!panel || !Object.hasOwn(panel, 'activePanelId')) return { code: 'CONTROL_UNAVAILABLE' };
            const background =
              panel.activePanelId !== null ||
              uiSession.adapter.current.getSnapshot()?.key !== sessionId ||
              sidebar.mounted.getSnapshot() !== sessionId ||
              !driver.presentationFor(sessionId);
            return {
              state: driver.stateFor(sessionId),
              panelId,
              generationId: binding.generationId,
              readonlyPolicyVersion: binding.readonlyPolicyVersion,
              background,
            };
          };
          let scope = check();
          if (scope.code) {
            // On cold discovery the Host broadcasts with no panel ID and takes
            // the first valid JSON reply, including a refusal. A renderer with
            // no usable root AND no retained worker has no standing to finish
            // that query on behalf of the real owner. The existing Host deadline
            // still bounds discovery. Keep negative replies from known or
            // retained workers (which can carry unresolved work) fail-closed.
            if (
              scope.code === 'SESSION_UNMOUNTED' &&
              input.panelId === undefined &&
              driver.stateFor(sessionId)?.panelId === undefined
            ) {
              await waitForRequestAbort(context.signal);
              return refusal('ABORTED');
            }
            return refusal(scope.code);
          }
          let expanded = false;
          if (!scope.background) {
            if (
              typeof sidebar.isExpanded !== 'function' ||
              typeof sidebar.toggleExpanded !== 'function'
            ) return refusal('CONTROL_UNAVAILABLE');
            expanded = sidebar.isExpanded();
            scope = check();
            if (scope.code) return refusal(scope.code);
            if (!scope.background) {
              if (typeof expanded !== 'boolean') return refusal('CONTROL_UNAVAILABLE');
              if (scope.state.executing && (input.wakePoll || !expanded)) return refusal('DRIVER_BUSY');
              if (!expanded) {
                // mounted/layout are visibility metadata only. Recheck after
                // reads and never cross an await before this own-SID mutation.
                sidebar.toggleExpanded();
                scope = check();
                if (scope.code) return refusal(scope.code);
                if (!scope.background) {
                  expanded = sidebar.isExpanded();
                  scope = check();
                  if (scope.code) return refusal(scope.code);
                  if (!scope.background && expanded !== true) return refusal('CONTROL_UNAVAILABLE');
                }
              }
            }
          }
          let resumed = scope.state.needsHealth === true;
          if (input.wakePoll) {
            if (scope.state.executing) return refusal('DRIVER_BUSY');
            const answer = driver.nudge(sessionId);
            if (answer?.ok !== true) return refusal(codes.includes(answer?.code) ? answer.code : 'CONTROL_UNAVAILABLE');
            resumed = resumed || answer.resumed === true;
          }
          scope = check();
          if (scope.code) return refusal(scope.code);
          if (input.wakePoll && scope.state.executing) return refusal('DRIVER_BUSY');
          return {
            ok: true,
            sessionId,
            ready: true,
            background: scope.background,
            expanded: scope.background ? false : expanded,
            panelId: scope.panelId,
            generationId: scope.generationId,
            readonlyPolicyVersion: scope.readonlyPolicyVersion,
            executing: scope.state.executing,
            resumed: resumed || scope.state.needsHealth === true,
          };
        } catch {
          // The Inspect transport defers thrown provider errors until its whole
          // deadline. Expected unavailability must be successful JSON data.
          return refusal('CONTROL_UNAVAILABLE');
        }
      },
    };
  }

  function apply(ctx) {
    if (globalThis.dshDesktop?.protocolVersion !== 1 || !globalThis.dshDesktop.browser) return;
    ctx.inject(['sidebarRight', 'cordisInspect', 'uiSession', 'layout'], (scope) =>
      scope.effect(() => {
        const lifetime = new AbortController();
        const bridge = createRuntime(lifetime.signal);
        const driver = createDriver({
          bridge,
          loadSource: () => bridge.source(),
          sidebar: scope.sidebarRight,
          uiSession: scope.uiSession,
          layout: scope.layout,
          signal: lifetime.signal,
        });
        let release;
        try {
          release = scope.cordisInspect.register(
            createControlProvider({
              sidebar: scope.sidebarRight,
              uiSession: scope.uiSession,
              layout: scope.layout,
              driver,
              signal: lifetime.signal,
            }),
          );
        } catch (error) {
          lifetime.abort();
          driver.stop();
          throw error;
        }
        driver.start();
        let disposed = false;
        return () => {
          if (disposed) return;
          disposed = true;
          lifetime.abort();
          try {
            release();
          } finally {
            driver.stop();
          }
        };
      }, 'dsh-live-browser-privacy: session-owned agent loop and root control'));
  }
  const api = {
    apply,
    createDriver,
    createRuntime,
    createControlProvider,
    readSessionId,
    normalizeAddress,
    normalizeValue,
    GUEST_SELECTOR,
    GUEST_METHODS,
  };
  if (typeof window !== 'undefined' && typeof window.__ModuleLoader__ === 'object') window.__ModuleLoader__.load({ id: 'dsh-live-browser-privacy', factory: () => api });
  else if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
