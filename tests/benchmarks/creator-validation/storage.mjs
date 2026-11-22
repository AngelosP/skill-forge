import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { nativeGuards as g } from '../creator-comparison/claude-native.mjs';
import { canonical, digest, fields, hex, need, sha256, SOURCE_FILES, validateRegistration, validateLock } from './protocol.mjs';

export const PUBLIC = path.dirname(fileURLToPath(import.meta.url));
const verifiedRecords = new Map(), verifiedRoots = new Map();
const sameIdentity = (a, b) => a.ino !== 0n && a.ino === b.ino && a.dev === b.dev && a.birthtimeNs === b.birthtimeNs;
function freeze(value) {
  if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
}
function verifiedBytes(file, max, privateFile = true) {
  const key = `${privateFile}:${file}`, previous = verifiedRecords.get(key);
  const identity = fs.lstatSync(file, { bigint: true });
  if (!previous && privateFile) g.requirePrivate(file);
  need(sameIdentity(identity, fs.lstatSync(file, { bigint: true })), 'Verified run record changed');
  const bytes = g.bytes(file, max);
  need(sameIdentity(identity, fs.lstatSync(file, { bigint: true })), 'Verified run record changed');
  if (previous) {
    need(sameIdentity(previous.identity, identity) && bytes.equals(previous.bytes), 'Verified run record changed');
    return previous;
  }
  const entry = { identity, bytes };
  verifiedRecords.set(key, entry);
  return entry;
}
export function readVerifiedJson(file, max = 2 * 1024 * 1024, privateFile = true) {
  const entry = verifiedBytes(file, max, privateFile);
  if (!entry.value) {
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(entry.bytes));
    need(entry.bytes.equals(canonical(value)), 'Noncanonical JSON record');
    entry.value = freeze(value);
  }
  return entry.value;
}
function verifiedRoot(dir) {
  const root = g.directory(dir);
  g.privateLocation(root);
  const identity = fs.lstatSync(root, { bigint: true }), previous = verifiedRoots.get(root);
  if (previous) need(sameIdentity(previous, identity), 'Verified run root changed');
  else {
    g.requirePrivate(root);
    need(sameIdentity(identity, fs.lstatSync(root, { bigint: true })), 'Verified run root changed');
    verifiedRoots.set(root, identity);
  }
  return root;
}
export function privateDirectory(dir) {
  const root = g.directory(dir);
  g.privateLocation(root);
  g.requirePrivate(root);
  return root;
}
export function readJson(file, max = 2 * 1024 * 1024, privateFile = true) {
  if (privateFile) g.requirePrivate(file);
  const bytes = g.bytes(file, max), value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  need(bytes.equals(canonical(value)), 'Noncanonical JSON record');
  return value;
}
export function readPrivateBytes(file, max = 1024 * 1024) {
  g.directory(path.dirname(file));
  g.requirePrivate(file);
  return g.bytes(file, max);
}
export function writeNew(file, value) {
  writeNewFiles([[file, canonical(value)]]);
}
export function writeNewFiles(entries) {
  need(entries.length > 0 && entries.length <= 16 && new Set(entries.map(([file]) => file)).size === entries.length &&
    entries.every(([, bytes]) => Buffer.isBuffer(bytes)), 'Invalid private write batch');
  const opened = [];
  try {
    for (const [file, bytes] of entries) {
      const directory = g.directory(path.dirname(file));
      g.privateLocation(directory);
      const parent = fs.lstatSync(directory, { bigint: true }), fd = fs.openSync(file, 'wx', 0o600);
      const entry = { file, bytes, directory, parent, fd };
      opened.push(entry);
      entry.original = fs.fstatSync(fd, { bigint: true });
    }
    // Files remain empty until the entire batch and every parent passes ACL inspection.
    g.requirePrivate(...new Set(opened.flatMap(({ file, directory }) => [directory, file])));
    for (const { file, bytes, directory, parent, fd, original } of opened) {
      need(sameIdentity(original, fs.lstatSync(file, { bigint: true })) && original.nlink === 1n &&
        sameIdentity(parent, fs.lstatSync(directory, { bigint: true })), 'Record identity changed');
      fs.writeFileSync(fd, bytes);
      fs.fsyncSync(fd);
      need(sameIdentity(original, fs.lstatSync(file, { bigint: true })) && fs.fstatSync(fd, { bigint: true }).nlink === 1n &&
        sameIdentity(parent, fs.lstatSync(directory, { bigint: true })), 'Record or parent identity changed');
    }
  } finally { for (const { fd } of opened) fs.closeSync(fd); }
}
export function makePrivate(dir) {
  fs.mkdirSync(dir);
  return privateDirectory(dir);
}
export function makePrivateDirectories(paths) {
  need(paths.length > 0 && paths.length <= 32, 'Invalid directory batch');
  for (const dir of paths) { fs.mkdirSync(dir); g.privateLocation(g.directory(dir)); }
  g.requirePrivate(...paths);
}
export function verifySources(registration) {
  for (const file of SOURCE_FILES) {
    need(sha256(g.bytes(path.resolve(PUBLIC, file), 2 * 1024 * 1024)) === registration.sources[file],
      'Registered source changed');
  }
}
export function readRegistration(expectedDigest) {
  need(hex(expectedDigest), 'Registration digest required');
  const value = validateRegistration(readVerifiedJson(path.join(PUBLIC, 'registration.json'), 4 * 1024 * 1024, false));
  need(value.registrationDigest === expectedDigest, 'Different fixed public registration');
  verifySources(value);
  const snapshots = readVerifiedJson(path.join(PUBLIC, 'source-snapshots.json'), 2 * 1024 * 1024, false);
  for (const arm of ['baseline', 'candidate']) {
    const pin = snapshots.creators?.[arm], creator = value.creators[arm];
    need(pin?.snapshotSha256 === creator.snapshotSha256 && pin.commit === creator.revision && pin.gitTree === creator.tree &&
      pin.files.length === Object.keys(creator.files).length && pin.files.every(file => creator.files[file.path] === file.sha256),
    'Provisioned creator snapshot differs from registration');
  }
  const commitment = readVerifiedJson(path.join(PUBLIC, 'commitment.json'), 2 * 1024 * 1024, false);
  need(commitment.schema === 1 && commitment.study === 'creator-validation-17' &&
    digest(commitment.cases) === digest(value.cases) && commitment.corpusDigest === value.exclusionDigest,
  'Case custody commitment differs from registration');
  return value;
}
export function disjointPaths(a, b) {
  const inside = (parent, child) => {
    const relative = path.relative(parent, child);
    return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep));
  };
  return !inside(a, b) && !inside(b, a);
}
export function readRun(root, expectedDigest) {
  root = verifiedRoot(root);
  const registration = readRegistration(expectedDigest);
  need(digest(readVerifiedJson(path.join(root, 'registration.json'), 4 * 1024 * 1024)) === digest(registration),
    'Private registration differs');
  const operator = readVerifiedJson(path.join(root, 'operator.json'));
  fields(operator, ['schema', 'registrationDigest', 'creatorRoots', 'nodePath', 'runtimePath', 'custodyRoot']);
  fields(operator.creatorRoots, ['baseline', 'candidate', 'anthropic']);
  need(operator.schema === 1 && operator.registrationDigest === expectedDigest &&
    [...Object.values(operator.creatorRoots), operator.nodePath, operator.runtimePath, operator.custodyRoot]
      .every(p => typeof p === 'string' && path.isAbsolute(p)), 'Invalid private operator configuration');
  need([operator.custodyRoot, ...Object.values(operator.creatorRoots)].every(p => disjointPaths(root, p)),
    'Run root overlaps custody or creator sources');
  return { root, registration, operator };
}
export function pathsFor(root, slot) {
  const base = path.join(root, 'slots', slot.slotId);
  return {
    base, workspace: path.join(base, 'workspace'), native: path.join(base, 'native'),
    record: path.join(base, 'author-record'), sandbox: path.join(base, 'sandbox'), temp: path.join(base, 'tmp'),
    output: path.join(base, 'seat-rotation'),
    reservation: path.join(root, 'reservations', `${slot.slotId}.json`),
    receipt: path.join(root, 'receipts', `${slot.slotId}.json`),
  };
}
export function readAuthorLock(root, registration) {
  return validateLock(readVerifiedJson(path.join(root, 'author-lock.json')), registration);
}
export function anthropicOffering(root) {
  return Object.fromEntries([...g.offering(g.directory(root), 'skill-creator')].map(([name, bytes]) => [name, sha256(bytes)]));
}
export function verifyAnthropicOffering(root, expected) {
  const actual = anthropicOffering(root), names = Object.keys(actual);
  fields(expected, names);
  need(names.length === 19 && names.every(name => actual[name] === expected[name]), 'Anthropic offered files differ from registration');
  return { files: names.length, matchesRegistration: true };
}
export function nativeRequest(input) {
  fields(input, ['runRoot', 'registrationDigest', 'slotId'], ['dryRun']);
  const dryRun = input.dryRun === undefined ? true : input.dryRun;
  need(typeof dryRun === 'boolean' && typeof input.slotId === 'string' &&
    /^[a-z0-9-]+$/.test(input.slotId), 'Invalid native slot request');
  const { root, registration, operator } = readRun(input.runRoot, input.registrationDigest);
  const slot = registration.slots.find(row => row.slotId === input.slotId);
  need(slot && (slot.phase !== 'author' || slot.arm === 'anthropic'), 'Not a registered native slot');
  const p = pathsFor(root, slot), authoring = slot.phase === 'author';
  let prompt, candidateDigest = null, fixtureSha256 = null, skillDir = null, skillName = null;
  let lockDigest = registration.registrationDigest;
  const reads = [...(authoring ? [] : [path.join(p.base, 'request.json')]), ...(dryRun ? [] : [p.reservation])];
  if (reads.length) g.requirePrivate(...reads);
  if (authoring) {
    const brief = verifiedBytes(path.join(root, 'brief.txt'), 16000).bytes;
    need(sha256(brief) === registration.briefSha256, 'Public author brief changed');
    prompt = `Use the offered skill-creator skill to author the requested skill. Save its files under the precreated seat-rotation/ folder in your working directory.\n\n${brief.toString('utf8')}`;
    skillName = 'skill-creator';
    skillDir = operator.creatorRoots.anthropic;
    verifyAnthropicOffering(skillDir, registration.creators.anthropic.files);
  } else {
    const lock = readAuthorLock(root, registration);
    lockDigest = lock.lockDigest;
    const request = readJson(path.join(p.base, 'request.json'), 2 * 1024 * 1024, false);
    fields(request, ['schema', 'registrationDigest', 'lockDigest', 'slotId', 'prompt']);
    need(request.schema === 1 && request.registrationDigest === registration.registrationDigest &&
      request.lockDigest === lockDigest && request.slotId === slot.slotId, 'Unbound private case request');
    const item = registration.cases.find(c => c.id === slot.caseId);
    prompt = request.prompt;
    need(typeof prompt === 'string' && prompt.length > 0 && prompt.length <= 16000 &&
      sha256(prompt) === item.promptSha256, 'Case prompt mismatch');
    fixtureSha256 = item.inputSha256;
    if (slot.arm !== 'none') {
      const draft = lock.drafts.find(d => d.slotId === `author-${slot.draft}-${slot.arm}`);
      need(draft.status === 'frozen', 'No frozen author artifact');
      candidateDigest = draft.candidateDigest;
      skillName = 'seat-rotation';
      skillDir = path.join(root, 'drafts', draft.slotId, 'seat-rotation');
    }
  }
  if (!dryRun) {
    const reservation = readJson(p.reservation, 2 * 1024 * 1024, false);
    fields(reservation, ['schema', 'registrationDigest', 'slotId', 'sequence']);
    need(reservation.schema === 1 && reservation.registrationDigest === registration.registrationDigest &&
      reservation.slotId === slot.slotId && reservation.sequence === slot.sequence, 'No durable session reservation');
  }
  return {
    slot, hostBaseline: { binarySha256: registration.native.binarySha256, builtinNames: registration.native.builtinNames },
    options: { workspace: p.workspace, recordDir: p.native, skillDir, skillName, prompt, authoring,
      planDigest: registration.registrationDigest, amendmentSha256: lockDigest, slotId: slot.slotId,
      candidateDigest, fixtureSha256, maxUsd: registration.native.maxUsd, dryRun },
  };
}

