import { crc32, deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { SkillforgeError } from "../../src/utils/errors.ts";
import { encodeZip, type RawZipEntry, readZip, writeZip } from "../../src/utils/zip.ts";

const text = (value: string) => Buffer.from(value, "utf8");

function refusal(run: () => unknown): SkillforgeError {
  try {
    run();
  } catch (error) {
    if (error instanceof SkillforgeError) return error;
    throw error;
  }
  throw new Error("expected a refusal");
}

/** A zip of `entries` with every check of the writer bypassed, as a hostile tool could make it. */
function hostile(entries: RawZipEntry[]): Buffer {
  return encodeZip(entries);
}

const SYMLINK = (0o120777 << 16) >>> 0;

describe("writeZip and readZip", () => {
  it("round-trips files, nested folders, empty files and non-ASCII names", () => {
    const binary = Buffer.from([0, 1, 2, 255, 254, 10, 13]);
    const zip = writeZip([
      { path: "skill/SKILL.md", data: text("---\nname: skill\n---\n") },
      { path: "skill/references/guide ü.md", data: text("# Guide\n") },
      { path: "skill/assets/blob.bin", data: binary },
      { path: "skill/empty.txt", data: new Uint8Array() },
    ]);
    const entries = readZip(zip);
    expect(entries.map((entry) => [entry.path, entry.kind])).toEqual([
      ["skill/SKILL.md", "file"],
      ["skill/assets/blob.bin", "file"],
      ["skill/empty.txt", "file"],
      ["skill/references/guide ü.md", "file"],
    ]);
    const byPath = new Map(entries.map((entry) => [entry.path, entry.data]));
    expect(byPath.get("skill/assets/blob.bin")).toEqual(binary);
    expect(byPath.get("skill/references/guide ü.md")?.toString("utf8")).toBe("# Guide\n");
    expect(byPath.get("skill/empty.txt")?.length).toBe(0);
  });

  it("writes the same bytes for the same files in any order, with no clock in them", () => {
    const files = [
      { path: "b.txt", data: text("two") },
      { path: "a/c.txt", data: text("one") },
    ];
    const first = writeZip(files);
    const second = writeZip(files.toReversed());
    expect(second.equals(first)).toBe(true);
    // 1980-01-01 00:00 in every local header: time 0, date 33.
    expect(first.readUInt16LE(10)).toBe(0);
    expect(first.readUInt16LE(12)).toBe(33);
  });

  it("refuses to write a path that could escape, or two names Windows would treat as one", () => {
    for (const bad of ["../x", "/abs", "C:/x", "a\\b", "a//b", "./a", "a/./b", "", "con.txt"]) {
      expect(refusal(() => writeZip([{ path: bad, data: text("x") }])).code, bad).toBe(
        "PATH_ESCAPE",
      );
    }
    const duplicate = refusal(() =>
      writeZip([
        { path: "Read.md", data: text("1") },
        { path: "read.md", data: text("2") },
      ]),
    );
    expect(duplicate.code).toBe("INVALID_ARTIFACT");
  });

  it("reads deflated entries, folder entries and backslash separators from other tools", () => {
    const body = text("deflated content ".repeat(40));
    const zip = hostile([
      { name: "pkg/", data: new Uint8Array() },
      {
        name: "pkg\\SKILL.md",
        data: deflateRawSync(body),
        method: 8,
        crc: crc32(body),
        size: body.length,
      },
    ]);
    const entries = readZip(zip);
    expect(entries.map((entry) => [entry.path, entry.kind])).toEqual([
      ["pkg", "directory"],
      ["pkg/SKILL.md", "file"],
    ]);
    expect(entries[1]?.data.equals(body)).toBe(true);
  });
});

describe("readZip refuses", () => {
  it.each([
    ["../evil.txt", "PATH_ESCAPE"],
    ["/etc/passwd", "PATH_ESCAPE"],
    ["C:/Windows/evil.txt", "PATH_ESCAPE"],
    ["a\\..\\..\\evil.txt", "PATH_ESCAPE"],
    ["skill/NUL", "PATH_ESCAPE"],
    ["skill/x\u0001y", "PATH_ESCAPE"],
  ])("a path like %j", (name, code) => {
    expect(refusal(() => readZip(hostile([{ name, data: text("x") }]))).code).toBe(code);
  });

  it("a symlink, whatever it points at", () => {
    const error = refusal(() =>
      readZip(
        hostile([{ name: "skill/link", data: text("/etc/passwd"), externalAttributes: SYMLINK }]),
      ),
    );
    expect(error.code).toBe("LINK_REFUSED");
    expect(error.message).toContain("skill/link");
  });

  it("a Windows reparse point", () => {
    const error = refusal(() =>
      readZip(
        hostile([
          { name: "skill/x", data: text("x"), versionMadeBy: 20, externalAttributes: 0x400 },
        ]),
      ),
    );
    expect(error.code).toBe("LINK_REFUSED");
  });

  it("two entries with one name, or names that differ only in case", () => {
    for (const names of [
      ["a.txt", "a.txt"],
      ["A.txt", "a.txt"],
    ]) {
      const zip = hostile(names.map((name) => ({ name, data: text(name) })));
      expect(refusal(() => readZip(zip)).code).toBe("INVALID_ARTIFACT");
    }
  });

  it("a file that is also a folder", () => {
    const zip = hostile([
      { name: "a", data: text("file") },
      { name: "a/b.txt", data: text("inside") },
    ]);
    expect(refusal(() => readZip(zip)).message).toMatch(/both a file and a folder/);
  });

  it("encrypted entries and unknown compression", () => {
    expect(
      refusal(() => readZip(hostile([{ name: "x", data: text("x"), flags: 0x801 }]))).message,
    ).toMatch(/encrypted/);
    expect(
      refusal(() => readZip(hostile([{ name: "x", data: text("x"), method: 12 }]))).message,
    ).toMatch(/compression method 12/);
  });

  it("an entry whose content does not match its CRC", () => {
    const zip = hostile([{ name: "x.txt", data: text("hello"), crc: 1234 }]);
    expect(refusal(() => readZip(zip)).message).toMatch(/CRC/);
  });

  it("an entry that inflates past its declared size, before it is all in memory", () => {
    const big = Buffer.alloc(1024 * 1024, 0x61);
    const zip = hostile([
      { name: "bomb.txt", data: deflateRawSync(big), method: 8, crc: crc32(big), size: 10 },
    ]);
    expect(refusal(() => readZip(zip)).message).toMatch(/larger than it declares/);
  });

  it("archives past the size and count limits", () => {
    const zip = writeZip([
      { path: "a.txt", data: Buffer.alloc(600) },
      { path: "b.txt", data: Buffer.alloc(600) },
    ]);
    expect(refusal(() => readZip(zip, { maxFileBytes: 500 })).code).toBe("POLICY_REFUSED");
    expect(refusal(() => readZip(zip, { maxTotalBytes: 1000 })).code).toBe("POLICY_REFUSED");
    expect(refusal(() => readZip(zip, { maxEntries: 1 })).code).toBe("POLICY_REFUSED");
  });

  it("zip64, which a skill never needs", () => {
    const zip = hostile([{ name: "x", data: text("x"), size: 0xffffffff }]);
    expect(refusal(() => readZip(zip)).message).toMatch(/ZIP64/);
  });

  it("a local header whose name differs from the central directory's", () => {
    const zip = hostile([{ name: "safe.txt", localName: "../x.txt", data: text("x") }]);
    expect(refusal(() => readZip(zip)).message).toMatch(/local header/);
  });

  it("entries that share their bytes, as a zip bomb's do", () => {
    // The first entry is stored, and its content is a whole local entry for "inner.txt"; a second
    // central record points into that content.
    const inner = encodeZip([{ name: "inner.txt", data: text("x") }]);
    const innerLocal = inner.subarray(0, inner.readUInt32LE(inner.length - 6));
    const zip = encodeZip([
      { name: "outer.bin", data: innerLocal },
      { name: "inner.txt", data: text("x"), localOffset: 30 + "outer.bin".length },
    ]);
    expect(refusal(() => readZip(zip)).message).toMatch(/overlap/);
  });

  it("anything that is not a zip", () => {
    expect(refusal(() => readZip(text("not a zip at all"))).code).toBe("INVALID_ARTIFACT");
    const truncated = writeZip([{ path: "a.txt", data: text("abc") }]).subarray(0, 40);
    expect(refusal(() => readZip(truncated)).code).toBe("INVALID_ARTIFACT");
  });
});
