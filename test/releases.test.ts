// Copyright (c) 2026 ROME VI and the ROME VI contributors.
// SPDX-License-Identifier: LicenseRef-ROMEVI-1.0

import { test } from "node:test";
import assert from "node:assert/strict";
import { Store } from "../src/db.ts";
import { pollReleases, formatRelease } from "../src/releases.ts";
import type { Release } from "../src/github.ts";
import { FakeFluxer } from "./helpers.ts";

const rel = (id: number, extra: Partial<Release> = {}): Release => ({
  id, repo: "o/server", tag: `v${id}`, name: `v${id}`, url: `https://x/${id}`, body: "notes", prerelease: false, draft: false, ...extra,
});

test("first poll seeds silently, later polls post only new releases once", async () => {
  const store = new Store(":memory:");
  const fluxer = new FakeFluxer();
  let list = [rel(1), rel(2)];
  const src = { listReleases: async () => list };
  assert.equal(await pollReleases(["o/server"], "ann", store, src, fluxer), 0);
  list = [rel(3), rel(2), rel(1), rel(4, { draft: true })];
  assert.equal(await pollReleases(["o/server"], "ann", store, src, fluxer), 1);
  assert.equal(await pollReleases(["o/server"], "ann", store, src, fluxer), 0);
  assert.match(fluxer.sent[0]!.content, /server v3/);
});

test("format includes url and pre-release marker", () => {
  assert.match(formatRelease(rel(5, { prerelease: true })), /pre-release[\s\S]*https:\/\/x\/5/);
});
