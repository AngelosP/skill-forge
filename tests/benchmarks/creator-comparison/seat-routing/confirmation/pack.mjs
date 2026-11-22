import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual as equal } from 'node:util';
import { nativeGuards as guard } from '../../claude-native.mjs';

const files = ['prompt.txt', 'input.json', 'expected.json'];
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

export function publicPin(version, rows, read) {
  return { version, cases: rows.map(row => {
    const [prompt, input, key] = read(row);
    return { ...row, promptSha256: sha(prompt), inputSha256: sha(input), keySha256: sha(key) };
  }) };
}

// Compare across IDs, not just matching positions. Negative keys all encode null.
export function assertFresh(pin, prior = { cases: [] }) {
  for (const field of ['promptSha256', 'inputSha256', 'keySha256']) {
    const hashes = p => p.cases.filter(r => field !== 'keySha256' || r.kind !== 'negative').map(r => {
      if (typeof r[field] !== 'string' || !/^[0-9a-f]{64}$/.test(r[field])) throw Error(`invalid ${field}`);
      return r[field];
    });
    const seen = new Set(hashes(prior));
    for (const h of hashes(pin)) {
      if (seen.has(h)) throw Error(`reused ${field}`);
      seen.add(h);
    }
  }
  return true;
}

export function verifyPin(version, rows, read, pin) {
  const actual = publicPin(version, rows, read);
  if (!equal(actual, pin)) throw Error('sealed manifest mismatch');
  return assertFresh(actual);
}

function privateDir(root) {
  const dir = guard.directory(root);
  guard.privateLocation(dir);
  if (process.platform === 'win32') guard.requirePrivate(dir);
  else {
    const s = fs.lstatSync(dir);
    if (s.uid !== process.getuid() || (s.mode & 0o077)) throw Error('operator-private directory required');
  }
  return dir;
}

function entries(dir, expected) {
  if (!equal(fs.readdirSync(dir).sort(), [...expected].sort())) throw Error('unexpected pack entries');
}

export function sealedPack(version, schedule, render) {
  function verify(root, pin) {
    const dir = privateDir(root), rows = schedule();
    entries(dir, rows.map(r => r.id));
    return verifyPin(version, rows, ({ id }) => {
      const folder = guard.directory(path.join(dir, id));
      entries(folder, files);
      return files.map(f => guard.bytes(path.join(folder, f), 65536));
    }, pin);
  }

  function prepare(root) {
    try { guard.directory(root); } catch (e) {
      if (e.code !== 'ENOENT' || path.basename(root).startsWith('.')) throw e;
      privateDir(path.dirname(root));
      fs.mkdirSync(root, { mode: 0o700 });
    }
    const dir = privateDir(root);
    if (fs.readdirSync(dir).length) throw Error('empty private root required');
    const pin = publicPin(version, schedule(), row => {
      const folder = path.join(dir, row.id);
      fs.mkdirSync(folder, { mode: 0o700 });
      const parts = render(row);
      files.forEach((f, i) => fs.writeFileSync(path.join(folder, f), parts[i], { flag: 'wx', mode: 0o600 }));
      return parts;
    });
    verify(dir, pin);
    return pin;
  }
  return { prepare, verify };
}
