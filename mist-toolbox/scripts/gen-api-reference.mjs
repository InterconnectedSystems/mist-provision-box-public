#!/usr/bin/env node
// Writes the read-only Mist API reference into docs/TOOL_PROMPT.md, between
// the MIST-API:BEGIN / MIST-API:END markers, from Mist's own OpenAPI spec.
//
//   curl -sSLo /tmp/mist.openapi.json \
//     https://raw.githubusercontent.com/mistsys/mist_openapi/master/mist.openapi.json
//   node scripts/gen-api-reference.mjs /tmp/mist.openapi.json
//
// Only GET operations are listed (the toolbox's tools are read-only by
// default). For each: the path as ctx takes it (relative to /api/v1), its
// query parameters, and the fields of the 200 reply, two levels deep. Only
// names and types are copied, never the spec's examples or prose, so nothing
// from Mist's sample data reaches the prompt. The spec itself is not kept in
// the repo; the header records its version and SHA-256.

import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const promptPath = join(root, "docs", "TOOL_PROMPT.md");
const BEGIN = "<!-- MIST-API:BEGIN";
const END = "<!-- MIST-API:END -->";

const MAX_DEPTH = 2;        // top-level fields, plus two levels inside each object
const MAX_FIELDS = 80;      // per object; the rest are counted, not listed
const MAX_ENUM = 8;         // query enums up to this size are spelled out

