import { installDomAgent } from './guest/dom-agent.js';
import { probeWait } from './guest/wait-probe.js';
import { createSensitiveDomHelpers, isSensitiveNode } from './sensitive-dom.js';

export const AGENT_GLOBAL = '__dshBrowserAgent';

// Only static, lintable functions go here. The guest has no module loader for
// these imports; supply every non-platform dependency as a function argument.
const sourceOf = (fn) => `(${Function.prototype.toString.call(fn)})`;

/** Standalone synchronous probe delivered by the authenticated source RPC. */
export const WAIT_PROBE_SOURCE = `(params => ${sourceOf(probeWait)}(params, ${sourceOf(isSensitiveNode)}))`;

/** Install the fixed DOM surface through the owned native webview. */
export const AGENT_SOURCE = `${sourceOf(installDomAgent)}(${[
  JSON.stringify(AGENT_GLOBAL),
  sourceOf(createSensitiveDomHelpers),
  sourceOf(isSensitiveNode),
  sourceOf(probeWait),
].join(', ')})`;
