// Switch Fabric Load: banding, levels, durations, and the admin-token callout.

import { strict as assert } from "node:assert";
import test from "node:test";

import tool, { DIMENSIONS, LEVELS, band, categorise, parseDur, parseMacSummary }
  from "../tools/switch-fabric-load.js";

test("a value is banded 0-4 against ascending cut-offs", () => {
  assert.equal(band(null, [1, 2, 3, 4]), null);
  assert.equal(band(0.5, [1, 2, 3, 4]), 0);
  assert.equal(band(2, [1, 2, 3, 4]), 2);
  assert.equal(band(99, [1, 2, 3, 4]), 4);
});

test("Junos uptimes and plain seconds parse to seconds", () => {
  assert.equal(parseDur(45), 45);
  assert.equal(parseDur("45"), 45);
  assert.equal(parseDur("1w2d 03:04:05"), 604800 + 2 * 86400 + 3 * 3600 + 4 * 60 + 5);
  assert.equal(parseDur(""), null);
});

test("levels: all idle is Quiet, nothing measured is Unknown, one severe instability is Under stress", () => {
  const all = (s) => Object.fromEntries(DIMENSIONS.map((d) => [d.key, s]));
  assert.equal(categorise(all(0)).label, LEVELS[0]);
  assert.equal(categorise({}).label, "Unknown");
  const stressed = { ...all(0), l2Churn: 4 };
  assert.equal(categorise(stressed).label, "Under stress");
  assert.ok(categorise(stressed).index > categorise(all(0)).index);
});

test("the MAC table summary gives the count, and a reply without one is an error, not zero", () => {
  const reply = { "l2ng-l2ald-mac-entry-summary": [{ "mac-count-total": [{ data: "1234" }] }] };
  assert.equal(parseMacSummary(reply).count, 1234);
  assert.throws(() => parseMacSummary({ unrelated: "x" }), /no MAC count/);
});

test("the card and the notice say the CLI needs an admin (write-capable) token, and that it changes nothing", () => {
  assert.ok(!tool.writes, "read-only");
  assert.match(tool.description, /admin-level \(write-capable\) token/);
  assert.match(tool.notice, /admin \(write-capable\) token/);
  assert.match(tool.notice, /never changes anything/);
});
