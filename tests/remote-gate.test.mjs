import assert from "node:assert/strict";
import { test } from "node:test";
import { localHeaders, readRemoteAccess, refuseRemote } from "../lib/remote-gate.ts";

const access = { origin: "https://agency.example.ts.net", user: "owner@example.com" };
const good = { host: "agency.example.ts.net", "tailscale-user-login": "owner@example.com" };
const refuse = (headers, method = "GET", url = "/api/state") => refuseRemote({ method, url, headers: { ...good, ...headers } }, access);
const fromPage = { origin: access.origin, "sec-fetch-site": "same-origin", "sec-fetch-mode": "cors", "sec-fetch-dest": "empty" };

test("the owner reads and decides from the app's own page", () => {
  assert.equal(refuse({}), null);
  assert.equal(refuse({ "tailscale-user-login": "Owner@Example.com" }), null);
  assert.equal(refuse(fromPage, "POST"), null);
  assert.equal(refuse({ "sec-fetch-site": "none", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" }, "GET", "/"), null);
  assert.equal(refuse({ "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" }, "GET", "/?card=3"), null);
});

test("nobody else gets in", () => {
  assert.ok(refuse({ "tailscale-user-login": undefined }));
  assert.ok(refuse({ "tailscale-user-login": "" }));
  assert.ok(refuse({ "tailscale-user-login": "guest@example.com" }));
  assert.ok(refuse({ "tailscale-user-login": "owner@example.com, guest@example.com" }));
  assert.ok(refuse({ host: "localhost:3100" }));
  assert.ok(refuse({ host: undefined }));
});

test("another website cannot act or read through the owner's browser", () => {
  assert.ok(refuse({ origin: "https://evil.example" }, "POST"));
  assert.ok(refuse({ origin: "null" }, "POST"));
  assert.ok(refuse({ origin: "http://localhost:3100" }, "POST"));
  assert.ok(refuse({}, "POST"));
  assert.ok(refuse({}, "DELETE", "/api/topics?id=x"));
  assert.ok(refuse({ "sec-fetch-site": "cross-site", "sec-fetch-mode": "no-cors", "sec-fetch-dest": "image" }));
  assert.ok(refuse({ "sec-fetch-site": "same-site", "sec-fetch-mode": "cors", "sec-fetch-dest": "empty" }));
  assert.ok(refuse({ "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate", "sec-fetch-dest": "iframe" }, "GET", "/"));
  assert.ok(refuse({ ...fromPage, "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" }, "POST"));
});

test("debug pages stay local, however the path is spelled", () => {
  for (const url of ["/__debug", "/cdn-cgi/local/explorer", "/%5f%5fdebug", "//cdn-cgi/x", "/CDN-CGI/x", "/%", "/./cdn-cgi/x", "/%2e/cdn-cgi/x", "/a/../__debug", "/x/%2e%2e/cdn-cgi/x", "/x/..\\cdn-cgi/x", "/\tcdn-cgi/x", "http://localhost/x"]) assert.ok(refuse({}, "GET", url), url);
});

test("an accepted request can never pass for a local agent", () => {
  const headers = localHeaders({ ...good, origin: access.origin, "content-type": "application/json", "x-radar-local-agent": "1", "x-radar-agent-key": "k", "x-forwarded-for": "100.64.0.1", forwarded: "for=x", cookie: "a=b" }, "http://localhost:3100");
  assert.deepEqual(headers, { host: "localhost:3100", origin: "http://localhost:3100", "content-type": "application/json", cookie: "a=b" });
  assert.equal("origin" in localHeaders(good, "http://localhost:3100"), false);
});

test("half a configuration stops the server instead of opening it", () => {
  assert.equal(readRemoteAccess({}), null);
  assert.deepEqual(readRemoteAccess({ AGENCY_REMOTE_ORIGIN: access.origin, AGENCY_REMOTE_USER: "Owner@example.com" }), access);
  assert.throws(() => readRemoteAccess({ AGENCY_REMOTE_ORIGIN: access.origin }));
  assert.throws(() => readRemoteAccess({ AGENCY_REMOTE_USER: "owner@example.com" }));
  assert.throws(() => readRemoteAccess({ AGENCY_REMOTE_ORIGIN: "http://agency.example.ts.net", AGENCY_REMOTE_USER: "a" }));
  assert.throws(() => readRemoteAccess({ AGENCY_REMOTE_ORIGIN: "https://agency.example.ts.net/", AGENCY_REMOTE_USER: "a" }));
});
