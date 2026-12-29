import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import assert from "node:assert/strict";

const GUARD = path.join(path.dirname(fileURLToPath(import.meta.url)), "check-rename.mjs");
const FORMER = ["c", "e", "o", "o", "s"].join("");
const FORMER_UPPER = FORMER.toUpperCase();
const FORMER_MIXED = ["C", "e", "O", "o", "S"].join("");
const FORMER_SPACED = ["CEO", "OS"].join(" ");
const FORMER_HYPHEN = ["ceo", "os"].join("-");
const FORMER_UNDERSCORE = ["ceo", "os"].join("_");

function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tynkos-rename-"));
  spawnSync("git", ["init"], { cwd: dir, encoding: "utf8" });
  spawnSync("git", ["config", "user.email", "dev@example.test"], { cwd: dir });
  spawnSync("git", ["config", "user.name", "Rename Guard"], { cwd: dir });
  fs.mkdirSync(path.join(dir, "scripts"));
  fs.copyFileSync(GUARD, path.join(dir, "scripts", "check-rename.mjs"));
  fs.writeFileSync(
    path.join(dir, "scripts", "rename-allowlist.json"),
    JSON.stringify({ entries: [] }, null, 2),
  );
  return dir;
}

function runGuard(dir) {
  return spawnSync(process.execPath, [path.join(dir, "scripts", "check-rename.mjs")], {
    cwd: dir,
    encoding: "utf8",
  });
}

function writeAllowlist(dir, entries) {
  const allowPath = path.join(dir, "scripts", "rename-allowlist.json");
  fs.writeFileSync(allowPath, JSON.stringify({ entries }, null, 2));
  const content = fs.readFileSync(allowPath, "utf8");
  const adjusted = entries.map((entry) => {
    if (entry.path !== "scripts/rename-allowlist.json") return entry;
    return { ...entry, count: content.split(entry.text).length - 1 };
  });
  fs.writeFileSync(allowPath, JSON.stringify({ entries: adjusted }, null, 2));
}

function encodePercent(text) {
  return [...text]
    .map((ch) => `%${ch.charCodeAt(0).toString(16).padStart(2, "0")}`)
    .join("");
}

test("ordinary CEO wording passes", () => {
  const dir = makeRepo();
  fs.writeFileSync(path.join(dir, "README.md"), "The CEO opened a Tynk OS Vault.\n");
  const result = runGuard(dir);
  assert.equal(result.status, 0, result.stderr);
});

test("clean Tynk OS content passes", () => {
  const dir = makeRepo();
  fs.writeFileSync(
    path.join(dir, "README.md"),
    "Tynk OS is the sovereign operating system.\nhttps://tynkos.org\n",
  );
  const result = runGuard(dir);
  assert.equal(result.status, 0, result.stderr);
});

test("former name in source fails", () => {
  const dir = makeRepo();
  fs.writeFileSync(path.join(dir, "README.md"), `Welcome to ${FORMER}\n`);
  const result = runGuard(dir);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /README\.md:1:/);
});

test("uppercase former name fails", () => {
  const dir = makeRepo();
  fs.writeFileSync(path.join(dir, "app.txt"), `${FORMER_UPPER}_ROOT\n`);
  const result = runGuard(dir);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /app\.txt:1:/);
});

test("mixed-case former name fails", () => {
  const dir = makeRepo();
  fs.writeFileSync(path.join(dir, "mixed.txt"), `${FORMER_MIXED}://vault\n`);
  const result = runGuard(dir);
  assert.equal(result.status, 1);
});

test("separated former display form fails", () => {
  const dir = makeRepo();
  fs.writeFileSync(path.join(dir, "notes.md"), `${FORMER_SPACED} launch\n`);
  const result = runGuard(dir);
  assert.equal(result.status, 1);
});

test("hyphen and underscore spacing variants fail", () => {
  const dir = makeRepo();
  fs.writeFileSync(
    path.join(dir, "spacing.txt"),
    `${FORMER_HYPHEN}\n${FORMER_UNDERSCORE}\n`,
  );
  const result = runGuard(dir);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /spacing\.txt:1:/);
  assert.match(result.stderr, /spacing\.txt:2:/);
});

test("percent-encoded former name fails", () => {
  const dir = makeRepo();
  const encoded = `%${FORMER.charCodeAt(0).toString(16)}${FORMER.slice(1)}`;
  fs.writeFileSync(path.join(dir, "link.txt"), `${encoded}://vault\n`);
  const result = runGuard(dir);
  assert.equal(result.status, 1);
});