// Inspect the complete tree before opening content. Never follow links, accept
// hidden execution metadata, or mistake a matching subset for a pinned tree.
export function treeFiles(root, { privateTree = true, skipDependencies = false, hashOnly = false,
  maxFiles = 128, maxBytes = 1024 * 1024 } = {}) {
  root = g.directory(root);
  const paths = [root], rows = []; let total = 0;
  const walk = (dir, prefix, depth) => {
    need(depth <= 24, 'Tree too deep');
    for (const name of fs.readdirSync(dir).sort()) {
      if (skipDependencies && depth === 0 && name === 'node_modules') continue;
      need(/^[A-Za-z0-9_.@+-]+$/.test(name) && name !== '.' && name !== '..' && !/^\.git$/i.test(name),
        'Unsafe tree entry');
      const file = path.join(dir, name), relative = prefix + name, stat = fs.lstatSync(file);
      need(!stat.isSymbolicLink(), 'Linked tree entry');
      paths.push(file);
      if (stat.isDirectory()) { g.directory(file); walk(file, relative + '/', depth + 1); }
      else {
        need(stat.isFile() && stat.nlink === 1 && rows.length < maxFiles, 'Unsafe tree file');
        total += stat.size; need(total <= maxBytes, 'Tree byte limit');
        rows.push([relative, file]);
      }
    }
  };
  walk(root, '', 0);
  if (privateTree) for (let i = 0; i < paths.length; i += 32) g.requirePrivate(...paths.slice(i, i + 32));
  return new Map(rows.map(([relative, file]) => {
    const bytes = g.bytes(file, maxBytes);
    return [relative, hashOnly ? sha256(bytes) : bytes];
  }));
}
export function verifyManifest(root, expected, options = {}) {
  const actual = treeFiles(root, { privateTree: false, hashOnly: true, maxFiles: 100000,
    maxBytes: 512 * 1024 * 1024, ...options });
  need(actual.size === Object.keys(expected).length &&
    [...actual].every(([name, hash]) => hash === expected[name]), 'Full source tree differs from manifest');
  return actual;
}
