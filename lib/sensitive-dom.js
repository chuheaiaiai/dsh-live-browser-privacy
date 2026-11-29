/** Semantic classification reads no field values. It is not isolation against a
 * page that copies a secret into unrelated text, state, or pixels. Kept separate
 * from the DOM-copy helpers so the fixed wait probe is entirely read-only.
 */
export function isSensitiveNode(node) {
  for (let el = node; el; el = el.parentElement || (el.getRootNode && el.getRootNode().host)) {
    if (!el.getAttribute) continue;
    const type = String(el.getAttribute('type') || el.type || '').toLowerCase();
    const ac = String(el.getAttribute('autocomplete') || '')
      .toLowerCase()
      .split(/\s+/);
    if (type === 'password' || (el.tagName === 'INPUT' && type === 'hidden')) return true;
    if (ac.some((t) => /^(?:current-password|new-password|one-time-code|username|cc-.+)$/.test(t))) return true;
    if (el.getAttribute('data-sensitive') === 'true' || el.getAttribute('aria-secret') === 'true') return true;
    if (
      /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) ||
      el.isContentEditable ||
      el.hasAttribute('contenteditable')
    ) {
      const hint = [el.getAttribute('name'), el.getAttribute('id')].filter(Boolean).join(' ');
      if (
        /(?:password|passwd|passphrase|secret|token|api[-_]?key|(?:^|[-_ ])(?:pwd|otp|pin|cvv|cvc)(?:$|[-_ ]))/i.test(
          hint,
        )
      ) return true;
    }
  }
  return false;
}

/** Guest-only helpers. The classifier is passed explicitly when serialized. */
export function createSensitiveDomHelpers(isSensitive) {
  const redacted = '[redacted]';

  // Editing a rich-text parent must not flatten sensitive descendants into an
  // unmarked text value. This predicate is used for edit guards, not blanket reads.
  const isSensitiveTree = (node) =>
    isSensitive(node) ||
    !!(node && node.querySelectorAll && Array.from(node.querySelectorAll('*')).some(isSensitive));

  // Do not mutate the live page or copy a sensitive subtree into the result.
  function cloneSafe(node, visibleOnly = false) {
    if (isSensitive(node)) return document.createTextNode(redacted);
    if (node.nodeType === 3) return node.cloneNode(false);
    if (node.nodeType !== 1 && node.nodeType !== 11) return document.createTextNode('');
    const tag = node.tagName || '';
    if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(tag)) return document.createTextNode('');
    if (visibleOnly && node.nodeType === 1) {
      const cs = (node.ownerDocument.defaultView || window).getComputedStyle(node);
      if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return document.createTextNode('');
    }
    const copy = tag === 'IFRAME' ? document.createElement('div') : node.cloneNode(false);
    for (const attr of Array.from(copy.attributes || [])) {
      if (/^on/i.test(attr.name) || attr.name.toLowerCase() === 'srcdoc') copy.removeAttribute(attr.name);
    }
    for (const child of Array.from(node.childNodes || [])) copy.appendChild(cloneSafe(child, visibleOnly));
    if (node.shadowRoot) {
      for (const child of Array.from(node.shadowRoot.childNodes)) copy.appendChild(cloneSafe(child, visibleOnly));
    }
    if (tag === 'IFRAME') {
      try {
        if (node.contentDocument && node.contentDocument.body) copy.appendChild(cloneSafe(node.contentDocument.body, visibleOnly));
      } catch {
        /* cross-origin */
      }
    }
    return copy;
  }

  function safeText(node) {
    const copy = cloneSafe(node, true);
    const text = (n) =>
      (n.nodeType === 3
        ? n.textContent || ''
        : Array.from(n.childNodes || [])
          .map(text)
          .join('') +
          (/^(?:P|DIV|SECTION|ARTICLE|HEADER|FOOTER|MAIN|ASIDE|NAV|H[1-6]|LI|UL|OL|TR|BR|OPTION)$/.test(
            n.tagName || '',
          )
            ? '\n'
            : ''));
    return text(copy);
  }

  return { redacted, isSensitiveTree, cloneSafe, safeText };
}
