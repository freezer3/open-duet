import assert from "node:assert/strict";
import { test } from "node:test";

const DAY = 86_400_000;
const saved = new Map();
// Object.keys(localStorage) lists the stored keys in a browser.
const localStorage = new Proxy({
  getItem: (key) => saved.get(key) ?? null,
  setItem: (key, value) => { saved.set(key, value); },
  removeItem: (key) => { saved.delete(key); },
}, { ownKeys: () => [...saved.keys()], getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }) });
const storageListeners = [];
globalThis.window = { localStorage, addEventListener: (_type, listener) => storageListeners.push(listener) };
let launches = 0;
const openApp = () => import(`../lib/drafts.ts?launch=${++launches}`);

test("a relaunched app has the text and knows when it may have been sent", async () => {
  const first = await openApp();
  first.writeDraft("task", "Order pads");
  first.writeDraft("note:1", "make it shorter");
  first.markDraftSent("task", true);
  first.markDraftSent("missing", true);
  const second = await openApp();
  assert.equal(second.readDraft("task"), "Order pads");
  assert.equal(second.readDraft("missing"), null);
  assert.equal(JSON.parse(saved.get("radar-draft:task")).sent, true);
  assert.equal(JSON.parse(saved.get("radar-draft:note:1")).sent, false);
  second.writeDraft("task", "Order pads and tubes");
  assert.equal(JSON.parse(saved.get("radar-draft:task")).sent, false);
  second.dropDrafts("note:");
  assert.equal(saved.has("radar-draft:note:1"), false);
});

test("old and broken entries are cleaned up, other keys stay", async () => {
  saved.clear();
  saved.set("radar-draft:old", JSON.stringify({ text: "x", at: Date.now() - 15 * DAY }));
  saved.set("radar-draft:raw", "not json");
  saved.set("other", "keep");
  const app = await openApp();
  assert.equal(app.readDraft("old"), null);
  assert.deepEqual([...saved.keys()], ["other"]);
});

test("text sent in one tab is gone in the other", async () => {
  saved.clear();
  const app = await openApp();
  app.writeDraft("task", "Order pads");
  assert.equal(app.hasDrafts("task"), true);
  storageListeners.at(-1)({ key: "radar-draft:task", newValue: JSON.stringify({ text: "Order pads", sent: true, at: Date.now() }) });
  assert.equal(app.readDraft("task"), "Order pads");
  storageListeners.at(-1)({ key: "radar-draft:task", newValue: null });
  assert.equal(app.readDraft("task"), null);
});
