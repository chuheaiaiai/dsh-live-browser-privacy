/** Fixed synchronous observation; no DOM writes, timers, listeners or guest
 * installation. DOM reads are still exposed to same-realm page getters.
 */
export function probeWait(params, isSensitive) {
  const textOf = (node) => {
    if (isSensitive(node)) return '[redacted]';
    if (node.nodeType === 3) return node.textContent || '';
    if (node.nodeType !== 1 && node.nodeType !== 11) return '';
    const tag = node.tagName || '';
    if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(tag)) return '';
    if (node.nodeType === 1) {
      const style = (node.ownerDocument?.defaultView || window).getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return '';
    }
    let text = Array.from(node.childNodes || [])
      .map(textOf)
      .join('');
    if (node.shadowRoot) {
      text += Array.from(node.shadowRoot.childNodes || [])
        .map(textOf)
        .join('');
    }
    if (tag === 'IFRAME') {
      try {
        if (node.contentDocument?.body) text += textOf(node.contentDocument.body);
      } catch {
        /* cross-origin */
      }
    }
    return (
      text +
      (/^(?:P|DIV|SECTION|ARTICLE|HEADER|FOOTER|MAIN|ASIDE|NAV|H[1-6]|LI|UL|OL|TR|BR|OPTION|IFRAME)$/.test(
        tag,
      )
        ? '\n'
        : '')
    );
  };

  const selector = typeof params?.selector === 'string' ? params.selector : '';
  const text = typeof params?.text === 'string' ? params.text : '';
  let matched = true;
  if (selector !== '') {
    const found = document.querySelector(selector);
    matched = !!found;
    if (found && params?.state === 'visible') {
      if (!found.isConnected) matched = false;
      else {
        const style = getComputedStyle(found);
        if (style.visibility === 'hidden' || style.display === 'none' || style.opacity === '0') matched = false;
        else {
          const rect = found.getBoundingClientRect();
          matched = rect.width > 0 && rect.height > 0;
        }
      }
    }
  } else if (text !== '') matched = (document.body ? textOf(document.body) : '').includes(text);
  return {
    matched,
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
}
