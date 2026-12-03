// STP, Loop & DDoS Events: classification and a whole run against a stubbed site.

import { strict as assert } from "node:assert";
import test from "node:test";

import tool, { classify, isClear, isRelevant, portsInText } from "../tools/stp-blocked-ports.js";
import { sheetNamed, stubMist, testCtx } from "./helpers.mjs";

const SW = "020000000b01";
const now = Math.trunc(Date.now() / 1000);

test("events are classified worst first, and loopback is not a loop", () => {
  assert.equal(classify({ type: "SW_DDOS_PROTOCOL_VIOLATION_SET" }), "ddos");
  assert.equal(classify({ type: "SW_EVPN_LOOP_DETECTED" }), "fabricLoop");
  assert.equal(classify({ type: "SW_STP_BPDU_GUARD_BLOCKED" }), "bpdu");
  assert.equal(classify({ type: "SW_PORT_LOOP_DETECTED" }), "loopDetect");
  assert.equal(classify({ state: "blocking", role: "alternate" }), "alternate");
  assert.equal(isRelevant("SW_LOOPBACK_UP"), false);
  assert.equal(isRelevant("SW_STP_TOPOLOGY_CHANGE"), true);
  assert.equal(isClear("SW_DDOS_PROTOCOL_VIOLATION_CLEAR"), true);
  assert.deepEqual(portsInText("BPDU on ge-0/0/12.0 and xe-1/2/0, ae3"), ["ge-0/0/12", "xe-1/2/0", "ae3"]);
});

test("a run lists a BPDU-guard block and an alternate port now, both as problems", async () => {
  stubMist({
    "/orgs/org-1/sites": [{ id: "s1", name: "HQ" }],
    "/const/device_events": [],
    "/const/alarm_defs": [],
    "/sites/s1/devices/events/count": { results: [{ type: "SW_STP_BPDU_GUARD_BLOCKED", count: 1 }, { type: "SW_CONFIGURED", count: 4 }] },
    "/sites/s1/devices/events/search": { results: [
      { type: "SW_STP_BPDU_GUARD_BLOCKED", mac: SW, port_id: "ge-0/0/7", text: "BPDU received on ge-0/0/7", timestamp: now - 600 },
    ] },
    "/sites/s1/alarms/search": { results: [] },
    "/sites/s1/stats/ports/search": { results: [
      { mac: SW, port_id: "ge-0/0/7", up: true, stp_state: "blocking", stp_role: "disabled" },
      { mac: SW, port_id: "ge-0/0/9", up: true, stp_state: "blocking", stp_role: "alternate" },
      { mac: SW, port_id: "ge-0/0/1", up: true, stp_state: "forwarding", stp_role: "designated" },
    ] },
    "/sites/s1/stats/devices": [{ mac: SW, name: "hq-acc-2", model: "EX2300-24P", type: "switch" }],
    "/sites/s1/devices": [{ mac: SW, name: "hq-acc-2", type: "switch" }],
    "/sites/s1/setting/derived": {},
  });
  const result = await tool.run(testCtx({ params: { allSites: true, duration: "7d" } }));
  const rows = sheetNamed(result, "Findings").rows;
  const ports = rows.map((r) => r.port);
  assert.ok(ports.includes("ge-0/0/7"), "the BPDU-guarded port");
  assert.ok(ports.includes("ge-0/0/9"), "the alternate port: a customer STP switch in an EVPN fabric");
  assert.ok(!ports.includes("ge-0/0/1"), "a forwarding port is not a finding");
  assert.ok(rows.filter((r) => ["ge-0/0/7", "ge-0/0/9"].includes(r.port)).every((r) => r.problem === "yes"));
  for (const name of ["By Site", "Events", "Summary"]) sheetNamed(result, name);
  assert.deepEqual(result.preview.columns.map((c) => c.key),
    ["site", "switch", "port", "family", "reason", "problem", "now", "lastSeen", "events", "detail", "lldpName"],
    "the screen shows the key columns; the workbook has them all");
  assert.equal(sheetNamed(result, "Findings").columns.length, 25);
});
