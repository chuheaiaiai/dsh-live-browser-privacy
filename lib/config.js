/** Dependency-free resolved plugin settings shared by the tool and host layers. */
import { homedir } from 'node:os';
import { join } from 'node:path';

/** Hard ceilings independent of the public settings form. */
export const CEILINGS = {
  maxSnapshotNodes: 5000,
  maxTextChars: 200_000,
  waitTimeoutMs: 300_000,
  commandTimeoutMs: 300_000,
};

/** Dedicated local storage; do not reuse the old edition's report directory. */
export const defaultImageDir = () =>
  join(
    process.env.DSH_HOME || join(homedir(), '.dsh'),
    'storages',
    'dsh-live-browser-privacy',
    'images',
  );

export function clampNumber(value, fallback, min, max) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(Math.max(Math.round(number), min), max);
}

export function resolveConfig(raw = {}) {
  const config = raw ?? {};
  return {
    confirmSensitive: config.confirmSensitive !== false,
    commandTimeoutMs: clampNumber(
      config.commandTimeoutMs,
      30_000,
      1_000,
      CEILINGS.commandTimeoutMs,
    ),
    openPanelWaitMs: clampNumber(config.openPanelWaitMs, 8_000, 500, 60_000),
    maxSnapshotNodes: clampNumber(config.maxSnapshotNodes, 400, 1, CEILINGS.maxSnapshotNodes),
    maxTextChars: clampNumber(config.maxTextChars, 12_000, 1, CEILINGS.maxTextChars),
    waitTimeoutMs: clampNumber(config.waitTimeoutMs, 10_000, 50, CEILINGS.waitTimeoutMs),
    imageDir:
      (typeof config.imageDir === 'string' ? config.imageDir.trim() : '') || defaultImageDir(),
    autoOpenPanel: config.autoOpenPanel !== false,
  };
}