export function buildReference(spec, sha) {
  const comps = spec.components || {};
  const deref = (s) => {
    let guard = 0;
    while (s && typeof s === "object" && s.$ref && guard++ < 20) {
      const parts = s.$ref.split("/");
      s = (comps[parts[parts.length - 2]] || {})[parts[parts.length - 1]] || {};
    }
    return s || {};
  };
  const typeOf = (s) => {
    const t = s.type;
    const list = Array.isArray(t) ? t.filter((x) => x !== "null") : [t];
    return list[0];
  };
  // Merge allOf / oneOf / anyOf into one property map (one level).
  const props = (s, seen) => {
    s = deref(s);
    const out = {};
    for (const k of ["allOf", "oneOf", "anyOf"]) {
      for (const sub of s[k] || []) Object.assign(out, props(sub, seen));
    }
    Object.assign(out, s.properties || {});
    return out;
  };
  const isObject = (s) => {
    s = deref(s);
    return typeOf(s) === "object" || !!s.properties || !!s.allOf || !!s.oneOf || !!s.anyOf;
  };
  const isMap = (s) => {
    s = deref(s);
    return !Object.keys(props(s)).length && s.additionalProperties && typeof s.additionalProperties === "object";
  };

  // One field: `name` (string), `name:int`, `name[]`, `name{a, b}`, `name[]{a, b}`, `name{*:…}` (map).
  function field(name, raw, depth, seen) {
    let s = deref(raw);
    let arr = "";
    while (typeOf(s) === "array") { arr += "[]"; s = deref(s.items || {}); }
    if (isMap(s)) {
      const inner = deref(s.additionalProperties);
      return `${name}${arr}{*:${isObject(inner) ? (depth < MAX_DEPTH ? body(inner, depth + 1, seen) : "{…}") : short(inner)}}`;
    }
    if (isObject(s)) {
      const ref = raw.$ref || (raw.items && raw.items.$ref) || "";
      if (depth >= MAX_DEPTH || (ref && seen.has(ref))) return `${name}${arr}{…}`;
      return `${name}${arr}${body(s, depth + 1, ref ? new Set([...seen, ref]) : seen)}`;
    }
    const t = short(s);
    return t === "str" ? `${name}${arr}` : `${name}${arr}:${t}`;
  }
  function short(s) {
    const t = typeOf(deref(s));
    return { integer: "int", number: "num", boolean: "bool", string: "str" }[t] || (t ? t : "any");
  }
  function body(s, depth, seen) {
    const p = props(s, seen);
    const names = Object.keys(p).sort();
    const shown = names.slice(0, MAX_FIELDS).map((n) => field(n, p[n], depth, seen));
    if (names.length > MAX_FIELDS) shown.push(`…+${names.length - MAX_FIELDS}`);
    return `{${shown.join(", ")}}`;
  }
  function reply(op) {
    const r = deref((op.responses || {})["200"] || {});
    const media = (r.content || {})["application/json"];
    if (!media || !media.schema) return "";
    const s = deref(media.schema);
    if (typeOf(s) === "array") return field("", media.schema, 0, new Set()) || "[]";
    if (isMap(s)) return field("", media.schema, 0, new Set());
    if (!isObject(s)) return short(s);
    return body(s, 0, new Set(media.schema.$ref ? [media.schema.$ref] : []));
  }
  function query(op, item) {
    const out = [];
    for (const raw of [...(item.parameters || []), ...(op.parameters || [])]) {
      const p = deref(raw);
      if (p.in !== "query" || out.some((q) => q.startsWith(p.name))) continue;
      const s = deref(p.schema || {});
      let q = p.name + (p.required ? "*" : "");
      if (Array.isArray(s.enum) && s.enum.length && s.enum.length <= MAX_ENUM) q += `=${s.enum.join("|")}`;
      else if (typeOf(s) && typeOf(s) !== "string") q += `:${short(s)}`;
      out.push(q);
    }
    return out;
  }

  const groups = new Map();
  let count = 0;
  for (const path of Object.keys(spec.paths).sort()) {
    const item = spec.paths[path];
    const op = item.get;
    if (!op) continue;
    count++;
    const tag = (op.tags && op.tags[0]) || "Other";
    const rel = path.replace(/^\/api\/v1/, "");
    const lines = [`GET ${rel}${op.summary ? ` — ${op.summary}` : ""}`];
    const q = query(op, item);
    if (q.length) lines.push(`  q: ${q.join(", ")}`);
    const r = reply(op);
    if (r) lines.push(`  → ${r}`);
    if (!groups.has(tag)) groups.set(tag, []);
    groups.get(tag).push(lines.join("\n"));
  }

  const version = (spec.info && spec.info.version) || "unknown";
  const out = [
    `${BEGIN} spec ${version} sha256:${sha.slice(0, 16)} -->`,
    "",
    "## Mist API reference (read-only: every GET)",
    "",
    `Generated from Mist's OpenAPI spec ${version} (mistsys/mist_openapi), ${count} GET endpoints, by`,
    "`scripts/gen-api-reference.mjs`. **Use only paths and fields listed here.** Do not invent an",
    "endpoint, a query parameter or a reply field; if what you need is not listed, say so in a",
    "comment and read it defensively.",
    "",
    "How to read an entry:",
    "",
    "- `GET /sites/{site_id}/stats/ports/search — searchSiteSwOrGwPorts`: the path exactly as `ctx`",
    "  takes it (relative to `/api/v1`), then Mist's operation name.",
    "- `q:` query parameters. `name*` is required; `name=a|b` lists the allowed values; `name:int`",
    "  is a number; everything else is a string.",
    "- `→` the 200 reply. `{a, b:int, c[], d{x, y}, e[]{…}}`: a bare name is a string; `:int`,",
    "  `:num`, `:bool` give other types; `[]` is an array; `{…}` is an object whose fields are",
    "  deeper than this reference goes; `{*:…}` is a map keyed by id or name; `…+N` means N more",
    "  fields not listed. A reply that starts with `[]` is a bare array (use `ctx.getAll`).",
    "- `/search` replies are `{results[], limit, start, end, total, next}`: use `ctx.searchAll`,",
    "  which follows `next`. List replies are arrays: use `ctx.getAll`, which follows paging.",
    "- The spec is not always what the live API returns; see \"Mist API facts verified live\" above.",
    "",
  ];
  for (const tag of [...groups.keys()].sort((a, b) => a.localeCompare(b))) {
    out.push(`### ${tag}`, "", "```", ...groups.get(tag), "```", "");
  }
  out.push(END);
  return { text: out.join("\n"), count, version };
}

async function main() {
  const specPath = process.argv[2];
  if (!specPath) {
    process.stderr.write("usage: node scripts/gen-api-reference.mjs <mist.openapi.json>\n");
    process.exit(2);
  }
  const raw = await readFile(specPath);
  const sha = createHash("sha256").update(raw).digest("hex");
  const { text, count, version } = buildReference(JSON.parse(raw), sha);
  const prompt = await readFile(promptPath, "utf8");
  const a = prompt.indexOf(BEGIN);
  const b = prompt.indexOf(END);
  if (a < 0 || b < a) throw new Error(`TOOL_PROMPT.md has no ${BEGIN} … ${END} markers`);
  const next = prompt.slice(0, a) + text + prompt.slice(b + END.length);
  await writeFile(promptPath, next);
  process.stdout.write(`TOOL_PROMPT.md: ${count} GET endpoints from spec ${version}; `
    + `reference ${(text.length / 1024).toFixed(0)} KB, prompt ${(next.length / 1024).toFixed(0)} KB\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
