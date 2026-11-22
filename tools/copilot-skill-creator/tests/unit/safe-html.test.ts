import { describe, expect, it } from "vitest";
import { escapeHtml, html, joinHtml, raw, SafeHtml } from "../../src/reporting/safe-html.ts";

describe("escapeHtml", () => {
  it("escapes the five characters that matter in text and in quoted attributes", () => {
    expect(escapeHtml(`& < > " '`)).toBe("&amp; &lt; &gt; &quot; &#39;");
  });

  it("escapes an ampersand that already starts an entity, because text is text", () => {
    expect(escapeHtml("&lt;")).toBe("&amp;lt;");
  });

  it("makes control characters visible as well", () => {
    expect(escapeHtml("a\u001b[31mb")).toBe("a\\u{1b}[31mb");
    expect(escapeHtml("\u202E")).toBe("\\u{202e}");
  });

  it("leaves ordinary text, whitespace and non-ASCII characters alone", () => {
    expect(escapeHtml("caf\u00e9\n\t\u4f60\u597d \ud83d\ude00")).toBe(
      "caf\u00e9\n\t\u4f60\u597d \ud83d\ude00",
    );
  });
});

describe("html template tag", () => {
  it("escapes interpolated text but not the template's own markup", () => {
    const out = html`<td>${"<b>x</b>"}</td>`;
    expect(out.value).toBe("<td>&lt;b&gt;x&lt;/b&gt;</td>");
  });

  it("cannot be broken out of from a quoted attribute", () => {
    const hostile = `" onmouseover="alert(1)`;
    const out = html`<a title="${hostile}">x</a>`;
    expect(out.value).toBe(`<a title="&quot; onmouseover=&quot;alert(1)">x</a>`);
    expect(out.value).not.toMatch(/title="[^"]*"\s+onmouseover/);
    const single = html`<a title='${"' onclick='x"}'>x</a>`;
    expect(single.value).toBe("<a title='&#39; onclick=&#39;x'>x</a>");
  });

  it("does not double-escape markup that is already safe", () => {
    const inner = html`<b>${"a & b"}</b>`;
    const outer = html`<p>${inner}</p>`;
    expect(outer.value).toBe("<p><b>a &amp; b</b></p>");
  });

  it("treats a string that merely looks like markup as text", () => {
    const outer = html`<p>${"<b>not safe</b>"}</p>`;
    expect(outer.value).toBe("<p>&lt;b&gt;not safe&lt;/b&gt;</p>");
  });

  it("lets raw() through untouched, for the page's own fixed fragments", () => {
    expect(html`<p>${raw("<br>")}</p>`.value).toBe("<p><br></p>");
  });

  it("flattens arrays, escaping the strings in them and keeping the safe parts", () => {
    const rows = ["<one>", html`<i>two</i>`, ["&", ["three"]]];
    expect(html`<ul>${rows}</ul>`.value).toBe("<ul>&lt;one&gt;<i>two</i>&amp;three</ul>");
  });

  it("renders nothing for null, undefined and booleans, so a condition can guard a fragment", () => {
    const show = false as boolean;
    expect(html`[${null}${undefined}${false}${true}]`.value).toBe("[]");
    expect(html`[${show && html`<b>x</b>`}]`.value).toBe("[]");
    expect(html`[${!show && html`<b>x</b>`}]`.value).toBe("[<b>x</b>]");
  });

  it("renders numbers as text, including zero", () => {
    expect(html`<td>${0}</td><td>${42}</td><td>${1.5}</td>`.value).toBe(
      "<td>0</td><td>42</td><td>1.5</td>",
    );
  });

  it("escapes values in every position, not just the first", () => {
    expect(html`${"<"}|${"&"}|${">"}`.value).toBe("&lt;|&amp;|&gt;");
  });

  it("makes a control character in interpolated data visible", () => {
    expect(html`<p>${"x\u001b[2Jy"}</p>`.value).toBe("<p>x\\u{1b}[2Jy</p>");
  });

  it("returns a SafeHtml whose string form is its value", () => {
    const out = html`<p>${"a"}</p>`;
    expect(out).toBeInstanceOf(SafeHtml);
    expect(String(out)).toBe("<p>a</p>");
  });
});

describe("joinHtml", () => {
  it("joins fragments, escaping the text ones, with a separator that is itself markup", () => {
    expect(joinHtml(["<a>", html`<b>`, "c"], "<br>").value).toBe("&lt;a&gt;<br><b><br>c");
  });

  it("joins with nothing by default", () => {
    expect(joinHtml(["a", "b"]).value).toBe("ab");
    expect(joinHtml([]).value).toBe("");
  });
});
