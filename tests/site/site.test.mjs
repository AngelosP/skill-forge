import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";

const deployment = new URL("https://angelosp.github.io/skill-forge/");
const root = path.resolve(import.meta.dirname, "..", "..", "site");
const entries = readdirSync(root, { recursive: true, withFileTypes: true });
const files = new Map(
  entries
    .filter((entry) => entry.isFile())
    .map((entry) => {
      const filename = path.join(entry.parentPath, entry.name);
      return [
        path.relative(root, filename).split(path.sep).join("/"),
        readFileSync(filename, "utf8"),
      ];
    }),
);

function decodeAttribute(value) {
  const entities = { amp: "&", quot: '"', apos: "'", lt: "<", gt: ">" };
  return value.replace(/&(amp|quot|apos|lt|gt|#x[\da-f]+|#\d+);/gi, (_, entity) => {
    if (!entity.startsWith("#")) return entities[entity.toLowerCase()];
    const hex = entity[1].toLowerCase() === "x";
    return String.fromCodePoint(Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10));
  });
}

function elements(source) {
  const tags = source
    .replace(/<!--[\s\S]*?-->/g, "")
    .matchAll(/<([a-z][\w:-]*)\b((?:[^"'<>]|"[^"]*"|'[^']*')*)>/gi);
  return [...tags].map(([, tag, body]) => ({
    tag: tag.toLowerCase(),
    attributes: new Map(
      [...body.matchAll(/\s([^\s=/'">]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g)]
        .map(([, name, quoted, single, bare]) => [
          name.toLowerCase(),
          decodeAttribute(quoted ?? single ?? bare),
        ]),
    ),
  }));
}

const markup = new Map(
  [...files]
    .filter(([name]) => /\.(html|svg)$/.test(name))
    .map(([name, source]) => [name, elements(source)]),
);
const references = [];
for (const [source, tags] of markup) {
  for (const { tag, attributes } of tags) {
    for (const attribute of ["href", "src"]) {
      if (attributes.has(attribute)) {
        references.push({
          source,
          value: attributes.get(attribute),
          asset: attribute === "src" || !["a", "area"].includes(tag),
        });
      }
    }
  }
}
for (const [source, text] of files) {
  if (!source.endsWith(".css")) continue;
  const css = text.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const match of css.matchAll(
    /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]+))\s*\)|@import\s+(?:"([^"]*)"|'([^']*)')/gi,
  )) {
    references.push({
      source,
      value: match.slice(1).find((value) => value !== undefined),
      asset: true,
    });
  }
}

function localTarget({ source, value, asset }) {
  const url = new URL(value, new URL(source, deployment));
  assert.equal(url.protocol, "https:", `${source}: unsupported link ${value}`);
  if (url.origin !== deployment.origin) {
    assert.equal(asset, false, `${source}: asset ${value} is not in the Pages upload`);
    return undefined;
  }
  assert.ok(
    url.pathname.startsWith(deployment.pathname),
    `${source}: ${value} escapes /skill-forge/; link to repository docs with an absolute GitHub URL`,
  );
  let filename = decodeURIComponent(url.pathname.slice(deployment.pathname.length));
  if (!filename || filename.endsWith("/")) filename += "index.html";
  return { filename, fragment: decodeURIComponent(url.hash.slice(1)) };
}

test("local links and assets exist in the Pages upload with exact filename casing", () => {
  assert.ok(files.has("index.html"), "The site needs an index.html landing page");
  for (const entry of entries) {
    assert.ok(
      entry.isFile() || entry.isDirectory(),
      `Do not upload links or special files: ${entry.name}`,
    );
  }
  for (const reference of references) {
    const target = localTarget(reference);
    if (!target) continue;
    assert.ok(
      files.has(target.filename),
      `${reference.source}: ${reference.value} is not in site/ with that casing; repository docs need absolute GitHub URLs`,
    );
  }
});

test("local fragments resolve to unique anchors", () => {
  const anchors = new Map();
  for (const [source, tags] of markup) {
    const ids = tags
      .map(({ attributes }) => attributes.get("id"))
      .filter((id) => id !== undefined);
    assert.equal(new Set(ids).size, ids.length, `${source}: duplicate anchor ids`);
    anchors.set(source, new Set(ids));
  }
  for (const reference of references) {
    const target = localTarget(reference);
    if (!target?.fragment) continue;
    assert.ok(
      anchors.get(target.filename)?.has(target.fragment),
      `${reference.source}: missing anchor ${reference.value}`,
    );
  }
});

test("the homepage explains the intended-use and mistaken-load results", () => {
  const homepage = files.get("index.html");
  assert.match(homepage, /Turn the way you work into a skill GitHub Copilot can use/);
  assert.match(homepage, /chooses it for the right requests and gets the work right/);
  assert.match(homepage, /Picked by mistake<span class="measure-note">Look-alike requests · fewer is better<\/span>/);
  assert.match(homepage, /Picked on purpose<span class="measure-note">Matching requests · more is better<\/span>/);
  assert.match(homepage, /<td><span class="rate">0\.3%<\/span><span class="count">3\/1,116<\/span><\/td>/);
  assert.match(homepage, /<td><strong>96\.5%<\/strong><span class="count">717\/743<\/span><\/td>/);
});
