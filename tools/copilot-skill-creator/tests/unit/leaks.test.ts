import { describe, expect, it } from "vitest";
import { mentionsPath } from "../support/leaks.ts";

const HOME = "C:\\Users\\jane doe";

describe("mentionsPath", () => {
  it("sees a path in the shape runtime telemetry gives it, with four backslashes per separator", () => {
    const line = JSON.stringify({
      type: "tool.execution_complete",
      data: {
        toolTelemetry: {
          restrictedProperties: { filePaths: JSON.stringify([`${HOME}\\AppData\\ws\\report.md`]) },
        },
      },
    });
    expect(line).toContain("C:\\\\\\\\Users\\\\\\\\jane doe");
    expect(mentionsPath(line, HOME)).toBe(true);
  });

  it("sees the same path with one separator, forward slashes, mixed separators or another case", () => {
    for (const spelling of [
      "C:\\Users\\jane doe\\x",
      "C:\\\\Users\\\\jane doe\\\\x",
      "C:/Users/jane doe/x",
      "C:\\Users/jane doe\\x",
      "c:\\USERS\\Jane Doe\\x",
    ]) {
      expect(mentionsPath(`opened ${spelling} twice`, HOME), spelling).toBe(true);
    }
  });

  it("does not report a different directory", () => {
    expect(mentionsPath("C:\\Users\\someone else\\x and D:\\data and <sandbox>\\ws", HOME)).toBe(
      false,
    );
    expect(mentionsPath("%USERPROFILE%\\x", HOME)).toBe(false);
  });

  it.each([
    ["a file URL", "file:///C:/Users/jane%20doe/x.md"],
    ["a URL-encoded path", "p=C%3A%5CUsers%5Cjane%20doe%5Cx"],
    ["a URL-encoded path in lower case", "p=c%3a%5cusers%5cjane%20doe%5cx"],
    ["the Git Bash spelling", "cd /c/Users/jane doe/x"],
    ["the WSL spelling", "cd /mnt/c/Users/jane doe/x"],
  ])("sees the path written as %s", (_, text) => {
    expect(mentionsPath(text, HOME)).toBe(true);
  });

  it("does not report another drive in those spellings", () => {
    for (const text of [
      "cd /d/Users/jane doe/x",
      "cd /mnt/d/Users/jane doe/x",
      "p=D%3A%5CUsers%5Cjane%20doe",
      "file:///D:/Users/jane%20doe/x",
    ]) {
      expect(mentionsPath(text, HOME), text).toBe(false);
    }
  });
});
