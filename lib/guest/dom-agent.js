/** Installs the fixed DOM surface. Dependencies of the serialized installer
 * are passed explicitly; this function closes over no host/plugin state.
 */
export function installDomAgent(agentGlobal, createSensitiveDomHelpers, isSensitive, probeWait) {
  // Replace previous versions that had discontinued commands. This marker is
  // for versioning, not authentication against a malicious same-realm page.
  const securityVersion = 'sensitive-dom-v2';
  if (window[agentGlobal]?.securityVersion === securityVersion) return { installed: true, reused: true };
  const { redacted, isSensitiveTree, cloneSafe, safeText } = createSensitiveDomHelpers(isSensitive);
  const INTERACTIVE = new Set([
    'A',
    'BUTTON',
    'INPUT',
    'SELECT',
    'TEXTAREA',
    'SUMMARY',
    'OPTION',
    'LABEL',
  ]);
  const ROLE_BY_TAG = {
    A: 'link',
    BUTTON: 'button',
    INPUT: 'textbox',
    SELECT: 'combobox',
    TEXTAREA: 'textbox',
    IMG: 'img',
    H1: 'heading',
    H2: 'heading',
    H3: 'heading',
    H4: 'heading',
    H5: 'heading',
    H6: 'heading',
    UL: 'list',
    OL: 'list',
    LI: 'listitem',
    TABLE: 'table',
    TR: 'row',
    TD: 'cell',
    TH: 'columnheader',
    NAV: 'navigation',
    MAIN: 'main',
    ASIDE: 'complementary',
    HEADER: 'banner',
    FOOTER: 'contentinfo',
    FORM: 'form',
    DIALOG: 'dialog',
    P: 'paragraph',
  };

  const roleOf = (element) => {
    const explicit = element.getAttribute && element.getAttribute('role');
    if (explicit) return explicit;
    if (element.tagName === 'INPUT') {
      const type = (element.getAttribute('type') || 'text').toLowerCase();
      if (type === 'checkbox') return 'checkbox';
      if (type === 'radio') return 'radio';
      if (type === 'button' || type === 'submit' || type === 'reset') return 'button';
      if (type === 'search') return 'searchbox';
      if (type === 'number') return 'spinbutton';
      if (type === 'range') return 'slider';
      return 'textbox';
    }
    return ROLE_BY_TAG[element.tagName] || element.tagName.toLowerCase();
  };

  const accessibleName = (element) => {
    if (isSensitive(element)) return 'Sensitive field';
    const aria =
      element.getAttribute &&
      (element.getAttribute('aria-label') || element.getAttribute('aria-labelledby'));
    if (aria) return aria;
    if (element.tagName === 'INPUT' || element.tagName === 'TEXTAREA') {
      if (element.labels && element.labels.length > 0) return safeText(element.labels[0]).trim();
      return (element.getAttribute('placeholder') || element.getAttribute('title') || '').trim();
    }
    if (element.tagName === 'IMG') return (element.getAttribute('alt') || '').trim();
    return safeText(element).trim().replace(/\s+/g, ' ').slice(0, 120);
  };

  /** A zero-height block can still have a non-zero width. */
  const isVisible = (element) => {
    if (!element.isConnected) return false;
    const style = getComputedStyle(element);
    if (style.visibility === 'hidden' || style.display === 'none' || style.opacity === '0') return false;
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    return true;
  };

  const clickable = (element) =>
    element.closest(
      'a,button,input,select,textarea,summary,label,[role="button"],[role="link"],[role="checkbox"],[role="radio"],[role="tab"],[onclick]',
    );

  /** Stable ref per element for the lifetime of one snapshot. */
  const refFor = (element) => {
    if (!element.__dshRef) {
      const next = (window.__dshRefSeq || 0) + 1;
      window.__dshRefSeq = next;
      element.__dshRef = `e${next}`;
      (window.__dshRefs = window.__dshRefs || {})[element.__dshRef] = element;
    }
    return element.__dshRef;
  };

  /** Keeping only one snapshot's worth of refs bounds retained nodes on SPAs. */
  const resetRefs = () => {
    const previous = window.__dshRefs;
    if (previous) {
      for (const element of Object.values(previous)) {
        if (element && typeof element === 'object') element.__dshRef = undefined;
      }
    }
    window.__dshRefs = {};
    window.__dshRefSeq = 0;
  };

  const elementFor = (ref) => {
    const found = (window.__dshRefs || {})[ref];
    // Refuse detached refs and nodes from a previous document instance.
    if (found === undefined) return undefined;
    if (found.isConnected !== true) return undefined;
    if (found.ownerDocument !== document) return undefined;
    return found;
  };

  const buildSnapshot = (maxNodes) => {
    resetRefs();
    const nodes = [];
    const root = document.body || document.documentElement;
    if (!root) return nodes;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT, {
      acceptNode: (element) => {
        const tag = element.tagName;
        if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT' || tag === 'TEMPLATE') return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    let element = root;
    let scanned = 0;
    while (element && nodes.length < maxNodes && scanned < maxNodes * 12) {
      scanned += 1;
      if (isVisible(element) && element !== document.body) {
        const role = roleOf(element);
        const text = accessibleName(element);
        const interactive = INTERACTIVE.has(element.tagName) || clickable(element) !== null;
        if (interactive || text !== '' || role === 'heading') {
          nodes.push({
            ref: refFor(element),
            role,
            name: text,
            tag: element.tagName.toLowerCase(),
            disabled: element.disabled === true || element.getAttribute('aria-disabled') === 'true',
            ...(element.tagName === 'INPUT' || element.tagName === 'TEXTAREA'
              ? {
                value: isSensitive(element)
                  ? redacted
                  : String(element.value ?? '').slice(0, 200),
                inputType: (element.getAttribute('type') || 'text').toLowerCase(),
              }
              : {}),
          });
        }
      }
      element = walker.nextNode();
    }
    return nodes;
  };

  const centreOf = (element) => {
    element.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const rect = element.getBoundingClientRect();
    return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
  };

  const describe = (element, sensitive = false) => {
    const ref = element ? refFor(element) : undefined;
    const role = element ? roleOf(element) : undefined;
    let name = '';
    if (sensitive) name = 'Sensitive field';
    else if (element) name = accessibleName(element);
    const tag = element ? element.tagName.toLowerCase() : undefined;
    return { ref, role, name, tag };
  };

  const resolveTarget = (params) => {
    if (params && params.ref) {
      const byRef = elementFor(params.ref);
      if (!byRef) throw new Error(`快照引用已失效：${params.ref}（请重新调用 browser_snapshot）`);
      return byRef;
    }
    if (params && typeof params.selector === 'string' && params.selector !== '') {
      const found = document.querySelector(params.selector);
      if (!found) throw new Error(`找不到元素：${params.selector}`);
      return found;
    }
    if (params && Number.isFinite(params.x) && Number.isFinite(params.y)) {
      const hit = document.elementFromPoint(params.x, params.y);
      if (!hit) throw new Error(`该坐标没有元素：${params.x},${params.y}`);
      return hit;
    }
    return undefined;
  };

  const dispatchMouse = (element, type, point) => {
    const target = element || document.elementFromPoint(point.x, point.y) || document.body;
    target.dispatchEvent(
      new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        composed: true,
        view: window,
        clientX: point.x,
        clientY: point.y,
        button: 0,
        buttons: type === 'mousedown' ? 1 : 0,
      }),
    );
    return target;
  };

  // Frameworks may listen to pointer rather than mouse events. Both families
  // are sent in the order a real device produces.
  const dispatchPointer = (element, type, point) => {
    const target = element || document.elementFromPoint(point.x, point.y) || document.body;
    const init = {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
      clientX: point.x,
      clientY: point.y,
      button: type === 'pointermove' ? -1 : 0,
      buttons: type === 'pointerdown' ? 1 : 0,
      pointerId: 1,
      pointerType: 'mouse',
      isPrimary: true,
    };
    let event;
    try {
      event = new PointerEvent(type, init);
    } catch {
      // Older engines without PointerEvent still fire listeners by event type.
      event = new MouseEvent(type, init);
    }
    target.dispatchEvent(event);
    return target;
  };

  const modifierOf = (key) => ({
    shiftKey: key.startsWith('Shift+'),
    ctrlKey: key.startsWith('Control+') || key.startsWith('Ctrl+'),
    altKey: key.startsWith('Alt+'),
    metaKey: key.startsWith('Meta+'),
  });
  const baseKeyOf = (raw) => raw.replace(/^(?:Shift|Control|Ctrl|Alt|Meta)\+/u, '');

  /** The attribute also supports DOM implementations without the property. */
  const isContentEditableHost = (element) => {
    if (!element || element.nodeType !== 1) return false;
    if (element.isContentEditable === true) return true;
    const attribute = element.getAttribute && element.getAttribute('contenteditable');
    if (attribute === null || attribute === undefined) return false;
    const value = String(attribute).toLowerCase();
    return value === '' || value === 'true' || value === 'plaintext-only';
  };

  const isEditable = (element) => {
    if (!element || element.nodeType !== 1) return false;
    if (isContentEditableHost(element)) return true;
    if (element.tagName === 'TEXTAREA') return element.readOnly !== true && element.disabled !== true;
    if (element.tagName === 'INPUT') {
      const type = (element.getAttribute('type') || 'text').toLowerCase();
      const textual = ['text', 'search', 'url', 'tel', 'email', 'password', 'number'];
      return textual.includes(type) && element.readOnly !== true && element.disabled !== true;
    }
    return false;
  };

  /** Write a value the way typing does, through the prototype setter. */
  const writeValue = (element, next) => {
    if (isContentEditableHost(element)) {
      element.textContent = next;
      element.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      return next;
    }
    const proto =
      element.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) setter.call(element, next);
    else element.value = next;
    element.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    return next;
  };

  /** Return the new value or null when the key is not an editing key. */
  const applyEditKey = (element, key, modifiers) => {
    if (!isEditable(element)) return null;
    const isContent = isContentEditableHost(element);
    const current = isContent ? String(element.textContent ?? '') : String(element.value ?? '');
    // Edits apply at the end (the usual "type then press Backspace" contract).
    if (key === 'Backspace') return writeValue(element, current.slice(0, -1));
    if (key === 'Delete') return writeValue(element, current);
    if (key === 'Enter') {
      if (element.tagName === 'TEXTAREA' || isContent) return writeValue(element, `${current}\n`);
      return null;
    }
    if (
      key.length === 1 &&
      (modifiers.ctrlKey || modifiers.metaKey) &&
      (key === 'a' || key === 'A')
    ) {
      return writeValue(element, '');
    }
    if (key.length === 1 && !modifiers.ctrlKey && !modifiers.metaKey) return writeValue(element, current + key);
    return null;
  };

  const agent = {
    version: 1,
    securityVersion,

    /** Page identity plus viewport geometry. */
    state() {
      return {
        url: location.href,
        title: document.title,
        readyState: document.readyState,
        viewport: {
          width: window.innerWidth,
          height: window.innerHeight,
          scrollX: Math.round(window.scrollX),
          scrollY: Math.round(window.scrollY),
          scrollWidth: Math.max(
            document.documentElement.scrollWidth,
            document.body ? document.body.scrollWidth : 0,
          ),
          scrollHeight: Math.max(
            document.documentElement.scrollHeight,
            document.body ? document.body.scrollHeight : 0,
          ),
        },
      };
    },

    /** Accessibility-style node list with stable refs. */
    snapshot(params) {
      const maxNodes = Math.min(Math.max(Number(params && params.maxNodes) || 400, 1), 2000);
      return { ...this.state(), nodes: buildSnapshot(maxNodes) };
    },

    /** Visible text, optionally scoped to a selector. */
    readText(params) {
      const scope =
        params && params.selector ? document.querySelector(params.selector) : document.body;
      if (!scope) throw new Error(`找不到元素：${params.selector}`);
      const text = safeText(scope)
        .replace(/\n{3,}/g, '\n\n')
        .trim();
      const limit = Math.min(Math.max(Number(params && params.maxChars) || 12000, 1), 200000);
      return { text: text.slice(0, limit), truncated: text.length > limit, length: text.length };
    },

    /** Scroll by a delta, or to an element. */
    scroll(params) {
      const target = params && (params.ref || params.selector) ? resolveTarget(params) : undefined;
      if (target !== undefined) {
        target.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      } else {
        window.scrollBy(Number(params && params.dx) || 0, Number(params && params.dy) || 0);
      }
      return this.state();
    },

    /** Click by ref, selector or viewport coordinate. */
    click(params) {
      const element = resolveTarget(params);
      if (!element) throw new Error('缺少点击目标：请提供 ref、selector 或 x/y');
      const sensitive = isSensitiveTree(element);
      if (element.disabled === true) throw new Error(`元素已禁用：${element.tagName || ''}`);
      const point =
        params && Number.isFinite(params.x) && Number.isFinite(params.y)
          ? { x: params.x, y: params.y }
          : centreOf(element);
      element.focus({ preventScroll: true });
      dispatchPointer(element, 'pointerover', point);
      dispatchPointer(element, 'pointerenter', point);
      dispatchPointer(element, 'pointerdown', point);
      dispatchMouse(element, 'mousedown', point);
      dispatchPointer(element, 'pointerup', point);
      dispatchMouse(element, 'mouseup', point);
      // HTMLElement.click() runs activation (links, forms, checkboxes).
      let activated = false;
      if (typeof element.click === 'function') {
        element.click();
        activated = true;
      }
      if (!activated) dispatchMouse(element, 'click', point);
      const link = element.closest && element.closest('a');
      return {
        clicked: describe(element, sensitive),
        ...(link && link.href ? { href: link.href } : {}),
        ...this.state(),
      };
    },

    /** Hover an element by ref, selector or coordinate. */
    hover(params) {
      const element = resolveTarget(params);
      if (!element) throw new Error('缺少悬停目标：请提供 ref、selector 或 x/y');
      const point =
        params && Number.isFinite(params.x) && Number.isFinite(params.y)
          ? { x: params.x, y: params.y }
          : centreOf(element);
      dispatchPointer(element, 'pointerover', point);
      dispatchPointer(element, 'pointerenter', point);
      dispatchPointer(element, 'pointermove', point);
      dispatchMouse(element, 'mouseover', point);
      dispatchMouse(element, 'mouseenter', point);
      dispatchMouse(element, 'mousemove', point);
      return { hovered: point };
    },

    /** Type into a field, replacing its current value by default. */
    type(params) {
      const element = resolveTarget(params);
      if (!element) throw new Error('缺少输入目标：请提供 ref、selector 或 x/y');
      const sensitive = isSensitiveTree(element);
      const text = String(params && params.text !== undefined ? params.text : '');
      const clear = !params || params.clear !== false;
      const editable = isContentEditableHost(element);
      if (editable && !clear && sensitive && !isSensitive(element)) {
        throw new Error('Target the sensitive field directly; do not flatten its container');
      }
      if (!editable && !('value' in element)) {
        throw new Error(
          `该元素不能输入文本：${element.tagName}（只支持 input / textarea / contenteditable）`,
        );
      }

      element.focus({ preventScroll: true });
      if (editable) {
        // Rich editors write text nodes and observe normal input events.
        element.textContent = clear ? text : String(element.textContent ?? '') + text;
      } else {
        const proto =
          element instanceof HTMLTextAreaElement
            ? HTMLTextAreaElement.prototype
            : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
        setter.call(element, clear ? text : String(element.value ?? '') + text);
      }
      element.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      element.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
      return {
        typed: text.length,
        value:
          sensitive || isSensitive(element)
            ? redacted
            : String(
              element.value !== undefined
                ? element.value
                : cloneSafe(element, true).textContent || '',
            ).slice(0, 200),
        target: describe(element, sensitive),
      };
    },

    /** Send a key to the focused element or a specific target. The effect of
     * an editing key is applied here because page events lack OS defaults.
     */
    press(params) {
      const raw = String(params && params.key ? params.key : '');
      if (raw === '') throw new Error('key 不能为空');
      const key = baseKeyOf(raw);
      const modifiers = modifierOf(raw);
      const element =
        params && (params.ref || params.selector) ? resolveTarget(params) : document.activeElement;
      const target = element || document.body;
      const sensitive = isSensitiveTree(target);
      if (isEditable(target) && sensitive && !isSensitive(target)) {
        throw new Error('Target the sensitive field directly; do not flatten its container');
      }
      if (target && target.focus) target.focus({ preventScroll: true });
      const init = { key, bubbles: true, cancelable: true, composed: true, ...modifiers };
      target.dispatchEvent(new KeyboardEvent('keydown', init));
      target.dispatchEvent(new KeyboardEvent('keypress', init));

      let edited = null;
      if (isEditable(target)) edited = applyEditKey(target, key, modifiers);

      target.dispatchEvent(new KeyboardEvent('keyup', init));
      if (key === 'Enter' && !modifiers.shiftKey) {
        const form = target.closest && target.closest('form');
        if (form) {
          if (typeof form.requestSubmit === 'function') form.requestSubmit();
          else form.submit();
        }
      }
      return {
        pressed: sensitive || isSensitive(target) ? redacted : raw,
        target: describe(target, sensitive),
        ...(edited === null
          ? {}
          : { edited: sensitive || isSensitive(target) ? redacted : edited }),
      };
    },

    /** Choose an option in a <select>. */
    select(params) {
      const element = resolveTarget(params);
      if (!element) throw new Error('缺少下拉目标：请提供 ref 或 selector');
      if (element.tagName !== 'SELECT') throw new Error(`目标不是 SELECT：${element.tagName}`);
      const sensitive = isSensitiveTree(element);
      let wantedValue = '';
      if (params && params.value !== undefined) wantedValue = params.value;
      else if (params && params.label) wantedValue = params.label;
      const wanted = String(wantedValue);
      let matched = false;
      for (const option of element.options) {
        const hit = option.value === wanted || (option.text || '').trim() === wanted;
        if (hit) {
          element.value = option.value;
          matched = true;
          break;
        }
      }
      if (!matched) throw new Error('没有匹配的选项');
      element.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      element.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
      if (sensitive || isSensitive(element)) return { value: redacted, label: redacted };
      return {
        value: element.value,
        label: safeText(element.options[element.selectedIndex] || element).trim(),
      };
    },

    /** Compatibility observation only; real waits use the dedicated Host-paced path. */
    wait(params) {
      return probeWait(params, isSensitive);
    },
  };

  // Event handlers/setters on sensitive fields can throw errors containing
  // their value. Keep those errors inside the page before serialization.
  for (const method of ['type', 'press', 'select', 'click']) {
    const operation = agent[method];
    agent[method] = function (params) {
      const element =
        method === 'press' && !(params && (params.ref || params.selector))
          ? document.activeElement
          : resolveTarget(params);
      const sensitive = isSensitiveTree(element);
      try {
        return operation.call(this, params);
      } catch (error) {
        if (sensitive || isSensitive(element)) throw new Error('Sensitive field operation failed');
        throw error;
      }
    };
  }
  window[agentGlobal] = agent;
  return { installed: true, reused: false };
}
