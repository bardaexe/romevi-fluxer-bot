// Copyright (c) 2026 ROME VI and the ROME VI contributors.
// SPDX-License-Identifier: LicenseRef-ROMEVI-1.0

import { test } from "node:test";
import assert from "node:assert/strict";
import { Store } from "../src/db.ts";
import { ContributorService, type ContributionChecker } from "../src/service.ts";
import type { CheckResult } from "../src/github.ts";
import { FakeFluxer } from "./helpers.ts";

function setup(result: CheckResult) {
  const store = new Store(":memory:");
  const fluxer = new FakeFluxer();
  fluxer.members.set("u1", []);
  const checker: ContributionChecker & { result: CheckResult; logins: string[] } = {
    result, logins: [],
    async checkContributor(l) { this.logins.push(l); return this.result; },
    async loginForId() { return "renamed"; },
  };
  store.upsertLink("u1", 100, "alice");
  const svc = new ContributorService("g1", "R", store, checker, fluxer);
  return { store, fluxer, checker, svc };
}

test("grants the role to a contributor", async () => {
  const { svc, fluxer, store } = setup({ status: "contributed", repos: ["o/a"] });
  assert.deepEqual(await svc.sync("u1"), { status: "granted", repos: ["o/a"] });
  assert.deepEqual(fluxer.members.get("u1"), ["R"]);
  assert.equal(store.getLink("u1")!.contributor, 1);
});

test("second sync keeps the role and does not re-add", async () => {
  const { svc, fluxer } = setup({ status: "contributed", repos: ["o/a"] });
  await svc.sync("u1");
  assert.equal((await svc.sync("u1")).status, "kept");
  assert.deepEqual(fluxer.members.get("u1"), ["R"]);
});

test("revokes when no longer a contributor", async () => {
  const { svc, fluxer, checker } = setup({ status: "contributed", repos: ["o/a"] });
  await svc.sync("u1");
  checker.result = { status: "not_contributor" };
  assert.equal((await svc.sync("u1")).status, "revoked");
  assert.deepEqual(fluxer.members.get("u1"), []);
});

test("non contributor gets nothing", async () => {
  const { svc, fluxer } = setup({ status: "not_contributor" });
  assert.equal((await svc.sync("u1")).status, "none");
  assert.deepEqual(fluxer.members.get("u1"), []);
});

test("GitHub outage never strips an existing role", async () => {
  const { svc, fluxer, checker } = setup({ status: "contributed", repos: ["o/a"] });
  await svc.sync("u1");
  checker.result = { status: "error", reason: "HTTP 500" };
  assert.equal((await svc.sync("u1")).status, "error");
  assert.deepEqual(fluxer.members.get("u1"), ["R"]);
});

test("role API failure is reported, result not stored", async () => {
  const { svc, fluxer, store } = setup({ status: "contributed", repos: ["o/a"] });
  fluxer.failAdd = true;
  assert.equal((await svc.sync("u1")).status, "error");
  assert.equal(store.getLink("u1")!.contributor, 0);
});

test("user who left the server reports not_member", async () => {
  const { svc, fluxer } = setup({ status: "contributed", repos: ["o/a"] });
  fluxer.members.delete("u1");
  assert.equal((await svc.sync("u1")).status, "not_member");
});

test("unlink removes role and link", async () => {
  const { svc, fluxer, store } = setup({ status: "contributed", repos: ["o/a"] });
  await svc.sync("u1");
  assert.equal(await svc.unlink("u1"), true);
  assert.deepEqual(fluxer.members.get("u1"), []);
  assert.equal(store.getLink("u1"), undefined);
  assert.equal(await svc.unlink("u1"), false);
});

test("recheckAll refreshes renamed logins and drops members who left", async () => {
  const { svc, store, fluxer, checker } = setup({ status: "contributed", repos: ["o/a"] });
  store.upsertLink("u2", 200, "gone");
  const stats = await svc.recheckAll();
  assert.equal(stats.checked, 2);
  assert.equal(stats.changed, 1);
  assert.equal(stats.removed, 1);
  assert.equal(store.getLink("u2"), undefined);
  assert.equal(store.getLink("u1")!.github_login, "renamed");
  assert.ok(checker.logins.includes("renamed"));
  assert.deepEqual(fluxer.members.get("u1"), ["R"]);
});