test("invalid percent sequence does not disable decoding", () => {
  const dir = makeRepo();
  fs.writeFileSync(path.join(dir, "link.txt"), `%63${FORMER.slice(1)}%ZZ\n`);
  const result = runGuard(dir);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /link\.txt:1:/);
});

test("fully percent-encoded URL variant fails", () => {
  const dir = makeRepo();
  fs.writeFileSync(
    path.join(dir, "url.txt"),
    `https://example.test/${encodePercent(FORMER)}/docs\n`,
  );
  const result = runGuard(dir);
  assert.equal(result.status, 1);
});

test("plain URL variants fail", () => {
  const dir = makeRepo();
  fs.writeFileSync(
    path.join(dir, "urls.txt"),
    [
      `https://${FORMER}.org`,
      `https://github.com/${FORMER}/${FORMER}-hq`,
      `https://app.${FORMER}.org/auth/callback`,
    ].join("\n") + "\n",
  );
  const result = runGuard(dir);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /urls\.txt:1:/);
  assert.match(result.stderr, /urls\.txt:2:/);
  assert.match(result.stderr, /urls\.txt:3:/);
});

test("unicode-escaped former name fails", () => {
  const dir = makeRepo();
  fs.writeFileSync(path.join(dir, "escape.txt"), `\\u0063${FORMER.slice(1)}\n`);
  const result = runGuard(dir);
  assert.equal(result.status, 1);
});

test("former name in a file path fails", () => {
  const dir = makeRepo();
  fs.writeFileSync(path.join(dir, `${FORMER}.txt`), "ok\n");
  const result = runGuard(dir);
  assert.equal(result.status, 1);
  assert.match(result.stderr, new RegExp(`${FORMER}\\.txt:0:`));
});

test("UTF-16LE binary occurrence fails", () => {
  const dir = makeRepo();
  const buf = Buffer.alloc(FORMER.length * 2);
  for (let i = 0; i < FORMER.length; i += 1) buf.writeUInt16LE(FORMER.charCodeAt(i), i * 2);
  fs.writeFileSync(path.join(dir, "blob.bin"), buf);
  const result = runGuard(dir);
  assert.equal(result.status, 1);
});

test("exact allowlisted occurrence count passes and extra occurrence fails", () => {
  const dir = makeRepo();
  const allowed = `${FORMER}-dev`;
  fs.writeFileSync(path.join(dir, "infra.txt"), `bucket ${allowed}\n`);
  writeAllowlist(dir, [
    { path: "infra.txt", text: allowed, count: 1 },
    { path: "scripts/rename-allowlist.json", text: allowed, count: 1 },
  ]);
  let result = runGuard(dir);
  assert.equal(result.status, 0, result.stderr);

  fs.writeFileSync(path.join(dir, "infra.txt"), `bucket ${allowed}\nsecond ${allowed}\n`);
  result = runGuard(dir);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /count mismatch/);
});

test("allowlisted file still fails on a different former-name occurrence", () => {
  const dir = makeRepo();
  const allowed = `${FORMER}-dev`;
  fs.writeFileSync(path.join(dir, "infra.txt"), `bucket ${allowed} and ${FORMER}\n`);
  writeAllowlist(dir, [
    { path: "infra.txt", text: allowed, count: 1 },
    { path: "scripts/rename-allowlist.json", text: allowed, count: 1 },
  ]);
  const result = runGuard(dir);
  assert.equal(result.status, 1);
});

test("stale allowlist entry fails", () => {
  const dir = makeRepo();
  fs.writeFileSync(path.join(dir, "infra.txt"), "tynkos-dev\n");
  writeAllowlist(dir, [{ path: "infra.txt", text: `${FORMER}-dev`, count: 1 }]);
  const result = runGuard(dir);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /count mismatch/);
});

test("missing allowlisted file fails", () => {
  const dir = makeRepo();
  writeAllowlist(dir, [{ path: "gone.txt", text: FORMER, count: 1 }]);
  const result = runGuard(dir);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /no longer exists/);
});

test("stored ZIP entry name with former spelling fails", () => {
  const dir = makeRepo();
  const name = Buffer.from(`${FORMER}.txt`);
  const data = Buffer.from("ok");
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(0, 8);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(name.length, 26);
  fs.writeFileSync(path.join(dir, "pack.zip"), Buffer.concat([local, name, data]));
  const result = runGuard(dir);
  assert.equal(result.status, 1);
});
