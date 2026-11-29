import { BrowserBridge } from './bridge.js';
import { resolveConfig, defaultImageDir } from './config.js';
import { createNativeControl } from './native-control.js';
import { registerRpc } from './rpc.js';
import { Config } from './schema.js';
import { registerSkills } from './skills.js';
import { registerBrowserTools, browserToolNames } from './tools.js';

export const name = 'dsh-live-browser-privacy';
export const inject = ['tools', 'webServer', 'connection'];
export { Config, defaultImageDir };

function applicationOrigins(rawOrigin) {
  const url = new URL(rawOrigin);
  const suffix = url.port === '' ? '' : `:${url.port}`;
  const loopbacks = ['127.0.0.1', 'localhost', '[::1]'];
  return [
    ...new Set([url.origin, ...loopbacks.map((host) => `${url.protocol}//${host}${suffix}`)]),
  ];
}

export function apply(ctx, config) {
  const cfg = resolveConfig(config);
  const bridge = new BrowserBridge({
    timeoutMs: cfg.commandTimeoutMs,
    applicationOrigins: () => applicationOrigins(ctx.webServer.getOrigin()),
  });
  const nativeControl = createNativeControl(ctx, bridge);

  registerBrowserTools(ctx, cfg, bridge, nativeControl);
  registerRpc(ctx, bridge);
  registerSkills(ctx);
  ctx.effect(
    () => () => {
      nativeControl.close();
      bridge.close();
    },
    'dsh-live-browser-privacy: close control and session queue',
  );
  ctx.logger.info(
    `[dsh-live-browser-privacy] ${browserToolNames().length} tools for existing session-owned sidebar tabs`,
  );
}
