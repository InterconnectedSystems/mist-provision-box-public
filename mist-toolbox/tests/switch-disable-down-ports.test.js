// Disable Down Switch Ports (makes changes): the port_config plan, its safety
// rules, and what applyDisable sends.

import { strict as assert } from "node:assert";
import test from "node:test";

import { applyDisable, compressPortKey, excludeReason, expandJunosRange, planPortConfig }
  from "../tools/switch-disable-down-ports.js";
import { expandPortKey } from "../lib/switchports.js";
import { stubMist, testCtx } from "./helpers.mjs";

test("port keys fold the way Mist writes them, and expand back", () => {
  const key = compressPortKey(["ge-0/0/3", "ge-0/0/1", "ge-0/0/2", "xe-0/1/0"]);
  assert.equal(key, "ge-0/0/1-3, xe-0/1/0");
  assert.deepEqual(expandPortKey(key).sort(), ["ge-0/0/1", "ge-0/0/2", "ge-0/0/3", "xe-0/1/0"]);
  assert.deepEqual(expandJunosRange("xe-0/0/[26-27]"), ["xe-0/0/26", "xe-0/0/27"]);
});

test("a range entry is split around the disabled port, and nothing else changes", () => {
  const current = { "ge-0/0/0-3": { usage: "access" }, "ge-0/0/10": { usage: "ap" } };
  const plan = planPortConfig(current, [{ port: "ge-0/0/2" }]);
  assert.deepEqual(plan.portConfig["ge-0/0/2"], { usage: "disabled" });
  assert.deepEqual(plan.portConfig["ge-0/0/10"], { usage: "ap" });
  const access = Object.entries(plan.portConfig).filter(([, e]) => e.usage === "access").map(([k]) => k);
  assert.deepEqual(access.flatMap(expandPortKey).sort(), ["ge-0/0/0", "ge-0/0/1", "ge-0/0/3"]);
  assert.equal(plan.splits.length, 1);
});

test("LAG members and EVPN fabric links are never planned", () => {
  const current = { "xe-0/0/1": { usage: "evpn_uplink" }, "ge-0/0/4": { usage: "access", aggregated: true, ae_idx: 1 } };
  const plan = planPortConfig(current, [{ port: "xe-0/0/1" }, { port: "ge-0/0/4" }]);
  assert.deepEqual(plan.skipped.sort(), ["ge-0/0/4", "xe-0/0/1"]);
  assert.deepEqual(plan.portConfig, current);
  assert.match(excludeReason({ cli: { lag: "ae0" } }), /LAG member/);
  assert.match(excludeReason({ usage: "evpn_downlink" }), /EVPN fabric/);
  assert.equal(excludeReason({ usage: "access" }), "");
});

const chosen = [{ key: "k1", __switchMac: "020000000d01", __siteId: "s1", __deviceId: "dev-1", Site: "HQ",
  Switch: "hq-acc-4", Port: "ge-0/0/2", "Port Profile": "access", __names: ["ge-0/0/2"] }];

test("applyDisable refuses a read-only token and sends nothing", async () => {
  stubMist({});
  const ctx = testCtx({ role: "read" });
  await assert.rejects(applyDisable(ctx, chosen), /cannot make changes.*Nothing was sent/);
  assert.equal(ctx.writes.length, 0);
});

test("applyDisable sends one PUT per switch with the planned port_config", async () => {
  stubMist({ "/sites/s1/devices/dev-1": { port_config: { "ge-0/0/0-3": { usage: "access" } } } });
  const ctx = testCtx({ role: "write" });
  await applyDisable(ctx, chosen);
  assert.equal(ctx.writes.length, 1);
  assert.equal(ctx.writes[0].method, "PUT");
  assert.equal(ctx.writes[0].path, "/sites/s1/devices/dev-1");
  assert.deepEqual(ctx.writes[0].body.port_config["ge-0/0/2"], { usage: "disabled" });
});
