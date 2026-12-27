import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiError, fetchJson } from "../lib/fetch-json.ts";
import { withJsonErrors } from "../lib/json-errors.ts";

const read = (answer) => fetchJson("/api/state", "ideas", {}, async () => answer());
const failsWith = (status, message) => (error) => {
  assert.ok(error instanceof ApiError);
  assert.equal(error.status, status);
  if (message) assert.match(error.message, message);
  return true;
};

test("a good answer comes back parsed", async () => {
  assert.deepEqual(await read(() => Response.json({ ideas: [1] })), { ideas: [1] });
});

test("every unusable answer is one kind of error", async () => {
  await assert.rejects(read(() => new Response(null, { status: 500 })), failsWith(500));
  // A proxy in front of the app cannot say whether the app saved the write.
  await assert.rejects(read(() => new Response("<html>", { status: 502 })), failsWith(null, /502/));
  await assert.rejects(read(() => Response.json({ error: "Card not found" }, { status: 404 })), failsWith(404, /Card not found/));
  await assert.rejects(read(() => new Response("")), failsWith(null));
  await assert.rejects(read(() => new Response('{"ideas":[{"id":1')), failsWith(null));
  await assert.rejects(read(() => new Response("null")), failsWith(null));
  await assert.rejects(read(() => Response.json({ other: 1 })), failsWith(null));
  await assert.rejects(read(() => { throw new TypeError("Failed to fetch"); }), failsWith(null));
});

test("an answer that breaks off while it is read is an error", async () => {
  const body = new ReadableStream({ pull(controller) { controller.error(new Error("connection lost")); } });
  await assert.rejects(read(() => new Response(body)), failsWith(null));
});

test("a request that never answers ends at its deadline", async () => {
  const hangs = (_url, { signal }) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
  await assert.rejects(fetchJson("/api/state", "ideas", { signal: AbortSignal.timeout(20) }, hangs), failsWith(null));
});

test("an empty server error becomes JSON, other answers pass through", async (t) => {
  t.mock.method(console, "error", () => undefined);
  for (const broken of [async () => new Response(null, { status: 500 }), async () => { throw new Error("disk full"); }]) {
    const response = await withJsonErrors(broken);
    assert.equal(response.status, 500);
    assert.equal(typeof (await response.json()).error, "string");
  }
  const conflict = Response.json({ error: "Card changed" }, { status: 409 });
  assert.equal(await withJsonErrors(async () => conflict), conflict);
  const detailed = Response.json({ error: "Task could not be queued." }, { status: 500 });
  assert.equal(await withJsonErrors(async () => detailed), detailed);
});
