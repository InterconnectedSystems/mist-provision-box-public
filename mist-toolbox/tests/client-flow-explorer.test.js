// Client Flow Explorer: query parsing, IP scope, app-name matching, categories,
// and the split between a client's own failures and WAN edge path events.

import { strict as assert } from "node:assert";
import test from "node:test";

import { classifyQuery, failureEvents, groupedCategoryMap, ipScope, normAppName, serviceName }
  from "../tools/client-flow-explorer.js";

test("what the user typed is read as a MAC, an IP or free text", () => {
  assert.deepEqual(classifyQuery("02:00:00:AA:00:01"), { kind: "mac", value: "020000aa0001" });
  assert.deepEqual(classifyQuery("0200.00aa.0001"), { kind: "mac", value: "020000aa0001" });
  assert.deepEqual(classifyQuery("10.1.2.3"), { kind: "ip", value: "10.1.2.3" });
  assert.equal(classifyQuery("999.1.2.3").kind, "text");
  assert.deepEqual(classifyQuery("user-a"), { kind: "text", value: "user-a" });
  assert.throws(() => classifyQuery(" "), /Enter a client/);
});

test("IP scope: private, CGNAT and link-local are internal", () => {
  for (const ip of ["10.0.0.1", "172.16.5.5", "192.168.1.1", "100.64.0.1", "169.254.1.1", "fd00::1"]) {
    assert.equal(ipScope(ip), "internal", ip);
  }
  assert.equal(ipScope("239.1.1.1"), "multicast");
  assert.equal(ipScope("255.255.255.255"), "multicast");
  assert.equal(ipScope("192.0.2.10"), "internet");
});

test("app names match across the AP and SRX spellings", () => {
  assert.equal(normAppName("junos:HTTPS"), normAppName("HTTPS"));
  assert.equal(normAppName("MS-TEAMS"), "msteams");
  assert.equal(serviceName("udp", 53), "DNS");
});

test("an app goes to the WAN edge group where it carried the most bytes; uncategorised groups are skipped", () => {
  const map = groupedCategoryMap({ results: [
    { category: "Web", apps: [{ app: "Internet", total_bytes: 10 }] },
    { category: "Infrastructure", apps: [{ app: "Internet", total_bytes: 500 }, { app: "DNS", total_bytes: 5 }] },
    { category: "<Uncategorized>", apps: [{ app: "Mystery", total_bytes: 900 }] },
  ] });
  assert.equal(map.get("internet"), "Infrastructure");
  assert.equal(map.get("dns"), "Infrastructure");
  assert.equal(map.has("mystery"), false);
});

test("WAN edge path downs are not counted as the client's failures", () => {
  const now = 1_700_000_000;
  const events = [
    { t: now - 60, source: "Wi-Fi", level: "crit", type: "CLIENT_AUTH_FAILURE" },
    { t: now - 30, source: "WAN path", level: "crit", type: "GW_SERVICE_PATH_DOWN" },
    { t: now - 9999, source: "Wi-Fi", level: "crit", type: "OLD" },
    { t: now - 10, source: "Wi-Fi", level: "info", type: "CLIENT_ASSOCIATION" },
  ];
  const r = failureEvents(events, now, 3600);
  assert.deepEqual(r.client.map((e) => e.type), ["CLIENT_AUTH_FAILURE"]);
  assert.deepEqual(r.path.map((e) => e.type), ["GW_SERVICE_PATH_DOWN"]);
});
