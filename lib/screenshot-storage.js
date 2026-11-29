/** Private local storage only: no page-derived name, listing, upload, or deletion. */
import { randomUUID } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { defaultImageDir } from './config.js';
import { validateNativePng } from './native-png.js';
import { ownData, toolError } from './public-results.js';
import { validateNewFileInside, writeNewFileInside } from './safe-file-write.js';

export function saveScreenshot(captured, imageDir = defaultImageDir()) {
  let png;
  let bytes;
  try {
    const dataUrl = ownData(captured, 'dataUrl');
    png = validateNativePng({
      dataUrl,
      width: ownData(captured, 'width'),
      height: ownData(captured, 'height'),
    });
    bytes = Buffer.from(dataUrl.slice('data:image/png;base64,'.length), 'base64');
  } catch {
    throw toolError('CAPTURE_INVALID_PNG');
  }
  try {
    if (typeof imageDir !== 'string' || !isAbsolute(imageDir)) throw toolError('CAPTURE_STORAGE_FAILED');
    const root = resolve(imageDir);
    const path = `${randomUUID()}.png`;
    const target = join(root, path);
    // This admission creates missing directories as 0700, denies links and
    // checks containment. Recheck immediately when opening a fresh 0600 file.
    validateNewFileInside(root, target);
    if (process.platform !== 'win32') {
      const stat = lstatSync(root);
      if (
        !stat.isDirectory() ||
        stat.isSymbolicLink() ||
        stat.mode % 0o100 !== 0 ||
        stat.uid !== process.getuid()
      ) {
        throw toolError('CAPTURE_STORAGE_FAILED');
      }
    }
    // Windows inherits the ACL of the configured user-private directory.
    // Never chmod, overwrite, scan or unlink a directory entry.
    writeNewFileInside(root, target, bytes);
    return { path, ...png, format: 'png' };
  } catch {
    throw toolError('CAPTURE_STORAGE_FAILED');
  }
}
