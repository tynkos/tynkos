#!/usr/bin/env node
/**
 * Deterministic rename guard for Tynk OS repositories.
 * Fails on any remaining former-name occurrence outside exact allowlisted hits.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

const ROOT = process.cwd();
const ALLOWLIST_REL = "scripts/rename-allowlist.json";
const FORMER = ["c", "e", "o", "o", "s"].join("");
const FORMER_SPACED = ["ceo", "os"].join(" ");
const FORMER_HYPHEN = ["ceo", "os"].join("-");
const FORMER_UNDERSCORE = ["ceo", "os"].join("_");
const NBSP = String.fromCharCode(0xa0);
const NNBSP = String.fromCharCode(0x202f);
const FIGSP = String.fromCharCode(0x2007);

const TEXT_PATTERNS = [
  new RegExp(FORMER, "gi"),
  new RegExp(`ceo[\\s${NBSP}${NNBSP}${FIGSP}_-]os`, "gi"),
];

function toPosix(relPath) {
  return relPath.split(path.sep).join("/");
}

function loadAllowlist() {
  const abs = path.join(ROOT, ALLOWLIST_REL);
  if (!fs.existsSync(abs)) {
    fail(`missing allowlist file ${ALLOWLIST_REL}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(abs, "utf8"));
  } catch (error) {
    fail(`invalid allowlist JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!parsed || !Array.isArray(parsed.entries)) {
    fail("allowlist must contain an entries array");
  }
  return parsed.entries;
}

function fail(message) {
  console.error(message);
  process.exit(1);
}

function listGitFiles() {
  let output;
  try {
    output = execFileSync(
      "git",
      ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
      { cwd: ROOT, encoding: "buffer" },
    );
  } catch (error) {
    fail(`git ls-files failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  return output
    .toString("utf8")
    .split("\0")
    .filter(Boolean)
    .map((entry) => toPosix(entry));
}

function decodeValidPercentSequences(value) {
  return value.replace(/%[0-9A-Fa-f]{2}/g, (seq) =>
    String.fromCharCode(Number.parseInt(seq.slice(1), 16)),
  );
}

function decodeUnicodeEscapes(value) {
  return value
    .replace(/\\u([0-9A-Fa-f]{4})/g, (_, hex) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    )
    .replace(/\\x([0-9A-Fa-f]{2})/g, (_, hex) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    );
}

function detectionViews(value) {
  const views = [value];
  const once = decodeValidPercentSequences(value);
  if (once !== value) views.push(once);
  const twice = decodeValidPercentSequences(once);
  if (twice !== once) views.push(twice);
  const unescaped = decodeUnicodeEscapes(value);
  if (unescaped !== value) views.push(unescaped);
  const unescapedDecoded = decodeUnicodeEscapes(once);
  if (unescapedDecoded !== once && unescapedDecoded !== unescaped) {
    views.push(unescapedDecoded);
  }
  return views;
}

function findMatches(value) {
  const found = [];
  for (const view of detectionViews(value)) {
    for (const pattern of TEXT_PATTERNS) {
      pattern.lastIndex = 0;
      let match;
      while ((match = pattern.exec(view)) !== null) {
        found.push(match[0]);
        if (match[0].length === 0) pattern.lastIndex += 1;
      }
    }
  }
  return found;
}

function countExact(haystack, needle) {
  if (!needle) return 0;
  let count = 0;
  let index = 0;
  while (index <= haystack.length - needle.length) {
    const found = haystack.indexOf(needle, index);
    if (found === -1) break;
    count += 1;
    index = found + needle.length;
  }
  return count;
}

function stripExactCount(line, text, remaining) {
  if (!text || remaining.count <= 0) return line;
  let result = "";
  let index = 0;
  while (index < line.length && remaining.count > 0) {
    const found = line.indexOf(text, index);
    if (found === -1) break;
    result += line.slice(index, found);
    index = found + text.length;
    remaining.count -= 1;
  }
  return result + line.slice(index);
}

function isProbablyBinary(buffer) {
  const limit = Math.min(buffer.length, 8000);
  for (let i = 0; i < limit; i += 1) {
    if (buffer[i] === 0) return true;
  }
  return false;
}

function asciiLower(byte) {
  return byte >= 65 && byte <= 90 ? byte + 32 : byte;
}

function findAsciiByteMatches(buffer) {
  const needles = [
    Buffer.from(FORMER, "ascii"),
    Buffer.from(FORMER_SPACED, "ascii"),
    Buffer.from(FORMER_HYPHEN, "ascii"),
    Buffer.from(FORMER_UNDERSCORE, "ascii"),
    Buffer.from(["ceo", "os"].join(NBSP), "utf8"),
  ];
  const found = [];
  for (const needle of needles) {
    outer: for (let i = 0; i <= buffer.length - needle.length; i += 1) {
      for (let j = 0; j < needle.length; j += 1) {
        const hay = needle[j] < 128 ? asciiLower(buffer[i + j]) : buffer[i + j];
        const need = needle[j] < 128 ? asciiLower(needle[j]) : needle[j];
        if (hay !== need) continue outer;
      }
      found.push(needle.toString("utf8"));
    }
  }
  return found;
}

function findUtf16Matches(buffer, littleEndian) {
  const found = [];
  const encode = (text) => {
    const out = Buffer.alloc(text.length * 2);
    for (let i = 0; i < text.length; i += 1) {
      const code = text.charCodeAt(i);
      if (littleEndian) out.writeUInt16LE(code, i * 2);
      else out.writeUInt16BE(code, i * 2);
    }
    return out;
  };
  const needles = [FORMER, FORMER_SPACED, FORMER_HYPHEN, FORMER_UNDERSCORE].map(encode);
  for (const needle of needles) {
    outer: for (let i = 0; i <= buffer.length - needle.length; i += 1) {
      for (let j = 0; j < needle.length; j += 2) {
        const hay = littleEndian
          ? buffer.readUInt16LE(i + j)
          : buffer.readUInt16BE(i + j);
        const need = littleEndian
          ? needle.readUInt16LE(j)
          : needle.readUInt16BE(j);
        const hayLower = hay >= 65 && hay <= 90 ? hay + 32 : hay;
        const needLower = need >= 65 && need <= 90 ? need + 32 : need;
        if (hayLower !== needLower) continue outer;
      }
      found.push(FORMER);
    }
  }
  return found;
}

function isZip(buffer) {
  return (
    buffer.length >= 4 &&
    buffer[0] === 0x50 &&
    buffer[1] === 0x4b &&
    (buffer[2] === 0x03 || buffer[2] === 0x05 || buffer[2] === 0x07) &&
    (buffer[3] === 0x04 || buffer[3] === 0x06 || buffer[3] === 0x08)
  );
}

function readUInt16(buffer, offset) {
  return buffer.readUInt16LE(offset);
}

function readUInt32(buffer, offset) {
  return buffer.readUInt32LE(offset);
}

function inflateZipEntries(buffer) {
  const entries = [];
  let offset = 0;
  while (offset + 30 <= buffer.length) {
    if (readUInt32(buffer, offset) !== 0x04034b50) break;
    const method = readUInt16(buffer, offset + 8);
    const compressedSize = readUInt32(buffer, offset + 18);
    const nameLen = readUInt16(buffer, offset + 26);
    const extraLen = readUInt16(buffer, offset + 28);
    const nameStart = offset + 30;
    const dataStart = nameStart + nameLen + extraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > buffer.length) break;
    const name = buffer.subarray(nameStart, nameStart + nameLen).toString("utf8");
    const compressed = buffer.subarray(dataStart, dataEnd);
    let uncompressed = compressed;
    try {
      if (method === 8) uncompressed = zlib.inflateRawSync(compressed);
      else if (method !== 0) uncompressed = compressed;
    } catch {
      uncompressed = compressed;
    }
    entries.push({ name, data: uncompressed });
    offset = dataEnd;
  }
  return entries;
}

function report(violations, filePath, line, matched) {
  violations.push(`${filePath}:${line}: ${matched}`);
}

function scanTextContent(violations, filePath, text, allowOccurrences) {
  const remaining = (allowOccurrences ?? []).map((entry) => ({
    text: entry.text,
    count: entry.count,
  }));
  const lines = text.split(/\n/);
  for (let i = 0; i < lines.length; i += 1) {
    let remainder = lines[i].replace(/\r$/, "");
    for (const entry of remaining) {
      remainder = stripExactCount(remainder, entry.text, entry);
    }
    const matches = findMatches(remainder);
    for (const matched of matches) {
      report(violations, filePath, i + 1, matched);
    }
  }
}

function scanBinaryContent(violations, filePath, buffer) {
  for (const matched of findAsciiByteMatches(buffer)) {
    report(violations, filePath, 1, matched);
  }
  for (const matched of findUtf16Matches(buffer, true)) {
    report(violations, filePath, 1, matched);
  }
  for (const matched of findUtf16Matches(buffer, false)) {
    report(violations, filePath, 1, matched);
  }
  if (isZip(buffer)) {
    for (const entry of inflateZipEntries(buffer)) {
      for (const matched of findMatches(entry.name)) {
        report(violations, `${filePath}!${entry.name}`, 0, matched);
      }
      if (isProbablyBinary(entry.data) || isZip(entry.data)) {
        scanBinaryContent(violations, `${filePath}!${entry.name}`, entry.data);
      } else {
        scanTextContent(
          violations,
          `${filePath}!${entry.name}`,
          entry.data.toString("utf8"),
          null,
        );
      }
    }
  }
}

function normalizeAllowlistEntry(entry, stale) {
  if (!entry || typeof entry.path !== "string") {
    stale.push("allowlist entry is missing a path");
    return null;
  }
  const rel = toPosix(entry.path);
  if (rel.includes("*") || rel.endsWith("/")) {
    stale.push(`wildcard or directory exemption is not allowed: ${rel}`);
    return null;
  }
  if (typeof entry.text !== "string" || entry.text.length === 0) {
    stale.push(`allowlist entry is missing an exact string: ${rel}`);
    return null;
  }
  if (!Number.isInteger(entry.count) || entry.count < 1) {
    stale.push(`allowlist entry is missing a positive expected count: ${rel}`);
    return null;
  }
  return { path: rel, text: entry.text, count: entry.count };
}

function allowlistMap(entries, tracked) {
  const map = new Map();
  const stale = [];
  const trackedSet = new Set(tracked);
  const grouped = new Map();

  for (const raw of entries) {
    const entry = normalizeAllowlistEntry(raw, stale);
    if (!entry) continue;
    if (!trackedSet.has(entry.path) || !fs.existsSync(path.join(ROOT, entry.path))) {
      stale.push(`allowlist file no longer exists: ${entry.path}`);
      continue;
    }
    const list = grouped.get(entry.path) ?? [];
    list.push(entry);
    grouped.set(entry.path, list);
  }

  for (const [rel, list] of grouped) {
    const abs = path.join(ROOT, rel);
    const stat = fs.lstatSync(abs);
    const content = stat.isSymbolicLink()
      ? fs.readlinkSync(abs)
      : fs.readFileSync(abs, "utf8");
    for (const entry of list) {
      const actual = countExact(content, entry.text);
      if (actual !== entry.count) {
        stale.push(
          `allowlist count mismatch in ${rel}: expected ${entry.count} of exact string, found ${actual}`,
        );
      }
    }
    map.set(rel, list);
  }

  return { map, stale };
}

function main() {
  const tracked = listGitFiles();
  const entries = loadAllowlist();
  const { map, stale } = allowlistMap(entries, tracked);
  const violations = [...stale];

  for (const rel of tracked) {
    const abs = path.join(ROOT, rel);
    let stat;
    try {
      stat = fs.lstatSync(abs);
    } catch {
      continue;
    }

    const pathMatches = findMatches(rel);
    for (const matched of pathMatches) {
      report(violations, rel, 0, matched);
    }

    const allowOccurrences = map.get(rel) ?? null;

    if (stat.isSymbolicLink()) {
      const target = fs.readlinkSync(abs);
      scanTextContent(violations, rel, target, allowOccurrences);
      continue;
    }
    if (!stat.isFile()) continue;

    const buffer = fs.readFileSync(abs);
    if (isZip(buffer) || isProbablyBinary(buffer)) {
      if (allowOccurrences) {
        scanTextContent(violations, rel, buffer.toString("utf8"), allowOccurrences);
      } else {
        scanBinaryContent(violations, rel, buffer);
      }
      continue;
    }

    scanTextContent(violations, rel, buffer.toString("utf8"), allowOccurrences);
  }

  if (violations.length > 0) {
    for (const line of violations) console.error(line);
    process.exit(1);
  }
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  main();
}

export { findMatches, decodeValidPercentSequences, FORMER };
