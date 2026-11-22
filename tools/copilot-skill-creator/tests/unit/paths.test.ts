import { mkdir, realpath } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ID_PATTERN } from "../../src/schemas/suite.ts";
import { SKILL_NAME_PATTERN } from "../../src/skills/validator.ts";
import {
  canonicalize,
  isInside,
  isInsideCanonical,
  isRemoteOrDevicePath,
  isReservedDeviceName,
  NOT_A_DEVICE_NAME,
  normalizeForCompare,
  relativePathProblem,
  resolveInside,
  samePath,
  stripExtendedPrefix,
  toPosix,
} from "../../src/utils/paths.ts";
import { TempDirs, tryLinkDir } from "../support/tmp.ts";

const temp = new TempDirs();
afterEach(() => temp.cleanup());

describe("stripExtendedPrefix", () => {
  it("removes the extended-length prefix the Copilot runtime reports", () => {
    expect(stripExtendedPrefix("\\\\?\\C:\\Users\\a\\SKILL.md")).toBe("C:\\Users\\a\\SKILL.md");
  });

  it("maps the UNC form back to a normal UNC path", () => {
    expect(stripExtendedPrefix("\\\\?\\UNC\\nas\\share\\x")).toBe("\\\\nas\\share\\x");
  });

  it("leaves ordinary paths alone", () => {
    expect(stripExtendedPrefix("C:\\a\\b")).toBe("C:\\a\\b");
    expect(stripExtendedPrefix("/a/b")).toBe("/a/b");
  });
});

describe("samePath / normalizeForCompare", () => {
  it("treats Windows paths as the same regardless of case, separators and prefix", () => {
    expect(
      samePath(
        "\\\\?\\C:\\Work Space\\Skills\\Stock\\SKILL.md",
        "c:/work space/skills/stock/skill.md",
        "win32",
      ),
    ).toBe(true);
  });

  it("ignores trailing separators and dot segments on Windows", () => {
    expect(samePath("C:\\a\\b\\", "C:\\a\\.\\b", "win32")).toBe(true);
    expect(samePath("C:\\a\\b\\..\\b", "C:\\a\\b", "win32")).toBe(true);
  });

  it("keeps POSIX comparison case-sensitive", () => {
    expect(samePath("/a/B", "/a/b", "linux")).toBe(false);
    expect(samePath("/a/b/", "/a/b", "linux")).toBe(true);
  });

  it("distinguishes different files that share a prefix", () => {
    expect(samePath("C:\\a\\skill", "C:\\a\\skill2", "win32")).toBe(false);
  });

  it("does not strip the root's own separator", () => {
    expect(normalizeForCompare("C:\\", "win32")).toBe("c:\\");
    expect(normalizeForCompare("/", "linux")).toBe("/");
  });

  it("does not treat the extended prefix specially on POSIX", () => {
    expect(samePath("\\\\?\\C:\\a", "C:\\a", "linux")).toBe(false);
  });

  it("folds only ASCII letters, because NTFS keeps the Kelvin sign a different name from k", () => {
    // U+212A lowercases to "k" in JavaScript, but a directory named s<Kelvin>illforge is not
    // the directory named skillforge, so the two must never compare equal.
    expect(samePath("C:\\s\u212Aillforge", "C:\\skillforge", "win32")).toBe(false);
    expect(normalizeForCompare("C:\\s\u212Aillforge", "win32")).not.toBe(
      normalizeForCompare("C:\\skillforge", "win32"),
    );
    expect(samePath("C:\\SKILLFORGE", "C:\\skillforge", "win32")).toBe(true);
    expect(samePath("C:\\Users\\Ünal", "C:\\Users\\Ünal", "win32")).toBe(true);
  });
});

