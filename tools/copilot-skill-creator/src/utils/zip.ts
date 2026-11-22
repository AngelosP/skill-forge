/**
 * Zip archives for skill packages: a writer whose output depends only on the files given, and a
 * reader that refuses anything a skill package has no reason to contain. Only the classic format
 * is handled: no ZIP64, no encryption, no split archives, stored or deflated entries only.
 */
import { crc32, inflateRawSync } from "node:zlib";
import { SkillforgeError } from "./errors.ts";
import { relativePathProblem } from "./paths.ts";

export interface ZipFile {
  /** Forward slashes, relative, already safe; see `zipPathProblem`. */
  path: string;
  data: Uint8Array;
}

export interface ZipEntry {
  /** Forward slashes, no trailing slash, checked by `zipPathProblem`. */
  path: string;
  kind: "file" | "directory";
  /** The uncompressed content, checked against its CRC; empty for a folder. */
  data: Buffer;
}

export interface ZipLimits {
  maxEntries?: number;
  maxFileBytes?: number;
  maxTotalBytes?: number;
}

export const DEFAULT_ZIP_LIMITS: Required<ZipLimits> = {
  maxEntries: 5000,
  maxFileBytes: 50 * 1024 * 1024,
  maxTotalBytes: 200 * 1024 * 1024,
};

const LOCAL_SIGNATURE = 0x04034b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const END_SIGNATURE = 0x06054b50;
const ZIP64_LOCATOR_SIGNATURE = 0x07064b50;
const LOCAL_HEADER = 30;
const CENTRAL_HEADER = 46;
const END_RECORD = 22;

const FLAG_ENCRYPTED = 0x0001;
const FLAG_STRONG_ENCRYPTION = 0x0040;
const FLAG_UTF8 = 0x0800;
const STORED = 0;
const DEFLATED = 8;

/** Version 2.0, made on Unix, so that the external attributes carry a file mode. */
const VERSION_NEEDED = 20;
const MADE_ON_UNIX = (3 << 8) | VERSION_NEEDED;
/** 1980-01-01 00:00:00, the earliest a zip can record: no clock or time zone reaches a package. */
const DOS_TIME = 0;
const DOS_DATE = (1 << 5) | 1;

const S_IFMT = 0o170000;
const S_IFREG = 0o100000;
const S_IFDIR = 0o040000;
const S_IFLNK = 0o120000;
const FILE_ATTRIBUTES = (0o100644 << 16) >>> 0;
const FOLDER_ATTRIBUTES = ((0o040755 << 16) | 0x10) >>> 0;
const DOS_DIRECTORY = 0x10;
const DOS_REPARSE_POINT = 0x400;

const MAX_16 = 0xffff;
const MAX_32 = 0xffffffff;

function invalid(message: string): SkillforgeError {
  return new SkillforgeError("INVALID_ARTIFACT", message);
}

/** Folds ASCII letters only, as `paths.ts` does: Windows treats `A.md` and `a.md` as one file. */
function foldKey(value: string): string {
  return value.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
}

function byPath(a: { path: string }, b: { path: string }): number {
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
}

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/**
 * Why a path cannot name an entry, or null. Stricter than `relativePathProblem`: one spelling per
 * path, so no backslashes, empty or `.` segments, or control characters.
 */
export function zipPathProblem(value: string): string | null {
  if (value.length === 0) return "the path is empty";
  if (hasControlCharacter(value)) return "the path contains a control character";
  if (value.includes("\\")) return "the path contains a backslash";
  const generic = relativePathProblem(value);
  if (generic) return generic;
  for (const segment of value.split("/")) {
    if (segment === "") return "the path has an empty segment";
    if (segment === ".") return "the path has a '.' segment";
    if (segment.length > 255) return "a segment is longer than 255 characters";
  }
  return null;
}

