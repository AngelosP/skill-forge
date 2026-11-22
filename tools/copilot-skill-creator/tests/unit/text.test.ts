import { describe, expect, it } from "vitest";
import { clip, oneLine, plural, showControls } from "../../src/utils/text.ts";

const ANY_CONTROL = /\p{Cc}/u;
const ANY_BIDI_OVERRIDE = /[\u202A-\u202E\u2066-\u2069]/u;

function marker(code: number): string {
  return `\\u{${code.toString(16)}}`;
}

/** encodeURIComponent throws on a lone surrogate, which makes it a lib-independent check. */
function isWellFormed(text: string): boolean {
  try {
    encodeURIComponent(text);
    return true;
  } catch {
    return false;
  }
}

describe("showControls", () => {
  it("marks every C0, DEL and C1 control except tab and newline", () => {
    for (let code = 0; code <= 0xa0; code += 1) {
      const char = String.fromCharCode(code);
      const isControl = code <= 0x1f || (code >= 0x7f && code <= 0x9f);
      const ordinary = code === 0x09 || code === 0x0a;
      const expected = isControl && !ordinary ? marker(code) : char;
      expect(showControls(char), `U+${code.toString(16).padStart(4, "0")}`).toBe(expected);
    }
  });

  it("leaves tab and newline alone, so multi-line text keeps its shape", () => {
    expect(showControls("a\tb\nc")).toBe("a\tb\nc");
  });

  it("keeps a CRLF pair, so a Windows file does not get a marker on every line", () => {
    expect(showControls("one\r\ntwo\r\nthree")).toBe("one\r\ntwo\r\nthree");
  });

  it("marks a carriage return that is not part of a CRLF pair", () => {
    expect(showControls("a\rb")).toBe(`a${marker(0x0d)}b`);
    expect(showControls("end\r")).toBe(`end${marker(0x0d)}`);
    // The first CR here is followed by another CR, so it is alone; the second is half of a pair.
    expect(showControls("\r\r\n")).toBe(`${marker(0x0d)}\r\n`);
    // A line feed first is not a CRLF pair either.
    expect(showControls("\n\r")).toBe(`\n${marker(0x0d)}`);
  });

  it("neutralises an ANSI escape sequence by making the ESC visible", () => {
    expect(showControls("\u001b[31mred\u001b[0m")).toBe(`${marker(0x1b)}[31mred${marker(0x1b)}[0m`);
  });

  it("marks each bidirectional override and isolate, and nothing next to them", () => {
    for (const code of [0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069]) {
      expect(showControls(String.fromCodePoint(code)), `U+${code.toString(16)}`).toBe(marker(code));
    }
    // The range edges are exact: the paragraph separator, the narrow no-break space and the
    // neighbours of the isolate block are ordinary characters.
    for (const code of [0x2029, 0x202f, 0x2065, 0x206a]) {
      const char = String.fromCodePoint(code);
      expect(showControls(char), `U+${code.toString(16)}`).toBe(char);
    }
  });

  it("makes a right-to-left override in a file name visible", () => {
    expect(showControls("invoice\u202Egnp.exe")).toBe(`invoice${marker(0x202e)}gnp.exe`);
  });

  it("does not touch ordinary text in any script, including characters outside the BMP", () => {
    const samples = [
      "plain ASCII",
      "caf\u00e9 \u00fcber",
      "\u4f60\u597d",
      "\u05e9\u05dc\u05d5\u05dd",
      "\ud83d\ude00 \ud83d\udc4d",
      "\u00a0",
    ];
    for (const sample of samples) {
      expect(showControls(sample)).toBe(sample);
    }
  });

  it("is idempotent, because a marker is itself plain text", () => {
    const once = showControls("a\u0000b\u001bc\u202Ed\re");
    expect(showControls(once)).toBe(once);
  });

  it("never leaves a control or override in its output", () => {
    let everything = "";
    for (let code = 0; code <= 0xa0; code += 1) everything += String.fromCharCode(code);
    everything += "\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069";
    const out = showControls(everything).replace(/[\t\n]|\r\n/g, "");
    expect(ANY_CONTROL.test(out)).toBe(false);
    expect(ANY_BIDI_OVERRIDE.test(out)).toBe(false);
  });
});

describe("clip", () => {
  it("returns text that already fits unchanged", () => {
    expect(clip("abc", 3)).toBe("abc");
    expect(clip("", 0)).toBe("");
  });

  it("cuts to the limit and adds an ellipsis", () => {
    expect(clip("abcdef", 3)).toBe("abc\u2026");
  });

  it("does not leave half of a surrogate pair at the cut", () => {
    const text = "ab\ud83d\ude00cd";
    expect(clip(text, 3)).toBe("ab\u2026");
    expect(clip(text, 4)).toBe("ab\ud83d\ude00\u2026");
  });

  it("is well formed for every limit over text made only of surrogate pairs", () => {
    const text = "\ud83d\ude00".repeat(8);
    for (let max = 0; max <= text.length + 1; max += 1) {
      const out = clip(text, max);
      expect(isWellFormed(out), `max ${max}`).toBe(true);
    }
  });
});

describe("oneLine", () => {
  it("collapses every run of whitespace, newlines and tabs to one space and trims", () => {
    expect(oneLine("  first \n\n second\t\tthird  ")).toBe("first second third");
  });

  it("makes controls visible", () => {
    expect(oneLine("a\u001b[31mb")).toBe(`a${marker(0x1b)}[31mb`);
  });

  it("never emits a control or override, whichever character it is given", () => {
    for (let code = 0; code <= 0xa0; code += 1) {
      const out = oneLine(`a${String.fromCharCode(code)}b`);
      expect(ANY_CONTROL.test(out), `U+${code.toString(16)}`).toBe(false);
    }
    expect(ANY_BIDI_OVERRIDE.test(oneLine("a\u202eb\u2066c"))).toBe(false);
  });

  it("cuts to the limit, which defaults to 200", () => {
    expect(oneLine("x".repeat(500))).toBe(`${"x".repeat(200)}\u2026`);
    expect(oneLine("x".repeat(500), 10)).toBe(`${"x".repeat(10)}\u2026`);
  });

  it("returns an empty string for blank input", () => {
    expect(oneLine(" \n\t ")).toBe("");
  });
});

describe("plural", () => {
  it("uses the singular only for exactly one", () => {
    expect(plural(1, "trial")).toBe("1 trial");
    expect(plural(0, "trial")).toBe("0 trials");
    expect(plural(2, "trial")).toBe("2 trials");
  });

  it("takes an explicit plural for words that do not just add an s", () => {
    expect(plural(1, "match", "matches")).toBe("1 match");
    expect(plural(3, "match", "matches")).toBe("3 matches");
  });
});