describe("isInside", () => {
  it("is segment based, not a string prefix test", () => {
    expect(isInside("C:\\work\\run1", "C:\\work\\run10\\x", "win32")).toBe(false);
    expect(isInside("/work/run1", "/work/run10/x", "linux")).toBe(false);
  });

  it("accepts the base itself and descendants", () => {
    expect(isInside("C:\\work\\run1", "C:\\work\\run1", "win32")).toBe(true);
    expect(isInside("C:\\work\\run1", "C:\\work\\run1\\a\\b.txt", "win32")).toBe(true);
    expect(isInside("/work/run1", "/work/run1/a/b.txt", "linux")).toBe(true);
  });

  it("rejects parents, siblings and traversal that lands outside", () => {
    expect(isInside("C:\\work\\run1", "C:\\work", "win32")).toBe(false);
    expect(isInside("C:\\work\\run1", "C:\\work\\run1\\..\\other", "win32")).toBe(false);
    expect(isInside("/work/run1", "/work/run1/../other", "linux")).toBe(false);
  });

  it("is case-insensitive on Windows and ignores the extended prefix", () => {
    expect(isInside("c:\\WORK\\Run1", "\\\\?\\C:\\work\\run1\\File.txt", "win32")).toBe(true);
  });

  it("rejects a different drive", () => {
    expect(isInside("C:\\work", "D:\\work\\a", "win32")).toBe(false);
  });

  it("does not take a Kelvin-sign look-alike folder for the folder it imitates", () => {
    expect(isInside("C:\\skillforge", "C:\\s\u212Aillforge\\x", "win32")).toBe(false);
    expect(isInside("C:\\skillforge", "C:\\SKILLFORGE\\x", "win32")).toBe(true);
  });

  it("works from a root, whose normalised form already ends with a separator", () => {
    expect(isInside("C:\\", "C:\\work\\a", "win32")).toBe(true);
    expect(isInside("C:\\", "D:\\work", "win32")).toBe(false);
    expect(isInside("\\\\host\\share\\", "\\\\host\\share\\x", "win32")).toBe(true);
    expect(isInside("\\\\host\\share", "\\\\host\\share2\\x", "win32")).toBe(false);
    expect(isInside("/", "/work/a", "linux")).toBe(true);
  });

  it("resolves a relative path against the current directory, as path.relative did", () => {
    expect(isInside(process.cwd(), path.join("sub", "x"))).toBe(true);
    expect(isInside("sub", path.join(process.cwd(), "sub", "x"))).toBe(true);
  });
});

describe("isRemoteOrDevicePath", () => {
  it.each([
    "\\\\host.invalid\\share\\x",
    "//host.invalid/share/x",
    "\\/host.invalid/share/x",
    "///host.invalid/share",
    "\\\\?\\UNC\\host.invalid\\share\\x",
    "\\\\?\\GLOBALROOT\\Device\\HarddiskVolume1\\x",
    "\\\\?\\Volume{01234567-89ab-cdef-0123-456789abcdef}\\x",
    "\\\\.\\pipe\\name",
    "\\\\.\\C:\\x",
    "\\\\",
  ])("names a network or device location: %s", (target) => {
    expect(isRemoteOrDevicePath(target, "win32")).toBe(true);
  });

  it.each([
    "C:\\work\\x",
    "c:/work/x",
    "\\\\?\\C:\\work\\x",
    "\\\\?\\c:\\",
    "\\\\?\\C:",
    "relative\\x",
    "\\rooted",
    "/rooted",
    "x\\\\y",
    "",
  ])("is an ordinary local path: %s", (target) => {
    expect(isRemoteOrDevicePath(target, "win32")).toBe(false);
  });

  it("has no opinion on POSIX, where a leading double slash is an ordinary path", () => {
    expect(isRemoteOrDevicePath("//host/share/x", "linux")).toBe(false);
    expect(isRemoteOrDevicePath("\\\\host\\share", "darwin")).toBe(false);
  });
});

describe("relativePathProblem", () => {
  it.each([
    ["a/b/c.json", null],
    ["out\\report.json", null],
    ["./fixtures/inventory.csv", null],
    ["fixtures/ünïcode file.txt", null],
  ])("accepts %s", (input, expected) => {
    expect(relativePathProblem(input)).toBe(expected);
  });

  it.each([
    ["", "empty"],
    ["a\0b", "NUL"],
    ["/etc/passwd", "absolute"],
    ["\\windows\\system32", "absolute"],
    ["C:\\temp\\x", "':'"],
    ["C:relative", "':'"],
    ["file.txt:stream", "':'"],
    ["../outside", "escapes"],
    ["a/../../outside", "escapes"],
    ["a\\..\\..\\outside", "escapes"],
    ["trailing./x", "dot or space"],
    ["x/space /y", "dot or space"],
    ["con", "device"],
    ["dir/NUL.txt", "device"],
    ["dir/com1", "device"],
    ["a/b?c", "invalid"],
    ["a/<b>", "invalid"],
  ])("rejects %j", (input, reason) => {
    const problem = relativePathProblem(input);
    expect(problem).not.toBeNull();
    expect(problem?.toLowerCase()).toContain(reason.toLowerCase());
  });
});

