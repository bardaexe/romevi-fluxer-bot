// Copyright (c) 2026 ROME VI and the ROME VI contributors.
// SPDX-License-Identifier: LicenseRef-ROMEVI-1.0

import { test } from "node:test";
import assert from "node:assert/strict";
import { Store } from "../src/db.ts";
import { ContributorService } from "../src/service.ts";
import { CommandHandler } from "../src/commands.ts";
import type { CheckResult } from "../src/github.ts";
import { FakeFluxer, msg } from "./helpers.ts";

function setup(contributes = true) {
  const store = new Store(":memory:");
  const fluxer = new FakeFluxer();
  fluxer.members.set("u1", []);
  fluxer.members.set("u2", []);
  const checker = {
    async checkContributor(): Promise<CheckResult> {
      return contributes ? { status: "contributed", repos: ["o/a"] } : { status: "not_contributor" };
    },
  };
  const svc = new ContributorService("g1", "R", store, checker, fluxer);
  let now = 1_000_000;
  const h = new CommandHandler(
    { prefix: "!", guildId: "g1", commandChannelId: "c1", adminRoleIds: ["staff"], adminUserIds: [], publicUrl: "https://bot.example", repos: ["o/a"] },
    store, svc, fluxer, () => "bot", () => now,
  );
  return { store, fluxer, h, tick: (ms: number) => (now += ms), now: () => now };
}

test("link command sends the sign-in steps by direct message", async () => {
  const { h, fluxer } = setup();
  await h.handle(msg("!link"));
  const dm = fluxer.sent.find((s) => s.channel === "dm-u1");
  assert.ok(dm, "steps go to the member's direct message");
  assert.match(dm.content, /https:\/\/bot\.example\/github\/login/);
  const notice = fluxer.sent.find((s) => s.channel === "c1");
  assert.ok(notice && !/github\/login/.test(notice.content), "the channel only gets a notice");
});

test("link command falls back to the channel when direct messages are closed", async () => {
  const { h, fluxer } = setup();
  fluxer.dmClosed = true;
  await h.handle(msg("!link"));
  assert.equal(fluxer.sent.length, 1);
  assert.equal(fluxer.sent[0]!.channel, "c1");
  assert.match(fluxer.sent[0]!.content, /github\/login/);
});

test("verify works in a direct message and is not deleted there", async () => {
  const { h, fluxer, store, now } = setup();
  const code = store.createCode(100, "alice", 600_000, now());
  const m = msg(`!verify ${code}`, "u1", { guild_id: undefined, channel_id: "dm-u1" });
  await h.handle(m);
  assert.ok(!fluxer.deleted.includes(m.id));
  assert.deepEqual(fluxer.members.get("u1"), ["R"]);
  assert.equal(fluxer.sent.at(-1)!.channel, "dm-u1");
});

test("staff commands are refused in a direct message", async () => {
  const { h, fluxer } = setup();
  await h.handle(msg("!recheck", "u1", { guild_id: undefined, channel_id: "dm-u1", member: { roles: ["staff"] } }));
  assert.match(fluxer.sent.at(-1)!.content, /Only staff/);
});

test("full flow: code from the web page links the account and grants the role", async () => {
  const { h, fluxer, store, now } = setup();
  const code = store.createCode(100, "alice", 600_000, now());
  const m = msg(`!verify ${code}`);
  await h.handle(m);
  assert.ok(fluxer.deleted.includes(m.id), "code message is deleted");
  assert.deepEqual(fluxer.members.get("u1"), ["R"]);
  assert.equal(store.getLink("u1")!.github_login, "alice");
  assert.match(fluxer.sent.at(-1)!.content, /alice/);
});

test("code is single use", async () => {
  const { h, fluxer, store, now } = setup();
  const code = store.createCode(100, "alice", 600_000, now());
  await h.handle(msg(`!verify ${code}`));
  await h.handle(msg(`!verify ${code}`, "u2"));
  assert.deepEqual(fluxer.members.get("u2"), []);
  assert.match(fluxer.sent.at(-1)!.content, /wrong or expired/);
});

test("expired code is rejected", async () => {
  const { h, store, fluxer, tick, now } = setup();
  const code = store.createCode(100, "alice", 1000, now());
  tick(5000);
  await h.handle(msg(`!verify ${code}`));
  assert.equal(store.getLink("u1"), undefined);
  assert.match(fluxer.sent.at(-1)!.content, /wrong or expired/);
});

test("a GitHub account cannot be linked to two members", async () => {
  const { h, store, fluxer, now } = setup();
  await h.handle(msg(`!verify ${store.createCode(100, "alice", 600_000, now())}`));
  await h.handle(msg(`!verify ${store.createCode(100, "alice", 600_000, now())}`, "u2"));
  assert.equal(store.getLink("u2"), undefined);
  assert.match(fluxer.sent.at(-1)!.content, /already linked/);
});

test("verify attempts are throttled", async () => {
  const { h, fluxer } = setup();
  for (let i = 0; i < 6; i++) await h.handle(msg("!verify ABCDEFGHJK"));
  assert.match(fluxer.sent.at(-1)!.content, /Too many/);
});

test("unlink removes the role; status reports", async () => {
  const { h, store, fluxer, now } = setup();
  await h.handle(msg(`!verify ${store.createCode(100, "alice", 600_000, now())}`));
  await h.handle(msg("!status"));
  assert.match(fluxer.sent.at(-1)!.content, /Contributor: yes/);
  await h.handle(msg("!unlink"));
  assert.deepEqual(fluxer.members.get("u1"), []);
  assert.equal(store.getLink("u1"), undefined);
});

test("recheck is staff only", async () => {
  const { h, fluxer } = setup();
  await h.handle(msg("!recheck"));
  assert.match(fluxer.sent.at(-1)!.content, /Only staff/);
  await h.handle(msg("!recheck", "u2", { member: { roles: ["staff"] } }));
  assert.match(fluxer.sent.at(-1)!.content, /Done/);
});

test("ignores bots, other channels, other guilds and non commands", async () => {
  const { h, fluxer } = setup();
  await h.handle(msg("!help", "u1", { author: { id: "x", bot: true } }));
  await h.handle(msg("!help", "u1", { channel_id: "other" }));
  await h.handle(msg("!help", "u1", { guild_id: "other" }));
  await h.handle(msg("hello"));
  assert.equal(fluxer.sent.length, 0);
});
