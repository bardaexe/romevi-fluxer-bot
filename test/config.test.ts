// Copyright (c) 2026 ROME VI and the ROME VI contributors.
// SPDX-License-Identifier: LicenseRef-ROMEVI-1.0

import { test } from "node:test";
import assert from "node:assert/strict";
import { createPrivateKey, generateKeyPairSync } from "node:crypto";
import { normalizePem } from "../src/config.ts";

const RSA_BITS = 2048;
const pem = generateKeyPairSync("rsa", { modulusLength: RSA_BITS }).privateKey.export({
  type: "pkcs1",
  format: "pem",
}) as string;

const readable = (value: string | undefined): void => {
  assert.ok(value);
  assert.doesNotThrow(() => createPrivateKey(value));
};

test("a key pasted with real line breaks is read", () => {
  readable(normalizePem(pem));
});

test("a key with every line break written as \\n is read", () => {
  readable(normalizePem(pem.replace(/\n/g, "\\n")));
});

test("a key with both real line breaks and \\n, and with \\r, is read", () => {
  readable(normalizePem(pem.replace(/\n/g, "\\n\r\n")));
});

test("an empty value gives no key", () => {
  assert.equal(normalizePem(undefined), undefined);
  assert.equal(normalizePem("  \\n "), undefined);
});
