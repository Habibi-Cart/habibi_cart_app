const { randomUUID } = require('node:crypto');
const { mkdir, readFile, rename, rm, writeFile } = require('node:fs/promises');
const path = require('node:path');

const MAX_LIBRARY_BYTES = 64 * 1024 * 1024;

function createLibraryStorage(filePath) {
  let queue = Promise.resolve();
  const serialize = op => {
    const next = queue.then(op);
    queue = next.catch(() => {});
    return next;
  };

  return {
    read: () => serialize(async () => {
      try {
        return await readFile(filePath, 'utf8');
      } catch (err) {
        if (err && err.code === 'ENOENT') return null;
        throw err;
      }
    }),
    write: value => serialize(async () => {
      if (typeof value !== 'string') throw new Error('Invalid library payload.');
      if (Buffer.byteLength(value, 'utf8') > MAX_LIBRARY_BYTES) {
        throw new Error('Saved library exceeds the maximum 64 MB desktop storage limit.');
      }
      await mkdir(path.dirname(filePath), { recursive: true });
      const temp = `${filePath}.${randomUUID()}.tmp`;
      try {
        await writeFile(temp, value, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
        await rename(temp, filePath);
      } finally {
        await rm(temp, { force: true }).catch(() => {});
      }
      return true;
    }),
    remove: () => serialize(async () => {
      await rm(filePath, { force: true });
      return true;
    })
  };
}

module.exports = { createLibraryStorage, MAX_LIBRARY_BYTES };
