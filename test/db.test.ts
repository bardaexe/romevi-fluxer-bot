// Copyright (c) 2026 ROME VI and the ROME VI contributors.
// SPDX-License-Identifier: LicenseRef-ROMEVI-1.0

import { test } from "node:test";
import assert from "node:assert/strict";
import { Store } from "../src/db.ts";

test("codes are stored hashed and are case-insensitive on use", () => {
  const s = new Store(":memory:");
  const c = s.createCode(1, "a");
  const raw = JSON.stringify(s.db.prepare("SELECT * FROM pending_codes").all());
  assert.ok(!raw.includes(c));
  assert.deepEqual(s.consumeCode(c.toLowerCase()), { githubId: 1, githubLogin: "a" });
  assert.equal(s.consumeCode(c), null);
});

test("oauth state is single use and expires", () => {
  const s = new Store(":memory:");
  const st = s.createState(1000, 0);
  assert.equal(s.consumeState(st, 5000), false);
  const st2 = s.createState(1000, 0);
  assert.equal(s.consumeState(st2, 500), true);
  assert.equal(s.consumeState(st2, 500), false);
});
