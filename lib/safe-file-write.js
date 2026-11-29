// Reused from this workspace's earlier reviewed browser-plugin security helper;
// not a new filesystem mechanism. See its explicit local-directory-race limitation.
import { closeSync, lstatSync, mkdirSync, openSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, parse, relative, resolve, sep } from 'node:path';

// These checks reject ordinary symlink/junction escapes and wx prevents final-name
// replacement races. Node has no portable openat directory-handle API: a hostile
// local process renaming ancestor directories is NOT completely isolated by this.
function absolutePath(path) {
  if (typeof path !== 'string' || !isAbsolute(path) || path.includes('\0')) throw new Error('An absolute file path is required');
  const result = resolve(path);
  if (process.platform === 'win32') {
    if (result.startsWith('\\\\')) throw new Error('UNC and device paths are not supported');
    for (const part of result.slice(parse(result).root.length).split(sep)) {
      if (
        /[<>:"|?*\x00-\x1f]/.test(part) ||
        /[. ]$/.test(part) ||
        /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)
      ) throw new Error('Unsafe Windows path component');
    }
  }
  return result;
}
function ensureDirectory(directory) {
  const parent = dirname(directory);
  if (parent !== directory) ensureDirectory(parent);
  let stat;
  try {
    stat = lstatSync(directory);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    try {
      mkdirSync(directory, { mode: 0o700 });
    } catch (mkdirError) {
      if (mkdirError.code !== 'EEXIST') throw mkdirError;
    }
    stat = lstatSync(directory);
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('File parent must be a real directory, not a link');
}
function inside(root, target) {
  const rel = relative(root, target);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}
/** Validate/create parent directories, reject links, and require a fresh target name.
 * This is admission only; the writer MUST still use exclusive creation.
 */
export function validateNewFileInside(root, target) {
  const directory = absolutePath(root);
  const file = absolutePath(target);
  if (!inside(directory, file)) throw new Error('File must be strictly inside the configured directory');
  ensureDirectory(dirname(file));
  if (!inside(realpathSync(directory), resolve(realpathSync(dirname(file)), parse(file).base))) throw new Error('File resolves outside the configured directory');
  try {
    lstatSync(file);
  } catch (error) {
    if (error.code === 'ENOENT') return file;
    throw error;
  }
  throw new Error('Refusing to overwrite an existing file or link');
}
/** Synchronous exclusive write; returns the absolute path. No fixed .part file.
 * On an I/O failure a partial NEW file may remain; never unlink an untrusted name.
 */
export function writeNewFile(target, bytes) {
  const file = absolutePath(target);
  ensureDirectory(dirname(file));
  const fd = openSync(file, 'wx', 0o600);
  try {
    writeFileSync(fd, bytes);
  } finally {
    closeSync(fd);
  }
  return file;
}
/** Same writer with an explicit root constraint, checked again immediately before open. */
export function writeNewFileInside(root, target, bytes) {
  return writeNewFile(validateNewFileInside(root, target), bytes);
}
