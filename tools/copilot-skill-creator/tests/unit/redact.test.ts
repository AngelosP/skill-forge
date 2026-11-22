import { describe, expect, it } from "vitest";
import { redactDeep, redactHomePath, redactText } from "../../src/utils/redact.ts";

// Secret-shaped values are assembled at runtime so that no scanner flags this file.
const ghToken = `ghp_${"a1B2".repeat(9)}`;
const finePat = `github_pat_${"Ab1_".repeat(10)}`;
const awsKey = `AKIA${"ABCDEFGH".repeat(2)}`;
const apiKey = `sk-${"x9Z".repeat(10)}`;
const jwt = `eyJ${"hbGciOi".repeat(2)}.eyJ${"zdWIiOi".repeat(2)}.${"c2lnbmF0".repeat(2)}`;

describe("redactText", () => {
  it.each([
    ["classic GitHub token", ghToken],
    ["fine-grained GitHub token", finePat],
    ["AWS access key id", awsKey],
    ["API key", apiKey],
    ["JWT", jwt],
  ])("removes a %s", (_label, secret) => {
    const out = redactText(`before ${secret} after`);
    expect(out).not.toContain(secret);
    expect(out).toContain("before");
    expect(out).toContain("after");
  });

  it("removes bearer credentials but keeps the scheme visible", () => {
    const out = redactText("Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123456789");
    expect(out).not.toContain("abcdefghijklmnopqrstuvwxyz");
    expect(out).toContain("Bearer [REDACTED]");
  });

  it("keeps the scheme for Basic and bare authorization values too", () => {
    const basic = redactText("authorization: Basic dXNlcjpwYXNzd29yZA==");
    expect(basic).toBe("authorization: Basic [REDACTED]");
    const bare = redactText('"Authorization": "abcdef0123456789"');
    expect(bare).not.toContain("abcdef0123456789");
  });

  it("is idempotent", () => {
    const once = redactText(`Authorization: Bearer ${"q".repeat(30)} token=abcdefghij ${ghToken}`);
    expect(redactText(once)).toBe(once);
  });

  it("removes private key blocks entirely", () => {
    const block = "-----BEGIN RSA PRIVATE KEY-----\nMIIEow\nabc\n-----END RSA PRIVATE KEY-----";
    const out = redactText(`key:\n${block}\nend`);
    expect(out).not.toContain("MIIEow");
    expect(out).toContain("[REDACTED:private-key]");
  });

  it("redacts values assigned to secret-looking names in several syntaxes", () => {
    const out = redactText(
      [
        "password=hunter2hunter2",
        '"api_key": "supersecretvalue"',
        "TOKEN: abcdef123456",
        "client-secret = 'qwertyuiop'",
      ].join("\n"),
    );
    for (const leaked of ["hunter2hunter2", "supersecretvalue", "abcdef123456", "qwertyuiop"]) {
      expect(out).not.toContain(leaked);
    }
    expect(out).toContain("password=[REDACTED]");
  });

  it("redacts exact known secrets even when they match no pattern", () => {
    const out = redactText("value is Zq8-plain-secret-value here", {
      knownSecrets: ["Zq8-plain-secret-value"],
    });
    expect(out).toBe("value is [REDACTED] here");
  });

  it("ignores known secrets that are too short to be meaningful", () => {
    expect(redactText("a b c", { knownSecrets: ["a"] })).toBe("a b c");
  });

  it("does not mangle ordinary telemetry or prose", () => {
    const text = JSON.stringify({
      inputTokens: 12345,
      outputTokens: 678,
      totalTokens: 13023,
      tokenUsage: { n: 1 },
      note: "the tokenizer is fine; a secret garden",
    });
    expect(redactText(text)).toBe(text);
  });
});

