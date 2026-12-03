// Wired 802.1X Supplicants: auth classification and a whole run against a stubbed site.

import { strict as assert } from "node:assert";
import test from "node:test";

import tool, { classify, stateOf } from "../tools/wired-dot1x-supplicants.js";
import { sheetNamed, stubMist, testCtx } from "./helpers.mjs";

const SW = "020000000c01";
const GW = "020000000c99";
const now = Math.trunc(Date.now() / 1000);

test("auth method and state are read from whichever field Mist fills", () => {
  assert.equal(classify({ auth_method: "dot1x" }), "dot1x");
  assert.equal(classify({ last_auth_method: "MAB" }), "mab");
  assert.equal(classify({ mac: "020000000001", username: ["user-a"] }), "dot1x (inferred)");
  assert.equal(classify({ mac: "020000000001", username: ["02:00:00:00:00:01"] }), "");
  assert.deepEqual(stateOf({ auth_state: "authenticated" }), { text: "authenticated", ok: true });
  assert.deepEqual(stateOf({ auth_state: "unauthenticated" }), { text: "unauthenticated", ok: false });
});

const routes = {
  "/orgs/org-1/sites": [{ id: "s1", name: "HQ" }],
  "/orgs/org-1/inventory": [{ mac: SW, name: "hq-acc-3", model: "EX4100-24P", type: "switch" }],
  "/orgs/org-1/nac_clients/search": { results: [
    { mac: "020000aa0001", site_id: "s1", auth_type: "eap-tls", nacrule_name: "Corp wired", cert_cn: "laptop-a", last_seen: now },
  ] },
  "/sites/s1/wired_clients/search": { results: [
    { mac: "020000aa0001", site_id: "s1", device_mac: [SW], port_id: ["ge-0/0/3"], vlan: [30], auth_method: "dot1x",
      auth_state: "authenticated", username: ["user-a"], timestamp: now },
    { mac: "020000aa0002", site_id: "s1", device_mac: [SW], port_id: ["ge-0/0/3"], vlan: [30], auth_method: "dot1x",
      auth_state: "unauthenticated", username: ["user-b"], timestamp: now },
    { mac: "020000aa0003", site_id: "s1", device_mac: [SW], port_id: ["ge-0/0/4"], auth_method: "mab",
      auth_state: "authenticated", timestamp: now },
    { mac: "020000aa0004", site_id: "s1", device_mac: [GW], port_id: ["ge-0/0/1"], auth_method: "dot1x",
      auth_state: "authenticated", timestamp: now },
  ] },
};

test("a run lists the supplicants, flags the shared port, and leaves out MAB and non-switch records", async () => {
  stubMist(routes);
  const result = await tool.run(testCtx({ params: { allSites: true, duration: "1d", includeFailed: true,
    includeMab: false, nacEnrich: true } }));
  const rows = sheetNamed(result, "Supplicants").rows;
  assert.deepEqual(rows.map((r) => r.client_mac), ["02:00:00:aa:00:01", "02:00:00:aa:00:02"]);
  assert.equal(rows[0].switch, "hq-acc-3");
  assert.equal(rows[0].eap_type, "eap-tls");
  assert.equal(rows[0].nac_rule, "Corp wired");
  assert.equal(rows[1].__style, "red", "the failed attempt");
  assert.equal(sheetNamed(result, "Multi-Supplicant Ports").rows[0].count, 2);
  assert.match(result.summary, /2 supplicants on 1 switch .*\(1 failed\)/);
});

test("failed attempts can be left out, and MAB can be added", async () => {
  stubMist(routes);
  const result = await tool.run(testCtx({ params: { allSites: true, duration: "1d", includeFailed: false,
    includeMab: true, nacEnrich: false } }));
  assert.deepEqual(sheetNamed(result, "Supplicants").rows.map((r) => r.method), ["dot1x", "mab"]);
});
