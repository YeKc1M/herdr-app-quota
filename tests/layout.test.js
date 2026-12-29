import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
const readJson = (rel) => JSON.parse(read(rel));

function collectMods(node, out = new Set()) {
  if (!node || typeof node !== "object") return out;
  if (node.content?.mod) out.add(node.content.mod);
  if (node.content?.pane?.header?.content?.mod) out.add(node.content.pane.header.content.mod);
  for (const child of node.children ?? []) collectMods(child, out);
  return out;
}

function findById(node, id) {
  if (!node || typeof node !== "object") return null;
  if (node.id === id) return node;
  for (const child of node.children ?? []) {
    const found = findById(child, id);
    if (found) return found;
  }
  return null;
}

test("layouts/quota.json has valid schema, options, and mod references", () => {
  const layout = readJson("layouts/quota.json");
  assert.equal(layout.title, "Quota");
  assert.equal(layout.cloned_from?.name, "main");
  assert.equal(layout.preview, "mods/quota-tabs/preview.svg");

  for (const [key, opt] of Object.entries(layout.options)) {
    assert.match(key, /^[a-z_][a-z0-9_]*$/);
    assert.ok(opt.label && typeof opt.label === "string");
    assert.ok(opt.kind === "switch" || opt.kind === "choice");
  }
  assert.equal(layout.options.quota_in_sidebar.default, true);
  assert.equal(layout.options.quota_in_pane_header.default, true);
  assert.equal(layout.options.quota_alerts.default, false);

  const mods = collectMods(layout);
  for (const expected of ["quota-side", "quota-tabs", "quota-pane", "quota-panel"]) {
    assert.ok(mods.has(expected), `layout missing mod ${expected}`);
  }
  assert.ok(!mods.has("sheet-side"));
  assert.ok(!mods.has("sheet-tabs"));
  assert.ok(!mods.has("sheet-pane"));

  const quotaBlock = findById(layout, "quota");
  assert.equal(quotaBlock?.content?.mod, "quota-panel");
  assert.equal(quotaBlock?.content?.props?.bare, true);
});

test("all four mod.json files and keys.json are valid", () => {
  for (const name of ["quota-tabs", "quota-side", "quota-pane", "quota-panel"]) {
    const manifest = readJson(`mods/${name}/mod.json`);
    assert.equal(manifest.place, "none");
    assert.ok(typeof manifest.title === "string" && manifest.title.length > 0);
  }
  assert.equal(readJson("mods/quota-panel/mod.json").focusable, true);
  assert.ok(Array.isArray(readJson("mods/quota-tabs/mod.json").palette));

  const keys = readJson("keys.json");
  assert.equal(keys["layout:quota"]["ctrl-shift-q"], "quota-tabs.toggle-quota");
});

test("model.js and poller.js are real identical files across mods (no symlinks)", () => {
  const modelSrc = read("mods/quota-tabs/model.js");
  for (const name of ["quota-tabs", "quota-side", "quota-pane", "quota-panel"]) {
    const filePath = path.join(root, `mods/${name}/model.js`);
    assert.equal(fs.lstatSync(filePath).isSymbolicLink(), false, `${name}/model.js must not be a symlink`);
    assert.equal(fs.readFileSync(filePath, "utf8"), modelSrc, `${name}/model.js differs from quota-tabs/model.js`);
  }

  const pollerSrc = read("mods/quota-tabs/poller.js");
  for (const name of ["quota-tabs", "quota-panel"]) {
    const filePath = path.join(root, `mods/${name}/poller.js`);
    assert.equal(fs.lstatSync(filePath).isSymbolicLink(), false, `${name}/poller.js must not be a symlink`);
    assert.equal(fs.readFileSync(filePath, "utf8"), pollerSrc, `${name}/poller.js differs from quota-tabs/poller.js`);
  }
});

test("cloned mods rewrite self-references from sheet-* to quota-*", () => {
  assert.ok(!read("mods/quota-tabs/main.js").includes("mods/sheet-tabs/"));
  assert.ok(!read("mods/quota-tabs/main.js").includes('mod: "sheet-tabs"'));
  assert.ok(!read("mods/quota-side/main.js").includes('mod: "sheet-side"'));
  assert.ok(!read("mods/quota-side/spaces.js").includes('mod: "sheet-side"'));
});