describe("toPosix", () => {
  it("converts separators", () => {
    expect(toPosix("a\\b\\c")).toBe("a/b/c");
  });
});

describe("Windows device names", () => {
  const DEVICES = [
    "con",
    "prn",
    "aux",
    "nul",
    ...Array.from({ length: 10 }, (_, digit) => `com${digit}`),
    ...Array.from({ length: 10 }, (_, digit) => `lpt${digit}`),
  ];
  const LOOK_ALIKES = ["com10", "com", "lpt", "lpt10", "console", "nullable", "nul-report", "xcon"];

  it.each(DEVICES)("isReservedDeviceName refuses %s in any case and with any extension", (name) => {
    for (const spelling of [
      name,
      name.toUpperCase(),
      `${name}.txt`,
      `${name}.tar.gz`,
      `${name}.`,
    ]) {
      expect(isReservedDeviceName(spelling), spelling).toBe(true);
    }
  });

  it.each([...LOOK_ALIKES, "a.nul", "xnul.txt"])("isReservedDeviceName lets %s through", (name) => {
    expect(isReservedDeviceName(name)).toBe(false);
  });

  it("NOT_A_DEVICE_NAME refuses the bare name and the name with an extension, and nothing else", () => {
    const dotted = new RegExp(`^${NOT_A_DEVICE_NAME}[a-z0-9._-]+$`);
    for (const name of DEVICES) {
      expect(dotted.test(name), name).toBe(false);
      expect(dotted.test(`${name}.txt`), `${name}.txt`).toBe(false);
    }
    for (const name of [...LOOK_ALIKES, "a.nul", "xnul.txt"]) {
      expect(dotted.test(name), name).toBe(true);
    }
  });

  it("keeps device names out of case ids and skill names, and lets the look-alikes in", () => {
    for (const name of DEVICES) {
      expect(ID_PATTERN.test(name), `id ${name}`).toBe(false);
      expect(SKILL_NAME_PATTERN.test(name), `skill ${name}`).toBe(false);
    }
    for (const name of LOOK_ALIKES) {
      expect(ID_PATTERN.test(name), `id ${name}`).toBe(true);
      expect(SKILL_NAME_PATTERN.test(name), `skill ${name}`).toBe(true);
    }
  });
});

describe("canonicalize", () => {
  it("returns the real path for existing locations", async () => {
    const dir = await temp.make("canon");
    expect(samePath(await canonicalize(dir), await realpath(dir))).toBe(true);
  });

  it("re-attaches the missing remainder to the nearest existing ancestor", async () => {
    const dir = await temp.make("canon");
    const result = await canonicalize(path.join(dir, "not", "there", "yet.txt"));
    expect(samePath(result, path.join(await realpath(dir), "not", "there", "yet.txt"))).toBe(true);
  });

  it("resolves a junction in the existing part of the path", async () => {
    const dir = await temp.make("canon");
    const real = path.join(dir, "real");
    await mkdir(real);
    const link = path.join(dir, "link");
    expect(await tryLinkDir(real, link)).toBe(true);
    const result = await canonicalize(path.join(link, "child", "x.txt"));
    expect(samePath(result, path.join(await realpath(real), "child", "x.txt"))).toBe(true);
  });
});

describe("isInsideCanonical / resolveInside", () => {
  it("joins safe relative paths beneath the base", async () => {
    const base = await temp.make("inside");
    const target = await resolveInside(base, "out/report.json");
    expect(await isInsideCanonical(base, target)).toBe(true);
    expect(toPosix(path.relative(base, target))).toBe("out/report.json");
  });

  it.each(["../escape.txt", "C:\\x", "/abs", "a/../../b"])(
    "refuses %s with PATH_ESCAPE",
    async (bad) => {
      const base = await temp.make("inside");
      await expect(resolveInside(base, bad)).rejects.toMatchObject({ code: "PATH_ESCAPE" });
    },
  );

  it("refuses a path that leaves the base through a junction", async () => {
    const base = await temp.make("inside");
    const outside = await temp.make("outside");
    const link = path.join(base, "escape");
    expect(await tryLinkDir(outside, link)).toBe(true);
    await expect(resolveInside(base, "escape/stolen.txt")).rejects.toMatchObject({
      code: "PATH_ESCAPE",
    });
    expect(await isInsideCanonical(base, path.join(link, "stolen.txt"))).toBe(false);
  });
});