/** One entry exactly as it goes into the archive; the writer and the tests build these. */
export interface RawZipEntry {
  name: string;
  /** The bytes as stored: already deflated when `method` is 8. */
  data: Uint8Array;
  method?: number;
  flags?: number;
  /** Defaults to the CRC of `data`. */
  crc?: number;
  /** The uncompressed size; defaults to the length of `data`. */
  size?: number;
  externalAttributes?: number;
  versionMadeBy?: number;
  /** A different name for the local header than for the central directory. */
  localName?: string;
  /** Points the central record at this offset and writes no local header for the entry. */
  localOffset?: number;
}

/**
 * Lays entries out in the order given, with no validation. `writeZip` is the safe way to make an
 * archive; this exists so that tests can build the archives a hostile tool could.
 */
export function encodeZip(entries: readonly RawZipEntry[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    const localName = Buffer.from(entry.localName ?? entry.name, "utf8");
    const method = entry.method ?? STORED;
    const flags = entry.flags ?? FLAG_UTF8;
    const crc = (entry.crc ?? crc32(entry.data)) >>> 0;
    const size = entry.size ?? entry.data.length;
    const attributes =
      entry.externalAttributes ?? (entry.name.endsWith("/") ? FOLDER_ATTRIBUTES : FILE_ATTRIBUTES);
    let localOffset = entry.localOffset;
    if (localOffset === undefined) {
      localOffset = offset;
      const header = Buffer.alloc(LOCAL_HEADER);
      header.writeUInt32LE(LOCAL_SIGNATURE, 0);
      header.writeUInt16LE(VERSION_NEEDED, 4);
      header.writeUInt16LE(flags, 6);
      header.writeUInt16LE(method, 8);
      header.writeUInt16LE(DOS_TIME, 10);
      header.writeUInt16LE(DOS_DATE, 12);
      header.writeUInt32LE(crc, 14);
      header.writeUInt32LE(entry.data.length, 18);
      header.writeUInt32LE(size, 22);
      header.writeUInt16LE(localName.length, 26);
      header.writeUInt16LE(0, 28);
      locals.push(header, localName, Buffer.from(entry.data));
      offset += LOCAL_HEADER + localName.length + entry.data.length;
    }
    const central = Buffer.alloc(CENTRAL_HEADER);
    central.writeUInt32LE(CENTRAL_SIGNATURE, 0);
    central.writeUInt16LE(entry.versionMadeBy ?? MADE_ON_UNIX, 4);
    central.writeUInt16LE(VERSION_NEEDED, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(DOS_TIME, 12);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(entry.data.length, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(attributes >>> 0, 38);
    central.writeUInt32LE(localOffset, 42);
    centrals.push(central, name);
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(END_RECORD);
  end.writeUInt32LE(END_SIGNATURE, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

/**
 * An archive of `files`, sorted by path. Entries are stored rather than deflated, carry a fixed
 * date and file mode, and only files are listed, so the same files always make the same bytes,
 * whatever the platform, clock or Node.js version.
 */
export function writeZip(files: readonly ZipFile[]): Buffer {
  const sorted = files.toSorted(byPath);
  const seen = new Map<string, string>();
  for (const file of sorted) {
    const problem = zipPathProblem(file.path);
    if (problem) {
      throw new SkillforgeError("PATH_ESCAPE", `Cannot archive "${file.path}": ${problem}.`);
    }
    const key = foldKey(file.path);
    const earlier = seen.get(key);
    if (earlier !== undefined) {
      throw invalid(
        `Cannot archive both "${earlier}" and "${file.path}": Windows treats them as one file.`,
      );
    }
    seen.set(key, file.path);
    if (file.data.length >= MAX_32) throw invalid(`"${file.path}" is too large for a zip archive.`);
  }
  if (sorted.length >= MAX_16)
    throw invalid(`${sorted.length} files are too many for a zip archive.`);
  const zip = encodeZip(sorted.map((file) => ({ name: file.path, data: file.data })));
  if (zip.length >= MAX_32) throw invalid("The archive would be too large for a zip archive.");
  return zip;
}

interface CentralRecord {
  rawName: Buffer;
  path: string;
  kind: "file" | "directory";
  method: number;
  crc: number;
  compressedSize: number;
  size: number;
  localOffset: number;
}

const UTF8 = new TextDecoder("utf-8", { fatal: true });

function decodeName(raw: Buffer, flags: number): string {
  if ((flags & FLAG_UTF8) === 0 && raw.some((byte) => byte >= 0x80)) {
    try {
      return UTF8.decode(raw);
    } catch {
      throw invalid(
        "An entry's name is neither ASCII nor UTF-8. Make the archive again with a tool that writes UTF-8 names.",
      );
    }
  }
  try {
    return UTF8.decode(raw);
  } catch {
    throw invalid("An entry's name is marked as UTF-8 but is not.");
  }
}

function findEnd(zip: Buffer): number {
  const last = zip.length - END_RECORD;
  const first = Math.max(0, last - MAX_16);
  for (let at = last; at >= first; at -= 1) {
    if (
      zip.readUInt32LE(at) === END_SIGNATURE &&
      at + END_RECORD + zip.readUInt16LE(at + 20) === zip.length
    ) {
      return at;
    }
  }
  throw invalid("This is not a zip archive: it has no end-of-central-directory record.");
}

function centralRecords(
  zip: Buffer,
  limits: Required<ZipLimits>,
): {
  records: CentralRecord[];
  directoryStart: number;
} {
  if (zip.length < END_RECORD) throw invalid("This is not a zip archive: it is too short.");
  const end = findEnd(zip);
  if (end >= 20 && zip.readUInt32LE(end - 20) === ZIP64_LOCATOR_SIGNATURE) {
    throw invalid("The archive uses ZIP64, which a skill package never needs.");
  }
  const disk = zip.readUInt16LE(end + 4);
  const directoryDisk = zip.readUInt16LE(end + 6);
  const onDisk = zip.readUInt16LE(end + 8);
  const count = zip.readUInt16LE(end + 10);
  const directorySize = zip.readUInt32LE(end + 12);
  const directoryStart = zip.readUInt32LE(end + 16);
  if (count === MAX_16 || directorySize === MAX_32 || directoryStart === MAX_32) {
    throw invalid("The archive uses ZIP64, which a skill package never needs.");
  }
  if (disk !== 0 || directoryDisk !== 0 || onDisk !== count) {
    throw invalid("The archive is split across several files, which is not supported.");
  }
  if (directoryStart + directorySize !== end) {
    throw invalid("The archive's central directory is not where its end record says.");
  }
  if (count > limits.maxEntries) {
    throw new SkillforgeError(
      "POLICY_REFUSED",
      `The archive has ${count} entries; the limit is ${limits.maxEntries}.`,
    );
  }

  const records: CentralRecord[] = [];
  let total = 0;
  let at = directoryStart;
  for (let index = 0; index < count; index += 1) {
    if (at + CENTRAL_HEADER > end || zip.readUInt32LE(at) !== CENTRAL_SIGNATURE) {
      throw invalid("The archive's central directory is damaged.");
    }
    const madeBy = zip.readUInt16LE(at + 4);
    const flags = zip.readUInt16LE(at + 8);
    const method = zip.readUInt16LE(at + 10);
    const crc = zip.readUInt32LE(at + 16);
    const compressedSize = zip.readUInt32LE(at + 20);
    const size = zip.readUInt32LE(at + 24);
    const nameLength = zip.readUInt16LE(at + 28);
    const extraLength = zip.readUInt16LE(at + 30);
    const commentLength = zip.readUInt16LE(at + 32);
    const startDisk = zip.readUInt16LE(at + 34);
    const attributes = zip.readUInt32LE(at + 38);
    const localOffset = zip.readUInt32LE(at + 42);
    const next = at + CENTRAL_HEADER + nameLength + extraLength + commentLength;
    if (next > end) throw invalid("The archive's central directory is damaged.");
    const rawName = zip.subarray(at + CENTRAL_HEADER, at + CENTRAL_HEADER + nameLength);
    at = next;

    const name = decodeName(rawName, flags).replaceAll("\\", "/");
    const shown = JSON.stringify(name);
    if (
      compressedSize === MAX_32 ||
      size === MAX_32 ||
      localOffset === MAX_32 ||
      startDisk === MAX_16
    ) {
      throw invalid(`Entry ${shown} uses ZIP64, which a skill package never needs.`);
    }
    if ((flags & (FLAG_ENCRYPTED | FLAG_STRONG_ENCRYPTION)) !== 0) {
      throw invalid(`Entry ${shown} is encrypted. Packages must not be encrypted.`);
    }
    if (method !== STORED && method !== DEFLATED) {
      throw invalid(
        `Entry ${shown} uses compression method ${method}; only stored and deflated entries are read.`,
      );
    }
    const host = madeBy >> 8;
    const mode = attributes >>> 16;
    const type = mode & S_IFMT;
    const unixLike = host === 3 || host === 19;
    if ((unixLike && type === S_IFLNK) || (attributes & DOS_REPARSE_POINT) !== 0) {
      throw new SkillforgeError(
        "LINK_REFUSED",
        `Refusing the archive: entry ${shown} is a symbolic link or reparse point. Skills must contain regular files only.`,
      );
    }
    if (unixLike && type !== 0 && type !== S_IFREG && type !== S_IFDIR) {
      throw new SkillforgeError(
        "LINK_REFUSED",
        `Refusing the archive: entry ${shown} is a special file, not a regular file or folder.`,
      );
    }
    const folder =
      name.endsWith("/") || (unixLike && type === S_IFDIR) || (attributes & DOS_DIRECTORY) !== 0;
    const path = name.replace(/\/+$/u, "");
    const problem = zipPathProblem(path);
    if (problem) {
      throw new SkillforgeError(
        "PATH_ESCAPE",
        `Refusing the archive: entry ${shown} is unsafe: ${problem}.`,
      );
    }
    if (folder && size !== 0) throw invalid(`Entry ${shown} is a folder with content.`);
    if (size > limits.maxFileBytes) {
      throw new SkillforgeError(
        "POLICY_REFUSED",
        `Entry ${shown} is ${size} bytes; the limit for one file is ${limits.maxFileBytes}.`,
      );
    }
    total += size;
    if (total > limits.maxTotalBytes) {
      throw new SkillforgeError(
        "POLICY_REFUSED",
        `The archive holds more than ${limits.maxTotalBytes} bytes, the limit.`,
      );
    }
    records.push({
      rawName,
      path,
      kind: folder ? "directory" : "file",
      method,
      crc,
      compressedSize,
      size,
      localOffset,
    });
  }
  if (at !== end) throw invalid("The archive's central directory is damaged.");
  return { records, directoryStart };
}

/** One spelling per path, no file inside a file, and no two names that Windows would merge. */
function checkNames(records: readonly CentralRecord[]): void {
  const kinds = new Map<string, { path: string; kind: CentralRecord["kind"] }>();
  for (const record of records) {
    const key = foldKey(record.path);
    const earlier = kinds.get(key);
    if (earlier !== undefined) {
      if (earlier.kind === "directory" && record.kind === "directory") continue;
      if (earlier.kind !== record.kind) {
        throw invalid(`"${record.path}" is both a file and a folder in the archive.`);
      }
      throw invalid(
        earlier.path === record.path
          ? `The archive holds "${record.path}" twice.`
          : `The archive holds both "${earlier.path}" and "${record.path}", which Windows treats as one file.`,
      );
    }
    kinds.set(key, { path: record.path, kind: record.kind });
  }
  for (const record of records) {
    const segments = record.path.split("/");
    for (let depth = 1; depth < segments.length; depth += 1) {
      const parent = kinds.get(foldKey(segments.slice(0, depth).join("/")));
      if (parent?.kind === "file") {
        throw invalid(`"${parent.path}" is both a file and a folder in the archive.`);
      }
    }
  }
}

function inflate(record: CentralRecord, stored: Buffer): Buffer {
  if (record.method === STORED) {
    if (record.compressedSize !== record.size) {
      throw invalid(`Entry "${record.path}" is stored, but its two sizes differ.`);
    }
    return stored;
  }
  try {
    return inflateRawSync(stored, { maxOutputLength: record.size + 1 });
  } catch (error) {
    if (error instanceof RangeError) {
      throw invalid(
        `Entry "${record.path}" inflates to larger than it declares (${record.size} bytes); refusing the archive.`,
      );
    }
    throw invalid(`Entry "${record.path}" could not be inflated: it is damaged.`);
  }
}

/**
 * Reads every entry of an archive and checks it: names, links, sizes, CRCs, and that no two
 * entries share bytes. Throws before anything is returned, so a caller never sees part of a bad
 * archive. Entries come back sorted by path.
 */
export function readZip(zip: Uint8Array, limits: ZipLimits = {}): ZipEntry[] {
  const buffer = Buffer.isBuffer(zip) ? zip : Buffer.from(zip.buffer, zip.byteOffset, zip.length);
  const bounds = { ...DEFAULT_ZIP_LIMITS, ...limits };
  const { records, directoryStart } = centralRecords(buffer, bounds);
  checkNames(records);

  const spans: Array<{ start: number; end: number; path: string }> = [];
  const entries: ZipEntry[] = [];
  for (const record of records) {
    const at = record.localOffset;
    if (at + LOCAL_HEADER > directoryStart || buffer.readUInt32LE(at) !== LOCAL_SIGNATURE) {
      throw invalid(`Entry "${record.path}" has no local header where the central directory says.`);
    }
    const method = buffer.readUInt16LE(at + 8);
    const nameLength = buffer.readUInt16LE(at + 26);
    const extraLength = buffer.readUInt16LE(at + 28);
    const localName = buffer.subarray(at + LOCAL_HEADER, at + LOCAL_HEADER + nameLength);
    if (!localName.equals(record.rawName)) {
      throw invalid(`Entry "${record.path}" has a different name in its local header.`);
    }
    if (method !== record.method) {
      throw invalid(
        `Entry "${record.path}" has a different compression method in its local header.`,
      );
    }
    const start = at + LOCAL_HEADER + nameLength + extraLength;
    const end = start + record.compressedSize;
    if (end > directoryStart) throw invalid(`Entry "${record.path}" runs past the archive's data.`);
    spans.push({ start: at, end, path: record.path });
    if (record.kind === "directory") {
      entries.push({ path: record.path, kind: "directory", data: Buffer.alloc(0) });
      continue;
    }
    const data = inflate(record, buffer.subarray(start, end));
    if (data.length !== record.size) {
      throw invalid(
        `Entry "${record.path}" holds ${data.length} bytes but declares ${record.size}.`,
      );
    }
    if (crc32(data) >>> 0 !== record.crc >>> 0) {
      throw invalid(`Entry "${record.path}" does not match its CRC: the archive is damaged.`);
    }
    entries.push({ path: record.path, kind: "file", data: Buffer.from(data) });
  }
  spans.sort((a, b) => a.start - b.start);
  for (let index = 1; index < spans.length; index += 1) {
    const before = spans[index - 1];
    const span = spans[index];
    if (before !== undefined && span !== undefined && span.start < before.end) {
      throw invalid(
        `Entries "${before.path}" and "${span.path}" overlap, as in a zip bomb; refusing the archive.`,
      );
    }
  }
  return entries.sort(byPath);
}
