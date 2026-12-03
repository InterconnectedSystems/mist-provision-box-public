// OUI Device Finder: OUI parsing and a whole run against a stubbed site.

import { strict as assert } from "node:assert";
import test from "node:test";

import tool, { matchOui, parseOuis } from "../tools/oui-device-finder.js";
import { sheetNamed, stubMist, testCtx } from "./helpers.mjs";

const SW = "020000000a01";
const routes = {
  "/orgs/org-1/sites": [{ id: "s1", name: "HQ" }],
  "/sites/s1/wired_clients/search": { results: [
    { mac: "00045f112233", device_mac: [SW], port_id: ["ge-0/0/5"], vlan: [20], ip: ["10.0.20.15"], timestamp: 1700000000 },
    { mac: "020000ffee01", device_mac: [SW], port_id: ["ge-0/0/6"], vlan: [20], timestamp: 1700000000 },
  ], total: 2 },
  "/sites/s1/stats/ports/search": { results: [
    { mac: SW, port_id: "ge-0/0/5", up: true, speed: 1000, full_duplex: true, poe_on: true, power_draw: 4.2 },
    { mac: SW, port_id: "ge-0/0/6", up: true, speed: 1000, full_duplex: true },
  ], total: 2 },
  "/sites/s1/stats/devices": [{ mac: SW, name: "hq-acc-1", model: "EX4100-48MP", type: "switch", status: "connected" }],
  "/sites/s1/devices": [{ mac: SW, name: "hq-acc-1", model: "EX4100-48MP", type: "switch",
    port_config: { "ge-0/0/5": { usage: "phones" } } }],
  "/sites/s1/setting/derived": { port_usages: { phones: { mode: "access", port_network: "voice" } } },
};

test("OUIs are parsed from OUIs or whole MACs, in any notation", () => {
  assert.deepEqual(parseOuis("00:04:5f, 0004.5f11.2233\nAA-BB-CC"), ["00045f", "aabbcc"]);
  assert.throws(() => parseOuis("hello"), /Not an OUI/);
  assert.throws(() => parseOuis("  "), /at least one OUI/);
  assert.equal(matchOui("00:04:5f:11:22:33", ["00045f"]), "00045f");
  assert.equal(matchOui("02:00:00:ff:ee:01", ["00045f"]), "");
});

test("a run finds the matching device on its switch port, with its profile", async () => {
  stubMist(routes);
  const result = await tool.run(testCtx({ params: { allSites: true, ouis: "00:04:5f", duration: "1d", includeLldp: true } }));
  const rows = sheetNamed(result, "Devices").rows;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].site, "HQ");
  assert.equal(rows[0].switch, "hq-acc-1");
  assert.equal(rows[0].port, "ge-0/0/5");
  assert.match(JSON.stringify(rows[0]), /phones/);
  assert.equal(sheetNamed(result, "By Switch").rows.length, 1);
  assert.match(result.summary, /^1 device/);
});