describe("redactDeep", () => {
  it("redacts nested strings without mutating its input", () => {
    const input = { a: [{ b: `x ${ghToken}` }], n: 3, ok: true, nothing: null };
    const snapshot = JSON.stringify(input);
    const out = redactDeep(input);
    expect(JSON.stringify(input)).toBe(snapshot);
    expect(JSON.stringify(out)).not.toContain(ghToken);
    expect(out.n).toBe(3);
    expect(out.ok).toBe(true);
    expect(out.nothing).toBeNull();
  });
});

describe("redactHomePath", () => {
  it("replaces the profile directory in every common spelling", () => {
    const home = "C:\\Users\\jane doe";
    const text = [
      "C:\\Users\\jane doe\\proj",
      "C:/Users/jane doe/proj",
      "C:\\\\Users\\\\jane doe\\\\proj",
      "c:\\users\\JANE DOE\\proj",
    ].join("\n");
    const out = redactHomePath(text, home);
    expect(out.toLowerCase()).not.toContain("jane doe");
    expect(out.split("%USERPROFILE%")).toHaveLength(5);
  });

  it("finds the path however many times it was JSON-encoded", () => {
    const home = "C:\\Users\\jane doe";
    const encode = (value: string, times: number): string => {
      let out = value;
      for (let i = 0; i < times; i += 1) out = JSON.stringify(out).slice(1, -1);
      return out;
    };
    for (const times of [0, 1, 2, 3, 4]) {
      const text = `see ${encode(`${home}\\proj\\a.txt`, times)}`;
      expect(redactHomePath(text, home, "~"), `encoded ${times} times`).toBe(
        `see ~${encode("\\proj\\a.txt", times)}`,
      );
    }
  });

  it("does nothing for an unusably short home", () => {
    expect(redactHomePath("a/b", "a")).toBe("a/b");
  });

  it("leaves a longer name that only starts like the home directory alone", () => {
    const text = 'C:\\Users\\jane\\x, C:\\Users\\janet\\x, C:\\Users\\jane-2\\x, "C:\\Users\\jane"';
    expect(redactHomePath(text, "C:\\Users\\jane", "~")).toBe(
      '~\\x, C:\\Users\\janet\\x, C:\\Users\\jane-2\\x, "~"',
    );
  });

  it("scrubs a path that ends a sentence", () => {
    expect(redactHomePath("see C:\\Users\\jane.", "C:\\Users\\jane", "~")).toBe("see ~.");
  });

  it.each([
    [
      "a file URL",
      "C:\\Users\\jane doe",
      "file:///C:/Users/jane%20doe/proj/a.md",
      "file:///~/proj/a.md",
    ],
    [
      "a URL-encoded path",
      "C:\\Users\\jane doe",
      "p=C%3A%5CUsers%5Cjane%20doe%5Cproj",
      "p=~%5Cproj",
    ],
    [
      "a URL-encoded path in lower case",
      "C:\\Users\\jane doe",
      "c%3a%5cusers%5cJANE%20DOE%5cx",
      "~%5cx",
    ],
    ["the Git Bash spelling", "C:\\Users\\jane doe", "cd /c/Users/jane doe/proj", "cd ~/proj"],
    ["the WSL spelling", "C:\\Users\\jane doe", "cd /mnt/c/Users/jane doe/proj", "cd ~/proj"],
    ["a URL-encoded POSIX path", "/home/jane", "p=%2Fhome%2Fjane%2Fproj", "p=~%2Fproj"],
  ])("replaces the profile directory written as %s", (_, home, text, expected) => {
    expect(redactHomePath(text, home, "~")).toBe(expected);
  });

  it("leaves other folders alone in those spellings", () => {
    const text = [
      "/c/Users/jane doe2/x",
      "/d/Users/jane doe/x",
      "/mnt/d/Users/jane doe/x",
      "D%3A%5CUsers%5Cjane%20doe",
      "file:///C:/Users/jane%20doe2/x",
    ].join(" ");
    expect(redactHomePath(text, "C:\\Users\\jane doe", "~")).toBe(text);
  });
});
