// Copyright (c) 2026 ROME VI and the ROME VI contributors.
// SPDX-License-Identifier: LicenseRef-ROMEVI-1.0

import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, createVerify } from "node:crypto";
import { GitHub } from "../src/github.ts";
import { mockFetch } from "./helpers.ts";

const auth = { token: "t", clientId: "id", clientSecret: "sec" };
const repos = ["o/a", "o/b"];

const pr = (id: number, repo: string) => ({ id, repository_url: `https://api.github.com/repos/${repo}` });
const search = (approved: object[], merged: object[]) =>
  mockFetch({
    "GET review%3Aapproved": () => ({ items: approved }),
    "GET is%3Amerged": () => ({ items: merged }),
  });

test("contributor when a pull request was approved", async () => {
  const { fn, calls } = search([pr(1, "o/b")], []);
  const r = await new GitHub(auth, repos, 1, fn).checkContributor("alice");
  assert.deepEqual(r, { status: "contributed", repos: ["o/b"] });
  const query = decodeURIComponent(calls[0]!.url);
  assert.match(query, /is:pr author:alice review:approved repo:o\/a repo:o\/b/);
  assert.equal((calls[0]!.init!.headers as Record<string, string>).Authorization, "Bearer t");
});

test("contributor when a pull request was merged without a review", async () => {
  const { fn } = search([], [pr(2, "o/a")]);
  assert.deepEqual(await new GitHub(auth, repos, 1, fn).checkContributor("alice"), {
    status: "contributed",
    repos: ["o/a"],
  });
});

test("not a contributor without an accepted pull request (commits do not count)", async () => {
  const { fn, calls } = search([], []);
  assert.deepEqual(await new GitHub(auth, repos, 1, fn).checkContributor("bob"), { status: "not_contributor" });
  assert.ok(calls.every((c) => !c.url.includes("/commits")));
});

test("a search failure gives error, never not_contributor", async () => {
  const { fn } = mockFetch({
    "GET review%3Aapproved": () => new Response("{}", { status: 403 }),
    "GET is%3Amerged": () => ({ items: [] }),
  });
  assert.equal((await new GitHub(auth, repos, 1, fn).checkContributor("bob")).status, "error");
});

test("the minimum counts a pull request that is both approved and merged once", async () => {
  const { fn } = search([pr(7, "o/a")], [pr(7, "o/a")]);
  assert.equal((await new GitHub(auth, repos, 2, fn).checkContributor("d")).status, "not_contributor");
  const { fn: fn2 } = search([pr(7, "o/a")], [pr(8, "o/b")]);
  assert.equal((await new GitHub(auth, repos, 2, fn2).checkContributor("d")).status, "contributed");
});

test("login is url-encoded", async () => {
  const { fn, calls } = search([], []);
  await new GitHub(auth, ["o/a"], 1, fn).checkContributor("a&b=c");
  assert.match(calls[0]!.url, /author%3Aa%26b%3Dc/);
});

test("app mode: signs a valid RS256 JWT and caches the installation token", async () => {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  let now = 1_700_000_000_000;
  const { fn, calls } = mockFetch({
    "POST /app/installations/42/access_tokens": (_u, init) => {
      const jwt = (init!.headers as Record<string, string>).Authorization!.replace("Bearer ", "");
      const [h, b, s] = jwt.split(".") as [string, string, string];
      const v = createVerify("RSA-SHA256").update(`${h}.${b}`);
      assert.ok(v.verify(publicKey, Buffer.from(s, "base64url")));
      assert.equal(JSON.parse(Buffer.from(b, "base64url").toString()).iss, "7");
      return { token: "inst", expires_at: new Date(now + 3600_000).toISOString() };
    },
    "GET /commits": () => [],
  });
  const gh = new GitHub({ appId: "7", installationId: "42", privateKey, clientId: "i", clientSecret: "s" }, ["o/a"], 1, fn, () => now);
  await gh.checkContributor("x");
  await gh.checkContributor("y");
  assert.equal(calls.filter((c) => c.method === "POST").length, 1);
  assert.equal((calls[2]!.init!.headers as Record<string, string>).Authorization, "Bearer inst");
  now += 3600_000; // expired
  await gh.checkContributor("z");
  assert.equal(calls.filter((c) => c.method === "POST").length, 2);
});

test("oauth identify exchanges the code and returns id and login", async () => {
  const { fn } = mockFetch({
    "POST https://github.com/login/oauth/access_token": () => ({ access_token: "ut" }),
    "GET https://api.github.com/user": (_u, init) => {
      assert.equal((init!.headers as Record<string, string>).Authorization, "Bearer ut");
      return { id: 9, login: "eve" };
    },
  });
  const gh = new GitHub(auth, repos, 1, fn);
  assert.deepEqual(await gh.identify("c", "http://x/cb"), { id: 9, login: "eve" });
  assert.match(gh.authorizeUrl("S", "http://x/cb"), /state=S/);
});
