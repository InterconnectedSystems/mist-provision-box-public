// Synthetic Mist and SSR Conductor responses for the README screenshots.
//
// Everything here is made up: "Demo Org", example.com names, documentation
// and RFC 1918 addresses, locally administered MACs (02:…). No real org data
// ever reaches a screenshot, which matters because the repo is public.

export const ORG_ID = "demo-org";
export const CONDUCTOR = "https://conductor.example.net";
// Vancouver's id is UUID-shaped: the toolbox only opens a switch CLI session
// (Flow Path Analyzer) for real Mist site and device ids.
export const VAN_SITE = "0d6a1b2c-0000-4000-8000-00000000040a";

const SITES = [
  { id: "site-hq", name: "HQ - Toronto", networktemplate_id: "swtpl-campus", address: "100 Example Ave, Toronto ON", country_code: "CA", timezone: "America/Toronto" },
  { id: "site-ott", name: "Branch - Ottawa", networktemplate_id: "swtpl-campus", address: "20 Sample St, Ottawa ON", country_code: "CA", timezone: "America/Toronto" },
  { id: "site-mtl", name: "Warehouse - Montreal", networktemplate_id: "swtpl-branch", address: "5 Demo Rd, Montreal QC", country_code: "CA", timezone: "America/Toronto" },
  { id: "0d6a1b2c-0000-4000-8000-00000000040a", name: "DC - Vancouver", networktemplate_id: "swtpl-campus", address: "1 Placeholder Way, Vancouver BC", country_code: "CA", timezone: "America/Vancouver" },
  { id: "site-cgy", name: "Branch - Calgary", networktemplate_id: "swtpl-campus", address: "40 Example Blvd, Calgary AB", country_code: "CA", timezone: "America/Edmonton" },
  { id: "site-hfx", name: "Branch - Halifax", networktemplate_id: "swtpl-branch", address: "9 Sample Wharf, Halifax NS", country_code: "CA", timezone: "America/Halifax" },
  { id: "site-wpg", name: "Store - Winnipeg", networktemplate_id: "swtpl-branch", address: "300 Demo Ave, Winnipeg MB", country_code: "CA", timezone: "America/Winnipeg" },
  { id: "site-qc", name: "Store - Quebec City", networktemplate_id: "swtpl-branch", address: "12 Rue Exemple, Quebec QC", country_code: "CA", timezone: "America/Toronto" },
];

const NOW = 1760000000; // fixed, so every regeneration matches
const mac = (n) => `020000${n.toString(16).padStart(6, "0")}`;

// ---- Switches ---------------------------------------------------------------

// Vancouver's switches carry Mist-style device ids: the toolbox opens a CLI
// session (Switch Fabric Load, Disable Down Ports) only for real Mist ids.
const devId = (sw) => (sw.site === VAN_SITE ? `00000000-0000-0000-1000-${sw.mac}` : sw.id);

const SWITCHES = [
  { id: "dev-core", site: "site-hq", name: "hq-core", model: "EX4400-48P", serial: "DEMO4400A1", mac: mac(0x101), version: "23.4R2-S3", status: "connected", ip: "10.10.0.2",
    vc: [{ mac: mac(0x102), serial: "DEMO4400A2" }] },
  { id: "dev-idf1", site: "site-hq", name: "hq-idf-1", model: "EX2300-48P", serial: "DEMO2300B1", mac: mac(0x111), version: "22.4R3-S2", status: "connected", ip: "10.10.0.11" },
  { id: "dev-idf2", site: "site-hq", name: "hq-idf-2", model: "EX2300-48P", serial: "DEMO2300B2", mac: mac(0x112), version: "22.4R3-S2", status: "connected", ip: "10.10.0.12" },
  { id: "dev-ott", site: "site-ott", name: "ott-sw1", model: "EX4100-24P", serial: "DEMO4100C1", mac: mac(0x201), version: "23.4R2-S3", status: "connected", ip: "10.20.0.2" },
  { id: "dev-mtl", site: "site-mtl", name: "mtl-sw1", model: "EX2300-C-12P", serial: "DEMO2300D1", mac: mac(0x301), version: "21.4R3-S5", status: "disconnected", ip: "10.30.0.2" },
  { id: "dev-van1", site: "0d6a1b2c-0000-4000-8000-00000000040a", name: "van-core-1", model: "EX4650-48Y", serial: "DEMO4650E1", mac: mac(0x401), version: "23.4R2-S3", status: "connected", ip: "10.40.0.2" },
  { id: "dev-van2", site: "0d6a1b2c-0000-4000-8000-00000000040a", name: "van-core-2", model: "EX4650-48Y", serial: "DEMO4650E2", mac: mac(0x402), version: "23.4R2-S3", status: "connected", ip: "10.40.0.3" },
  { id: "dev-van3", site: "0d6a1b2c-0000-4000-8000-00000000040a", name: "van-acc-1", model: "EX4100-48P", serial: "DEMO4100E3", mac: mac(0x403), version: "23.4R2-S3", status: "connected", ip: "10.40.0.11" },
  { id: "dev-van4", site: "0d6a1b2c-0000-4000-8000-00000000040a", name: "van-acc-2", model: "EX4100-48P", serial: "DEMO4100E4", mac: mac(0x404), version: "22.4R3-S2", status: "disconnected", ip: "10.40.0.12" },
  { id: "dev-cgy1", site: "site-cgy", name: "cgy-sw1", model: "EX4100-24P", serial: "DEMO4100F1", mac: mac(0x411), version: "23.4R2-S3", status: "connected", ip: "10.50.0.2" },
  { id: "dev-cgy2", site: "site-cgy", name: "cgy-sw2", model: "EX2300-24P", serial: "DEMO2300F2", mac: mac(0x412), version: "21.4R3-S5", status: "disconnected", ip: "10.50.0.3" },
  { id: "dev-hfx", site: "site-hfx", name: "hfx-sw1", model: "EX2300-C-12P", serial: "DEMO2300G1", mac: mac(0x421), version: "22.4R3-S2", status: "connected", ip: "10.60.0.2" },
  { id: "dev-wpg1", site: "site-wpg", name: "wpg-sw1", model: "EX2300-C-12P", serial: "DEMO2300H1", mac: mac(0x431), version: "21.4R3-S5", status: "disconnected", ip: "10.70.0.2" },
  { id: "dev-wpg2", site: "site-wpg", name: "wpg-sw2", model: "EX4100-F-12P", serial: "DEMO4100H2", mac: mac(0x432), version: "23.4R2-S3", status: "connected", ip: "10.70.0.3" },
  { id: "dev-qc", site: "site-qc", name: "qc-sw1", model: "EX2300-24P", serial: "DEMO2300J1", mac: mac(0x441), version: "22.4R3-S2", status: "connected", ip: "10.80.0.2" },
];

const IRB = {
  "dev-core": [["data", 10, "10.10.10.1/24"], ["voice", 20, "10.10.20.1/24"], ["printers", 30, "10.10.30.1/24"], ["guest", 99, "192.168.99.1/24"]],
  "dev-ott": [["data", 10, "10.20.10.1/24"], ["voice", 20, "10.20.20.1/24"]],
  // Deliberately reuses HQ's printer subnet, so the report flags a duplicate.
  "dev-mtl": [["data", 10, "10.30.10.1/24"], ["printers", 30, "10.10.30.1/24"]],
  "dev-van1": [["data", 10, "10.40.10.1/24"], ["voice", 20, "10.40.20.1/24"], ["servers", 40, "10.40.40.1/24"], ["storage", 41, "10.40.41.1/24"]],
  "dev-cgy1": [["data", 10, "10.50.10.1/24"], ["voice", 20, "10.50.20.1/24"]],
  "dev-hfx": [["data", 10, "10.60.10.1/24"]],
  "dev-qc": [["data", 10, "10.80.10.1/24"], ["guest", 99, "192.168.99.1/24"]],
};

function configCmd(sw) {
  const lines = [
    `set system host-name ${sw.name}`,
    "set system time-zone America/Toronto",
    "set system name-server 192.0.2.53",
    "set snmp location \"" + SITES.find((s) => s.id === sw.site).name + "\"",
  ];
  for (const [name, vlan, addr] of IRB[sw.id] || []) {
    lines.push(`set vlans ${name} vlan-id ${vlan}`);
    lines.push(`set vlans ${name} l3-interface irb.${vlan}`);
    lines.push(`set interfaces irb unit ${vlan} description "${name} gateway"`);
    lines.push(`set interfaces irb unit ${vlan} family inet address ${addr}`);
  }
  for (let p = 0; p < 4; p += 1) {
    lines.push(`set interfaces ge-0/0/${p} unit 0 family ethernet-switching interface-mode access`);
    lines.push(`set interfaces ge-0/0/${p} unit 0 family ethernet-switching vlan members data`);
  }
  lines.push("set interfaces ge-0/0/47 unit 0 family ethernet-switching interface-mode trunk");
  lines.push("set protocols lldp interface all");
  lines.push("set routing-options static route 0.0.0.0/0 next-hop " + (sw.ip.replace(/\.\d+$/, ".1")));
  return lines;
}

// Power supplies per VC member (Switch PSU Status): hq-core's backup member and
// van-core-2 have lost a supply, hq-idf-1 and cgy-sw2 have an empty slot, the
// compact EX2300-C models have one PSU, and wpg-sw2 reports no PSU data.
const PSUS = {
  "dev-core": [["ok", "ok"], ["ok", "Failed"]],
  "dev-idf1": [["ok", "absent"]],
  "dev-idf2": [["ok", "ok"]],
  "dev-ott": [["ok", "ok"]],
  "dev-mtl": [["ok"]],
  "dev-van1": [["ok", "ok"]],
  "dev-van2": [["Failed", "ok"]],
  "dev-van3": [["ok", "ok"]],
  "dev-van4": [["ok", "ok"]],
  "dev-cgy1": [["ok", "ok"]],
  "dev-cgy2": [["ok", "absent"]],
  "dev-hfx": [["ok"]],
  "dev-wpg1": [["ok"]],
  "dev-qc": [["ok", "ok"]],
};
const psus = (id, fpc) => (PSUS[id]?.[fpc] || []).map((status, i) => ({ name: `Power Supply ${i}`, status }));

function switchStats(sw) {
  const ports = [];
  for (let p = 0; p < 8; p += 1) {
    const up = !(p === 5 || (sw.status !== "connected"));
    ports.push({
      port_id: `ge-0/0/${p}`, up, speed: up ? (p === 0 ? 10000 : 1000) : 0, full_duplex: up,
      poe_on: up && p > 0 && p < 5, power_draw: up && p > 0 && p < 5 ? (6.2 + p * 1.7).toFixed(1) : "",
      neighbor_system_name: up && p > 0 && p < 4 ? `ap-${sw.name}-${p}` : "",
      neighbor_port_desc: up && p > 0 && p < 4 ? "eth0" : "",
    });
  }
  const base = {
    id: devId(sw), mac: sw.mac, name: sw.name, model: sw.model, serial: sw.serial, version: sw.version,
    status: sw.status, ip: sw.ip, site_id: sw.site, type: "switch",
    uptime: sw.status === "connected" ? 1209600 + sw.mac.length * 3600 : 0,
    last_seen: NOW - (sw.status === "connected" ? 30 : 86400),
    ports,
  };
  base.module_stat = sw.vc
    ? [
      { fpc_idx: 0, vc_role: "master", serial: sw.serial, version: sw.version, mac: sw.mac, psus: psus(sw.id, 0) },
      ...sw.vc.map((m, i) => ({ fpc_idx: i + 1, vc_role: "backup", serial: m.serial, version: sw.version, mac: m.mac, psus: psus(sw.id, i + 1) })),
    ]
    : [{ fpc_idx: 0, serial: sw.serial, version: sw.version, mac: sw.mac, psus: psus(sw.id, 0) }];
  return base;
}

function inventory() {
  const rows = [];
  for (const sw of SWITCHES) {
    rows.push({ id: devId(sw), mac: sw.mac, name: sw.name, model: sw.model, serial: sw.serial, site_id: sw.site,
      connected: sw.status === "connected", type: "switch", vc_mac: sw.vc ? sw.mac : undefined });
    for (const m of sw.vc || []) {
      rows.push({ mac: m.mac, serial: m.serial, model: sw.model, site_id: sw.site, vc_mac: sw.mac,
        connected: true, type: "switch" });
    }
  }
  return rows;
}

// Access points and gateways, for tools that read the whole inventory.
const OTHER_DEVICES = [
  ...Array.from({ length: 14 }, (_, i) => ({ type: "ap", mac: mac(0x600 + i), model: "AP45", site_id: "site-hq", connected: i !== 9 })),
  ...Array.from({ length: 5 }, (_, i) => ({ type: "ap", mac: mac(0x700 + i), model: "AP34", site_id: "site-ott", connected: true })),
  ...Array.from({ length: 3 }, (_, i) => ({ type: "ap", mac: mac(0x800 + i), model: "AP24", site_id: "site-mtl", connected: i !== 2 })),
  ...Array.from({ length: 8 }, (_, i) => ({ type: "ap", mac: mac(0x810 + i), model: "AP45", site_id: "0d6a1b2c-0000-4000-8000-00000000040a", connected: i !== 6 })),
  ...Array.from({ length: 4 }, (_, i) => ({ type: "ap", mac: mac(0x820 + i), model: "AP34", site_id: "site-cgy", connected: true })),
  ...Array.from({ length: 2 }, (_, i) => ({ type: "ap", mac: mac(0x830 + i), model: "AP24", site_id: "site-hfx", connected: true })),
  ...Array.from({ length: 3 }, (_, i) => ({ type: "ap", mac: mac(0x840 + i), model: "AP34", site_id: "site-wpg", connected: i !== 0 })),
  ...Array.from({ length: 3 }, (_, i) => ({ type: "ap", mac: mac(0x850 + i), model: "AP34", site_id: "site-qc", connected: true })),
  { type: "gateway", mac: mac(0x150), model: "SRX320", site_id: "site-hq", connected: true },
  { type: "gateway", mac: mac(0x250), model: "SSR120", site_id: "site-ott", connected: true },
  { type: "ap", mac: mac(0x999), model: "AP45", connected: false },
];

const PORT_USAGES = {
  access: { mode: "access", port_network: "data", poe_disabled: false },
  ap: { mode: "trunk", port_network: "data", networks: ["data", "voice", "guest"] },
  uplink: { mode: "trunk", all_networks: true },
};

const DEVICE_CLI = {
  "dev-core": ["set protocols mstp bridge-priority 4k", "set chassis aggregated-devices ethernet device-count 8"],
  "dev-mtl": ["set poe interface ge-0/0/3 disable"],
  "dev-van1": ["set protocols mstp bridge-priority 0", "set forwarding-options storm-control-profiles default all"],
  "dev-wpg1": ["set poe interface ge-0/0/3 disable"],
};

function siteDevice(sw) {
  return {
    id: devId(sw), mac: sw.mac, name: sw.name, model: sw.model, serial: sw.serial, site_id: sw.site, type: "switch",
    ...(DEVICE_CLI[sw.id] ? { additional_config_cmds: DEVICE_CLI[sw.id] } : {}),
    port_config: { "ge-0/0/0": { usage: "uplink" }, "ge-0/0/1-3": { usage: "ap" }, "ge-0/0/4-7": { usage: "access" } },
    port_usages: PORT_USAGES,
  };
}

// ---- Wireless ---------------------------------------------------------------

const TEMPLATES = [{ id: "tpl-corp", name: "Corporate WLANs" }];

const SWITCH_TEMPLATES = [
  { id: "swtpl-campus", name: "Campus Switching",
    additional_config_cmds: ["set system syslog host 192.0.2.10 any notice", "set system ntp server 192.0.2.123"],
    switch_matching: { enable: true, rules: [
      { name: "access-48p", match_model: "EX2300", additional_config_cmds: ["set poe management class", "set protocols lldp-med interface all"] },
    ] } },
  { id: "swtpl-branch", name: "Small Branch",
    additional_config_cmds: ["set system ntp server 192.0.2.123"] },
];
const SITE_SETTING = {
  "site-hq": { additional_config_cmds: ["set snmp location \"HQ - Toronto, 3rd floor MDF\""],
    switch_matching: { enable: true, rules: [{ name: "core", match_role: "core", additional_config_cmds: ["set protocols ospf area 0.0.0.0 interface irb.10 passive"] }] } },
  "site-ott": { additional_config_cmds: ["set snmp location \"Branch - Ottawa\"", "set system ntp server 192.0.2.123"] },
  "site-mtl": {},
  "0d6a1b2c-0000-4000-8000-00000000040a": { additional_config_cmds: ["set snmp location \"DC - Vancouver, Hall B\"", "set system syslog host 192.0.2.11 any notice"] },
  "site-cgy": { additional_config_cmds: ["set snmp location \"Branch - Calgary\""] },
  "site-hfx": {},
  "site-wpg": { additional_config_cmds: ["set snmp location \"Store - Winnipeg\""] },
  "site-qc": {},
};

const WLANS = {
  "site-hq": [
    { id: "w-corp", ssid: "DemoCorp", enabled: true, auth: { type: "eap", pairwise: ["wpa2-ccmp", "wpa3"] }, vlan_enabled: true, vlan_id: 10, bands: ["5", "6"], interface: "all", template_id: "tpl-corp" },
    { id: "w-guest", ssid: "DemoGuest", enabled: true, auth: { type: "open" }, vlan_enabled: true, vlan_id: 99, bands: ["24", "5"], interface: "all", template_id: "tpl-corp" },
    { id: "w-voice", ssid: "DemoVoice", enabled: true, hide_ssid: true, auth: { type: "psk", pairwise: ["wpa2-ccmp"] }, vlan_enabled: true, vlan_id: 20, bands: ["5"], interface: "all", site_id: "site-hq" },
  ],
  "site-ott": [
    { id: "w-corp", ssid: "DemoCorp", enabled: true, auth: { type: "eap", pairwise: ["wpa2-ccmp", "wpa3"] }, vlan_enabled: true, vlan_id: 10, bands: ["5", "6"], interface: "all", template_id: "tpl-corp" },
    { id: "w-guest", ssid: "DemoGuest", enabled: true, auth: { type: "open" }, vlan_enabled: true, vlan_id: 99, bands: ["24", "5"], interface: "all", template_id: "tpl-corp" },
  ],
  "site-mtl": [
    { id: "w-corp", ssid: "DemoCorp", enabled: true, auth: { type: "eap", pairwise: ["wpa2-ccmp"] }, vlan_enabled: true, vlan_id: 10, bands: ["5"], interface: "all", template_id: "tpl-corp" },
    { id: "w-scan", ssid: "DemoScanners", enabled: false, auth: { type: "psk", pairwise: ["wpa2-ccmp"] }, vlan_enabled: false, band: "24", interface: "all", site_id: "site-mtl" },
  ],
};
for (const site of ["0d6a1b2c-0000-4000-8000-00000000040a", "site-cgy", "site-hfx", "site-wpg", "site-qc"]) WLANS[site] = WLANS["site-ott"];
WLANS["site-wpg"] = [...WLANS["site-ott"],
  { id: "w-pos", ssid: "DemoPOS", enabled: true, hide_ssid: true, auth: { type: "psk", pairwise: ["wpa3"] }, vlan_enabled: true, vlan_id: 50, bands: ["5"], interface: "all", site_id: "site-wpg" }];

const NAMES = ["alex", "blair", "casey", "devon", "emery", "finley", "gray", "harper", "indigo", "jordan", "kai", "logan"];
function clients(siteId, count, subnet) {
  return Array.from({ length: count }, (_, i) => {
    const n = NAMES[(i + subnet) % NAMES.length];
    const band = i % 3 === 0 ? "24" : i % 3 === 1 ? "5" : "6";
    return {
      mac: mac(0x900000 + subnet * 0x100 + i), hostname: `${n}-laptop`, username: `${n}@example.com`,
      ip: `10.${subnet}.10.${20 + i}`, ssid: i % 5 === 4 ? "DemoGuest" : "DemoCorp", vlan_id: i % 5 === 4 ? 99 : 10,
      band, proto: band === "6" ? "ax" : band === "5" ? "ac" : "n", channel: band === "24" ? 6 : band === "5" ? 44 : 37,
      rssi: -48 - i * 3, snr: 42 - i * 2, manufacture: i % 2 ? "Apple" : "Dell", os: i % 2 ? "macOS" : "Windows 11",
      tx_rate: 866 - i * 40, rx_rate: 780 - i * 35, uptime: 3600 * (i + 1), last_seen: NOW - i * 7, site_id: siteId,
      ap_mac: mac(0x500 + subnet), key_mgmt: i % 5 === 4 ? "NONE" : "WPA2-EAP",
      ...(i % 5 === 4 ? { guest: { name: "Visitor " + (i + 1), email: `visitor${i + 1}@example.org`, company: "Example Co", authorized: true } } : {}),
    };
  });
}
const CLIENTS = { "site-hq": clients("site-hq", 9, 10), "site-ott": clients("site-ott", 5, 20), "site-mtl": clients("site-mtl", 3, 30),
  "0d6a1b2c-0000-4000-8000-00000000040a": clients("0d6a1b2c-0000-4000-8000-00000000040a", 7, 40), "site-cgy": clients("site-cgy", 4, 50), "site-hfx": clients("site-hfx", 2, 60),
  "site-wpg": clients("site-wpg", 3, 70), "site-qc": clients("site-qc", 3, 80) };

// SSID Banned / Approved Clients: the org's template SSIDs, HQ's own SSID, and a
// banned list already set at HQ (read back through the blacklist_url Mist gives).
const ORG_WLANS = [
  { id: "w-corp", ssid: "DemoCorp", template_id: "tpl-corp", block_blacklist_clients: false },
  { id: "w-guest", ssid: "DemoGuest", template_id: "tpl-corp", block_blacklist_clients: true },
];
const SITE_OWN_WLANS = { "site-hq": [{ id: "w-voice", ssid: "DemoVoice", site_id: "site-hq", block_blacklist_clients: false }] };
const HQ_BANNED = [mac(0x90ff01), mac(0x90ff02)];

// The token's role in /self. Read-only for every tool but the one that makes changes.
let selfRole = "read";
export const setSelfRole = (role) => { selfRole = role; };

// One HQ client in detail, for the Client Wi-Fi PHY Inspector. Its readings are
// chosen to show the dashboard's grades: usable signal but poor SNR on a busy,
// noisy, overlapped 80 MHz channel, with some ping-pong roaming. Times are
// relative to the run, not NOW, because the tool charts the past 24 hours.
export const PHY_MAC = mac(0x900a07);
const PHY_SITE = "site-hq";
const liveNow = () => Math.floor(Date.now() / 600000) * 600;

const AP_NAMES = ["hq-ap-01", "hq-ap-02", "hq-ap-03", "hq-ap-04", "hq-ap-05", "hq-ap-06"];
// [5 GHz primary, width, clients, util] per AP; hq-ap-03 serves the client.
const AP_5G = [[36, 80, 9, 31], [149, 80, 12, 28], [52, 80, 22, 62], [56, 20, 7, 40], [52, 40, 11, 47], [100, 80, 6, 18]];
function apStats() {
  return AP_NAMES.map((name, i) => {
    const [ch, bw, clients, util] = AP_5G[i];
    const serving = i === 2;
    return {
      id: `ap-${i}`, name, mac: mac(0x600 + i), type: "ap", model: "AP45", status: "connected", site_id: PHY_SITE,
      radio_stat: {
        band_24: { channel: [1, 6, 11][i % 3], bandwidth: 20, num_clients: 3, noise_floor: -91, util_all: 35, power: 8 },
        band_5: { mac: mac(0x6a0 + i), channel: ch, bandwidth: bw, num_clients: clients, power: serving ? 14 : 17,
          noise_floor: serving ? -88 : -94, util_all: util,
          ...(serving ? { util_tx: 12, util_rx_in_bss: 30, util_rx_other_bss: 14, util_unknown_wifi: 2, util_non_wifi: 14 } : {}) },
      },
    };
  });
}

function phyClient() {
  const base = CLIENTS[PHY_SITE].find((c) => c.mac === PHY_MAC);
  return { ...base, ap_mac: mac(0x602), band: "5", channel: 52, channel_width: 80, proto: "ax", num_streams: 2,
    rssi: -68, snr: 18, tx_rate: 480, rx_rate: 360, tx_retries: 1400, tx_pkts: 7800, rx_retries: 300, rx_pkts: 9100,
    dual_band: true, last_seen: liveNow() - 20 };
}

// A smooth, repeatable wobble for the time series.
const wave = (i, a, b) => Math.sin(i / 9) * a + Math.sin(i / 2.7) * b;
function phySeries(metric) {
  const t1 = liveNow();
  const rt = Array.from({ length: 144 }, (_, i) => t1 - (143 - i) * 600);
  const at = (f) => rt.map((_, i) => Math.round(f(i) * 10) / 10);
  const series = {
    rssi: at((i) => -63 + wave(i, 4, 2) - (i > 95 && i < 110 ? 9 : 0)),
    snr: at((i) => 24 + wave(i, 4, 2) - (i > 95 && i < 110 ? 8 : 0)),
    tx_rate: at((i) => Math.max(86, 620 + wave(i, 160, 70))),
    rx_rate: at((i) => Math.max(65, 470 + wave(i, 120, 50))),
    tx_retries: at((i) => Math.max(0, 140 + wave(i, 80, 40))),
    rx_retries: at((i) => Math.max(0, 30 + wave(i, 15, 8))),
  }[metric];
  return series ? { rt, results: series } : null;
}

function phySessions() {
  const t1 = liveNow();
  const ap = (i) => mac(0x600 + i);
  // [AP index, start hours ago, end hours ago or null]
  return [[2, 23, 17.5], [4, 17.5, 17.45], [2, 17.45, 9.2], [4, 9.2, 9.17], [2, 9.17, 9.1], [3, 9.1, 6.0], [2, 6.0, null]]
    .map(([i, a, b]) => ({ ap: ap(i), band: "5", ssid: "DemoCorp", connect: t1 - a * 3600, disconnect: b == null ? null : t1 - b * 3600,
      duration: Math.round(((b == null ? 0 : -b) + a) * 3600) }));
}

function phyEvents() {
  const t1 = liveNow();
  const ev = (h, type, text, o = {}) => ({ timestamp: t1 - h * 3600, type, text, ap: mac(0x602), band: "5", channel: 52, ...o });
  return [
    ev(22.9, "CLIENT_ASSOCIATION", "Associated"),
    ev(17.5, "CLIENT_DEAUTHENTICATION", "Deauthenticated", { reason: 4, ap: mac(0x602) }),
    ev(17.45, "CLIENT_REASSOCIATION", "Reassociated", { ap: mac(0x604) }),
    ev(9.2, "CLIENT_DISASSOCIATION", "Disassociated", { reason: 8, ap: mac(0x602) }),
    ev(9.17, "CLIENT_REASSOCIATION", "Reassociated", { ap: mac(0x604) }),
    ev(8.3, "CLIENT_DEAUTHENTICATION", "Deauthenticated", { reason: 4, ap: mac(0x602) }),
    ev(6.0, "CLIENT_REASSOCIATION", "Reassociated", { ap: mac(0x602) }),
    ev(2.1, "CLIENT_DHCP_SUCCESS", "DHCP Success"),
  ];
}

// ---- BGP (BGP Sessions) --------------------------------------------------------
// hq-core runs EVPN to a spine (one session idle), every site has a WAN edge,
// and the Montreal SRX's IPsec path to HQ is down.

const GATEWAYS = [
  { site: "site-hq", name: "hq-ssr", model: "SSR130", mac: mac(0x701) },
  { site: "site-ott", name: "ott-ssr", model: "SSR120", mac: mac(0x702) },
  { site: "site-mtl", name: "mtl-srx", model: "SRX320", mac: mac(0x703) },
  { site: "0d6a1b2c-0000-4000-8000-00000000040a", name: "van-ssr", model: "SSR130", mac: mac(0x704) },
  { site: "site-cgy", name: "cgy-ssr", model: "SSR120", mac: mac(0x705) },
];
// Each WAN edge's health and WAN interface (Flow Path Analyzer's health strip).
const ISPS = ["Example Telecom", "Sample Fibre", "Demo Cable", "Placeholder Networks", "Example Telecom"];
const gatewayStats = (gw, i = GATEWAYS.indexOf(gw)) => ({
  type: "gateway", status: "connected", site_id: gw.site, name: gw.name, model: gw.model, mac: gw.mac,
  id: `00000000-0000-0000-1000-${gw.mac}`, version: gw.model.startsWith("SRX") ? "23.4R2-S3" : "6.3.4-r1", uptime: 1814400,
  config_status: "synced", ext_ip: `203.0.113.${10 + i}`,
  cpu_stat: { idle: gw === GATEWAYS[3] ? 38 : 81 }, memory_stat: { usage: gw === GATEWAYS[3] ? 71 : 46 },
  ...(gw.model.startsWith("SRX")
    ? { spu_stat: [{ spu_cpu: 14, spu_current_session: 5300, spu_max_session: 64000 }], module_stat: [] }
    : { module_stat: [{ network_resources: [{ type: "FIB", count: 1240, limit: 22608 }, { type: "FLOW", count: gw === GATEWAYS[3] ? 214000 : 41000, limit: 262144 }] }] }),
  route_summary_stats: { total_routes: 310, max_unicast_routes_supported: 16000 },
  if_stat: {
    "ge-0/0/0.0": { port_id: "ge-0/0/0", port_usage: "wan", wan_name: "wan0", wan_type: "broadband", up: true,
      ips: [`203.0.113.${10 + i}/30`], nat_addresses: [`203.0.113.${10 + i}`], servp_info: { org: ISPS[i], asn: String(64500 + i) } },
    "ge-0/0/1.0": { port_id: "ge-0/0/1", port_usage: "lan", network_name: "corp", up: true, ips: [`10.${i + 1}0.0.1/24`] },
  },
});

/** A WAN edge's ports, as Mist's port stats give them: WAN ports carry latency, jitter and loss. */
function gatewayPorts(gw) {
  const t = liveNow();
  const tick = Math.floor(Date.now() / 1000);
  const busy = gw === GATEWAYS[3];
  return [
    { port_id: "ge-0/0/0", port_usage: "wan", up: true, speed: 1000, full_duplex: true, rx_bytes: 5e9 + tick * 520, tx_bytes: 3e9 + tick * 390,
      rx_pkts: 4e6 + tick, tx_pkts: 3e6 + tick, rx_bps: 4200000, tx_bps: 3100000, rx_errors: 0, tx_errors: 0,
      latency: busy ? 64 : 18, jitter: busy ? 9.5 : 1.8, loss: busy ? 1.8 : 0.1, timestamp: t },
    { port_id: "ge-0/0/1", port_usage: "lan", up: true, speed: 10000, full_duplex: true, rx_bytes: 3e9 + tick * 390, tx_bytes: 5e9 + tick * 520,
      rx_pkts: 3e6 + tick, tx_pkts: 4e6 + tick, rx_bps: 3100000, tx_bps: 4200000, rx_errors: 0, tx_errors: 0,
      neighbor_mac: busy ? mac(0x401) : "", neighbor_system_name: busy ? "van-core-1" : "", neighbor_port_desc: busy ? "ge-0/0/0" : "", timestamp: t },
    { port_id: "ge-0/0/2", port_usage: "lan", up: false, speed: 0, timestamp: t },
  ].map((p) => ({ ...p, mac: gw.mac, site_id: gw.site }));
}

/** Mist's WAN SLEs for one WAN edge over 24 h: a dip in WAN link health. */
function gatewaySle(metric) {
  const deg = metric === "wan-link-health" ? [0, 0, 420, 180, 0, 0] : [0, 0, 0, 30, 0, 0];
  return { sle: { samples: { total: deg.map(() => 3600), degraded: deg, value: [] } },
    classifiers: [{ name: "network-jitter", samples: { degraded: deg } }, { name: "isp-reachability", samples: { degraded: deg.map(() => 0) } }] };
}

const bgpRow = (dev, site, o) => ({ mac: dev, site_id: site, vrf_name: "default", local_as: 65010, timestamp: NOW - 60, up: true,
  state: "established", rx_routes: 42, tx_routes: 18, rx_pkts: 182340, tx_pkts: 181977, flap_count: 0, uptime: 1814400, ...o });
const BGP_PEERS = [
  bgpRow(mac(0x101), "site-hq", { neighbor: "10.255.1.1", neighbor_as: 65001, evpn_overlay: true, router_id: "10.255.0.2" }),
  bgpRow(mac(0x101), "site-hq", { neighbor: "10.255.1.3", neighbor_as: 65001, evpn_overlay: true, router_id: "10.255.0.2",
    state: "idle", up: false, rx_routes: 0, tx_routes: 0, flap_count: 7, uptime: 0 }),
  bgpRow(mac(0x101), "site-hq", { neighbor: "10.10.0.1", neighbor_as: 65100, router_id: "10.255.0.2", rx_routes: 3, tx_routes: 4 }),
  bgpRow(mac(0x201), "site-ott", { neighbor: "10.20.0.1", neighbor_as: 65100, local_as: 65020, rx_routes: 3, tx_routes: 2, uptime: 21600 }),
  bgpRow(mac(0x701), "site-hq", { neighbor: "203.0.113.1", neighbor_as: 64496, local_as: 65100, vrf_name: "internet", rx_routes: 1, tx_routes: 6, node: "node0" }),
  bgpRow(mac(0x701), "site-hq", { neighbor: "10.10.0.2", neighbor_as: 65010, local_as: 65100, vrf_name: "corp", rx_routes: 4, tx_routes: 3, node: "node0" }),
  bgpRow(mac(0x702), "site-ott", { neighbor: "198.51.100.1", neighbor_as: 64497, local_as: 65100, vrf_name: "internet", rx_routes: 1, tx_routes: 4 }),
  bgpRow(mac(0x703), "site-mtl", { neighbor: "192.0.2.65", neighbor_as: 64498, local_as: 65100, vrf_name: "internet",
    state: "active", up: false, rx_routes: 0, tx_routes: 0, flap_count: 3, uptime: 0 }),
  bgpRow(mac(0x401), "0d6a1b2c-0000-4000-8000-00000000040a", { neighbor: "10.40.0.1", neighbor_as: 65100, local_as: 65040, rx_routes: 6, tx_routes: 9, uptime: 2592000 }),
  bgpRow(mac(0x704), "0d6a1b2c-0000-4000-8000-00000000040a", { neighbor: "203.0.113.129", neighbor_as: 64499, local_as: 65100, vrf_name: "internet", rx_routes: 1, tx_routes: 8 }),
  bgpRow(mac(0x705), "site-cgy", { neighbor: "198.51.100.129", neighbor_as: 64500, local_as: 65100, vrf_name: "internet", rx_routes: 1, tx_routes: 3, flap_count: 2, uptime: 5400 }),
];

const path = (gw, peer, o) => ({ mac: gw.mac, site_id: gw.site, router_name: gw.name, peer_mac: peer.mac, peer_site_id: peer.site,
  peer_router_name: peer.name, type: "svr", up: true, is_active: true, latency: 14, jitter: 1.2, loss: 0, mos: 4.4, mtu: 1500,
  uptime: 1209600, last_seen: NOW - 30, ...o });
const [GW_HQ, GW_OTT, GW_MTL, GW_VAN, GW_CGY] = GATEWAYS;
const VPN_PEERS = [
  path(GW_HQ, GW_OTT, { port_id: "ge-0/0/0", peer_port_id: "ge-0/0/0" }),
  path(GW_HQ, GW_OTT, { port_id: "ge-0/0/1", peer_port_id: "ge-0/0/1", is_active: false, latency: 31, jitter: 6.8, loss: 1.6, mos: 3.7 }),
  path(GW_OTT, GW_HQ, { port_id: "ge-0/0/0", peer_port_id: "ge-0/0/0", latency: 15 }),
  path(GW_MTL, GW_HQ, { type: "ipsec", port_id: "ge-0/0/0", peer_port_id: "ge-0/0/0", up: false, is_active: false,
    latency: "", jitter: "", loss: "", mos: "", uptime: 0, last_seen: NOW - 5400 }),
  path(GW_VAN, GW_HQ, { port_id: "ge-0/0/0", peer_port_id: "ge-0/0/0", latency: 62, jitter: 2.1, mos: 4.3 }),
  path(GW_CGY, GW_VAN, { port_id: "ge-0/0/0", peer_port_id: "ge-0/0/0", latency: 21, jitter: 1.4, mos: 4.4 }),
  path(GW_HQ, GW_MTL, { type: "ipsec", port_id: "ge-0/0/0", peer_port_id: "ge-0/0/0", up: false, is_active: false,
    latency: "", jitter: "", loss: "", mos: "", uptime: 0, last_seen: NOW - 5400 }),
];

// ---- Alarms -----------------------------------------------------------------

const ALARM_DEFS = [
  { key: "switch_offline", display: "Switch offline", severity: "critical", group: "infrastructure" },
  { key: "ap_bad_cable", display: "AP bad cable", severity: "warn", group: "infrastructure" },
  { key: "dhcp_failure", display: "DHCP failure", severity: "major", group: "infrastructure" },
  { key: "rogue_ap", display: "Rogue AP detected", severity: "minor", group: "security" },
  { key: "sw_psu_failure", display: "Switch power supply failure", severity: "critical", group: "infrastructure" },
];
const ALARMS = {
  "site-hq": [
    { id: "al-1", type: "ap_bad_cable", timestamp: NOW - 3600, last_seen: NOW - 600, count: 3, aps: [mac(0x510)], hostnames: ["ap-hq-idf-1-2"], reasons: ["Cable test failed on pair 3"], status: "open", acked: false },
    { id: "al-2", type: "rogue_ap", timestamp: NOW - 7200, last_seen: NOW - 1800, count: 1, aps: [mac(0x511)], hostnames: ["ap-hq-core-1"], status: "open", acked: true, ack_admin_name: "Demo Admin" },
  ],
  "site-ott": [
    { id: "al-3", type: "dhcp_failure", timestamp: NOW - 5400, last_seen: NOW - 900, count: 12, switches: [mac(0x201)], hostnames: ["ott-sw1"], reasons: ["No DHCP offer on VLAN 20"], status: "open", acked: false },
  ],
  "site-mtl": [
    { id: "al-4", type: "switch_offline", timestamp: NOW - 86000, last_seen: NOW - 120, count: 1, switches: [mac(0x301)], hostnames: ["mtl-sw1"], status: "open", acked: false },
  ],
  "0d6a1b2c-0000-4000-8000-00000000040a": [
    { id: "al-5", type: "sw_psu_failure", timestamp: NOW - 14400, last_seen: NOW - 300, count: 1, switches: [mac(0x402)], hostnames: ["van-core-2"], reasons: ["Power Supply 0 failed"], status: "open", acked: false },
    { id: "al-6", type: "switch_offline", timestamp: NOW - 10800, last_seen: NOW - 300, count: 1, switches: [mac(0x404)], hostnames: ["van-acc-2"], status: "open", acked: true, ack_admin_name: "Demo Admin" },
  ],
  "site-cgy": [
    { id: "al-7", type: "switch_offline", timestamp: NOW - 172000, last_seen: NOW - 600, count: 1, switches: [mac(0x412)], hostnames: ["cgy-sw2"], status: "open", acked: false },
  ],
  "site-wpg": [
    { id: "al-8", type: "switch_offline", timestamp: NOW - 43200, last_seen: NOW - 600, count: 1, switches: [mac(0x431)], hostnames: ["wpg-sw1"], status: "open", acked: false },
    { id: "al-9", type: "ap_bad_cable", timestamp: NOW - 20000, last_seen: NOW - 2400, count: 2, aps: [mac(0x840)], hostnames: ["wpg-ap-01"], reasons: ["Link flapping at 100 Mb/s"], status: "open", acked: false },
  ],
};

// ---- Mist router --------------------------------------------------------------

/** Answer one Mist API GET. Returns { status, body } or null for "not found". */
/**
 * POST /sites/{site}/devices/{id}/shell: the CLI session Flow Path Analyzer
 * opens. Connected Vancouver switches get a wss:// address on the region's
 * api-ws host, which capture.mjs points at fakeswitch.mjs; the address's jwt
 * names the switch. A disconnected switch gets the 404 Mist gives.
 */
export function shellSession(path, host) {
  const m = path.match(/^\/sites\/([^/]+)\/devices\/00000000-0000-0000-1000-([0-9a-f]{12})\/shell$/);
  if (!m) return null;
  const sw = SWITCHES.find((s) => s.site === m[1] && s.mac === m[2]);
  if (!sw || sw.status !== "connected") return { status: 404, body: { detail: "device is not connected" } };
  return { body: { session: `demo-${sw.mac}`, url: `wss://${host.replace(/^api\./, "api-ws.")}/ssh?jwt=${sw.mac}` } };
}


// ---- 1.8.0 tools: wired clients, 802.1X, STP / loop / DDoS, fabric load, apps ----

// Wired clients per switch port. HQ's IDF switches carry desk phones from one
// OUI (00:04:5f, the OUI Device Finder shot) and 802.1X laptops; one port has
// two supplicants behind a desk switch, one supplicant fails. Vancouver's
// access switch has learned MACs for the Disable Down Ports inventory.
const PHONE_OUI = "00045f";
const wired = (o) => ({ site_id: o.site, mac: o.mac, device_mac: [o.sw], port_id: [o.port], vlan: [o.vlan || 10],
  ip: o.ip ? [o.ip] : [], timestamp: NOW - (o.ago || 120), manufacture: o.vendor || "",
  ...(o.auth ? { auth_method: o.auth, auth_state: o.state || "authenticated", username: o.user ? [o.user] : [] } : {}) });
const WIRED = {
  "site-hq": [
    wired({ site: "site-hq", sw: mac(0x111), port: "ge-0/0/4", mac: `${PHONE_OUI}a10101`, vlan: 20, ip: "10.10.20.31", vendor: "Avaya" }),
    wired({ site: "site-hq", sw: mac(0x111), port: "ge-0/0/6", mac: `${PHONE_OUI}a10102`, vlan: 20, ip: "10.10.20.32", vendor: "Avaya" }),
    wired({ site: "site-hq", sw: mac(0x112), port: "ge-0/0/4", mac: `${PHONE_OUI}a10103`, vlan: 20, ip: "10.10.20.33", vendor: "Avaya" }),
    wired({ site: "site-hq", sw: mac(0x112), port: "ge-0/0/5", mac: `${PHONE_OUI}a10104`, vlan: 20, ip: "10.10.20.34", vendor: "Avaya", ago: 7200 }),
    wired({ site: "site-hq", sw: mac(0x111), port: "ge-0/0/6", mac: mac(0xb10001), ip: "10.10.10.41", vendor: "Dell", auth: "dot1x", user: "alex@example.com" }),
    wired({ site: "site-hq", sw: mac(0x111), port: "ge-0/0/7", mac: mac(0xb10002), ip: "10.10.10.42", vendor: "Lenovo", auth: "dot1x", user: "blair@example.com" }),
    wired({ site: "site-hq", sw: mac(0x111), port: "ge-0/0/7", mac: mac(0xb10003), ip: "10.10.10.43", vendor: "Dell", auth: "dot1x", user: "casey@example.com" }),
    wired({ site: "site-hq", sw: mac(0x112), port: "ge-0/0/6", mac: mac(0xb10004), vendor: "HP", auth: "dot1x", user: "devon@example.com", state: "unauthenticated" }),
    wired({ site: "site-hq", sw: mac(0x112), port: "ge-0/0/7", mac: mac(0xb10005), ip: "10.10.10.45", vendor: "Apple", auth: "dot1x", user: "emery@example.com" }),
    wired({ site: "site-hq", sw: mac(0x101), port: "ge-0/0/6", mac: mac(0xb10006), ip: "10.10.30.20", vendor: "Example Printers", auth: "mab" }),
  ],
  [VAN_SITE]: [
    wired({ site: VAN_SITE, sw: mac(0x403), port: "ge-0/0/4", mac: mac(0xb20001), ip: "10.40.10.21", vendor: "Dell" }),
    wired({ site: VAN_SITE, sw: mac(0x403), port: "ge-0/0/6", mac: mac(0xb20002), ip: "10.40.10.22", vendor: "Lenovo" }),
    wired({ site: VAN_SITE, sw: mac(0x403), port: "ge-0/0/14", mac: mac(0xb20003), ip: "10.40.10.23", vendor: "HP", ago: 2400 }),
    wired({ site: VAN_SITE, sw: mac(0x401), port: "ge-0/0/6", mac: `${PHONE_OUI}a20101`, vlan: 20, ip: "10.40.20.31", vendor: "Avaya" }),
  ],
};
const NAC_CLIENTS = [
  { mac: mac(0xb10001), site_id: "site-hq", auth_type: "eap-tls", nacrule_name: "Corp wired (cert)", cert_cn: "alex-laptop.corp.example", last_seen: NOW - 120 },
  { mac: mac(0xb10002), site_id: "site-hq", auth_type: "eap-tls", nacrule_name: "Corp wired (cert)", cert_cn: "blair-laptop.corp.example", last_seen: NOW - 120 },
  { mac: mac(0xb10003), site_id: "site-hq", auth_type: "eap-peap", nacrule_name: "Corp wired (password)", last_seen: NOW - 120 },
  { mac: mac(0xb10004), site_id: "site-hq", auth_type: "eap-tls", nacrule_name: "Corp wired (cert)", cert_cn: "devon-old-laptop", last_seen: NOW - 300 },
  { mac: mac(0xb10005), site_id: "site-hq", auth_type: "eap-tls", nacrule_name: "Corp wired (cert)", cert_cn: "emery-mac.corp.example", last_seen: NOW - 120 },
];

// Switch events over the look-back: a BPDU-guard block at HQ, a loop and a
// DDoS violation in Vancouver, plus the everyday noise the tool filters out.
const devEvent = (site, sw, type, text, ago, port) => ({ site_id: site, mac: sw, type, text, timestamp: liveNow() - ago,
  device_type: "switch", ...(port ? { port_id: port } : {}) });
const SWITCH_EVENTS = {
  "site-hq": [
    devEvent("site-hq", mac(0x112), "SW_STP_BPDU_GUARD_BLOCKED", "BPDU received on edge port ge-0/0/3, port blocked by BPDU guard", 5400, "ge-0/0/3"),
    devEvent("site-hq", mac(0x101), "SW_STP_TOPOLOGY_CHANGE", "Spanning tree topology change on ge-0/0/1", 5300, "ge-0/0/1"),
    devEvent("site-hq", mac(0x111), "SW_CONFIGURED", "Configuration pushed", 86000),
  ],
  [VAN_SITE]: [
    devEvent(VAN_SITE, mac(0x403), "SW_PORT_LOOP_DETECTED", "Loop detected on ge-0/0/22: loop-detect frames received", 9000, "ge-0/0/22"),
    devEvent(VAN_SITE, mac(0x401), "SW_DDOS_PROTOCOL_VIOLATION_SET", "DDoS protocol group ARP violation on FPC 0", 7200),
    devEvent(VAN_SITE, mac(0x401), "SW_DDOS_PROTOCOL_VIOLATION_CLEAR", "DDoS protocol group ARP violation cleared on FPC 0", 6600),
    devEvent(VAN_SITE, mac(0x402), "SW_EVPN_DUPLICATE_MAC", "EVPN duplicate MAC 02:00:00:b2:00:09 detected on esi ae1", 3600),
    devEvent(VAN_SITE, mac(0x403), "SW_PORT_UP", "ge-0/0/4 up", 1800, "ge-0/0/4"),
  ],
};
const eventCount = (site) => {
  const n = new Map();
  for (const e of SWITCH_EVENTS[site] || []) n.set(e.type, (n.get(e.type) || 0) + 1);
  return [...n].map(([type, count]) => ({ type, count }));
};

// Port counters that keep rising with the wall clock, so two snapshots a minute
// apart give rates (Switch Fabric Load). Vancouver only, so older shots keep
// their look.
const tick = () => Math.floor(Date.now() / 1000);
function portCounters(sw, p) {
  const t = tick();
  const busy = sw.mac === mac(0x401) || p.port_id === "ge-0/0/0" ? 9 : 1;
  return { rx_pkts: t * 900 * busy + p.port_id.length, tx_pkts: t * 850 * busy, rx_bcast_pkts: t * 6 * busy, rx_mcast_pkts: t * 11 * busy,
    rx_bps: 42000000 * busy, tx_bps: 38000000 * busy, last_seen: t - 20 };
}
const VAN_STATS = {
  [mac(0x401)]: { mac_table_stats: { mac_table_count: 1840, max_mac_entries_supported: 288000 }, cpu_stat: { idle: 74 }, memory_stat: { usage: 52 } },
  [mac(0x402)]: { mac_table_stats: { mac_table_count: 1795, max_mac_entries_supported: 288000 }, cpu_stat: { idle: 81 }, memory_stat: { usage: 49 } },
  [mac(0x403)]: { mac_table_stats: { mac_table_count: 212, max_mac_entries_supported: 32000 }, cpu_stat: { idle: 63 }, memory_stat: { usage: 58 } },
};

// Applications at HQ, as the APs and the SSR WAN edge see them (Client Flow Explorer).
const APPS = [
  ["Microsoft Teams", "Collaboration", 9.1e9, 6.2e9, 41], ["Office 365", "Productivity", 7.4e9, 1.9e9, 58],
  ["YouTube", "Streaming Media", 6.8e9, 0.3e9, 17], ["Zoom", "Collaboration", 3.2e9, 2.8e9, 9],
  ["Salesforce", "Business", 2.1e9, 0.4e9, 22], ["Dropbox", "File Sharing", 1.7e9, 1.1e9, 6],
  ["Netflix", "Streaming Media", 1.5e9, 0.05e9, 3], ["DNS", "Infrastructure", 0.2e9, 0.1e9, 61],
];
const appRow = ([app, , rx, tx, n]) => ({ app, rx_bytes: rx, tx_bytes: tx, total_bytes: rx + tx, num_clients: n });
const APP_CLIENTS = (app) => {
  const i = APPS.findIndex((a) => a[0].toLowerCase() === String(app).toLowerCase());
  return Array.from({ length: Math.min(6, APPS[i]?.[4] || 0) }, (_, k) => ({ mac: mac(0x900a00 + k), count: 40 - k * 5 }));
};

// The switch CLI behind Switch Fabric Load and Disable Down Ports, in Junos's
// own JSON shape: every value [{data}], every container a one-element list.
const jx = (v) => (Array.isArray(v) ? v.map(jo) : v && typeof v === "object" ? [jo(v)] : [{ data: String(v) }]);
const jo = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, jx(v)]));
const junos = (o) => jo(o);
const macText = (n) => mac(n).match(/../g).join(":");
const DOWN = new Set([5, 14, 22, 23, 31, 38, 41, 44, 45, 46, 47]);
const LAG = new Set([46, 47]);
function terse(name) {
  const ports = [];
  const count = name === "van-acc-1" ? 48 : 8;
  for (let i = 0; i < count; i += 1) {
    const lag = name === "van-acc-1" && LAG.has(i);
    ports.push({ name: `ge-0/0/${i}`, "admin-status": "up", "oper-status": DOWN.has(i) && name === "van-acc-1" ? "down" : "up",
      "logical-interface": [{ name: `ge-0/0/${i}.0`, "address-family": [lag
        ? { "address-family-name": "aenet", "ae-bundle-name": "ae0.0" } : { "address-family-name": "eth-switch" }] }] });
  }
  ports.push({ name: "xe-0/1/0", "admin-status": "up", "oper-status": "up",
    "logical-interface": [{ name: "xe-0/1/0.0", "address-family": [{ "address-family-name": "eth-switch" }] }] });
  return junos({ "interface-information": { "physical-interface": ports } });
}
function macTable(name, reads) {
  const base = name === "van-acc-1" ? 0xc30000 : 0xc10000;
  const n = name === "van-acc-1" ? 46 : 120;
  const entries = [];
  for (let i = 0; i < n + reads * 3; i += 1) {
    // A few MACs age out and a few are learned between reads; one hops ports.
    if (i < reads * 2) continue;
    const port = i === 7 ? `ge-0/0/${reads % 2 ? 9 : 10}` : `ge-0/0/${i % 40}`;
    entries.push({ "l2ng-l2-mac-address": macText(base + i), "l2ng-l2-mac-vlan-name": i % 4 ? "data" : "voice",
      "l2ng-l2-mac-logical-interface": `${port}.0`, "l2ng-l2-mac-flags": "D" });
  }
  return junos({ "l2ng-l2ald-rtb-macdb": { "l2ng-l2ald-mac-entry-vlan": { "l2ng-mac-entry": entries } } });
}

/**
 * The reply of one switch (by name) to one `show` command, or null for
 * "syntax error". `reads` counts the switch's replies so far, so counters move.
 */
export function cliReply(name, cmd, reads) {
  const core = /core/.test(name);
  switch (cmd) {
    case "show system uptime":
      return junos({ "system-uptime-information": { "system-booted-time": { "time-length": "2w0d 04:12" } } });
    case "show chassis routing-engine":
      return junos({ "route-engine-information": { "route-engine": { "mastership-state": "master", "cpu-idle": core ? 71 : 58,
        "cpu-user": core ? 19 : 30, "cpu-kernel": 9, "memory-buffer-utilization": core ? 52 : 61, "load-average-one": "0.84" } } });
    case "show ethernet-switching table summary":
      return junos({ "l2ng-l2ald-mac-entry-summary": { "mac-count-total": core ? 120 + reads * 3 : 46 + reads * 3 } });
    case "show ethernet-switching table":
      return macTable(name, reads);
    case "show spanning-tree bridge":
      return junos({ "stp-bridge": { "vst-bridge-parameters": { "topology-change-count": name === "van-acc-1" ? 40 + reads * 3 : 12,
        "time-since-last-tc": name === "van-acc-1" ? "00:00:41" : "3d 02:10:00" } } });
    case "show route summary":
      return junos({ "route-summary-information": { "route-table": [
        { "table-name": "inet.0", "destination-count": core ? 412 + (reads % 3) : 6, "total-route-count": core ? 820 : 6, "active-route-count": core ? 412 : 6,
          protocols: [{ "protocol-name": "Direct", "protocol-route-count": 6, "active-route-count": 6 },
            ...(core ? [{ "protocol-name": "BGP", "protocol-route-count": 800 + (reads % 3) * 2, "active-route-count": 400 }] : [])] },
        ...(core ? [{ "table-name": "bgp.evpn.0", "destination-count": 1650 + reads * 4, "total-route-count": 3300, "active-route-count": 1650 }] : []),
      ] } });
    case "show arp no-resolve":
      return junos({ "arp-table-information": { "arp-entry-count": core ? 96 : 3, "arp-table-entry": Array.from({ length: core ? 12 : 3 },
        (_, i) => ({ "mac-address": macText(0xc10000 + i), "ip-address": `10.40.10.${30 + i}`, "interface-name": "irb.10" })) } });
    case "show bgp summary":
      return core ? junos({ "bgp-information": { "bgp-peer": [
        { "peer-address": "10.40.255.1", "peer-as": 65001, "peer-state": "Established", "flap-count": 0, "elapsed-time": "2w0d 04:01" },
        { "peer-address": "10.40.255.2", "peer-as": 65001, "peer-state": "Established", "flap-count": 1, "elapsed-time": "6d 11:20" },
      ] } }) : null;
    case "show evpn database":
      return core ? junos({ "evpn-database-information": { "evpn-database-instance": { "mac-entry": Array.from({ length: 10 },
        (_, i) => ({ "mac-address": macText(0xc30000 + i), "vlan-id": 10, "active-source": i === 3 && reads % 2 ? "ae1" : "ge-0/0/12" })) } } }) : null;
    case "show interfaces terse":
      return terse(name);
    case "show chassis hardware":
      return junos({ "chassis-inventory": { chassis: { name: "Chassis", "chassis-module": [{ name: "FPC 0", "chassis-sub-module": [
        { name: "PIC 0", description: "48x10/100/1000 Base-T" },
        { name: "PIC 1", description: "4x10G SFP+", "chassis-sub-sub-module": [{ name: "Xcvr 0", description: "SFP+-10G-SR" }] },
      ] }] } } });
    case "show configuration interfaces":
      return junos({ configuration: { interfaces: { interface: [
        { name: "ge-0/0/46", "ether-options": { "ieee-802.3ad": { bundle: "ae0" } } },
        { name: "ge-0/0/47", "ether-options": { "ieee-802.3ad": { bundle: "ae0" } } },
      ] } } });
    default:
      return null;
  }
}

export function mist(path, query, host = "api.mist.com") {
  const m = (re) => path.match(re);
  let r;
  if (path === "/self") {
    return { body: { email: "demo.admin@example.com", privileges: [{ scope: "org", org_id: ORG_ID, name: "Demo Org", role: selfRole }] } };
  }
  if (path === "/const/alarm_defs") return { body: ALARM_DEFS };
  // ---- 1.8.0 tools ----
  if (path === "/const/device_events") return { body: [] };
  if (path === `/orgs/${ORG_ID}/nac_clients/search`) return { body: { results: NAC_CLIENTS, total: NAC_CLIENTS.length } };
  if ((r = m(/^\/sites\/([^/]+)\/wired_clients\/search$/))) {
    let rows = WIRED[r[1]] || [];
    if (query.get("mac")) rows = rows.filter((c) => c.mac === query.get("mac"));
    if (query.get("ip")) rows = rows.filter((c) => c.ip.includes(query.get("ip")));
    return { body: { results: rows, total: rows.length, limit: 1000 } };
  }
  if ((r = m(/^\/sites\/([^/]+)\/wired_clients\/count$/))) {
    const n = new Map();
    for (const c of WIRED[r[1]] || []) n.set(c.device_mac[0], (n.get(c.device_mac[0]) || 0) + 1);
    return { body: { results: [...n].map(([device_mac, count]) => ({ device_mac, count })) } };
  }
  if ((r = m(/^\/sites\/([^/]+)\/devices\/events\/count$/))) return { body: { results: eventCount(r[1]) } };
  if ((r = m(/^\/sites\/([^/]+)\/devices\/events\/search$/))) {
    const t = query.get("type");
    const rows = (SWITCH_EVENTS[r[1]] || []).filter((e) => !t || e.type === t);
    return { body: { results: rows, total: rows.length } };
  }
  if ((r = m(/^\/sites\/([^/]+)\/clients\/events\/count$/))) {
    // 140 roams over the day; a short measurement window sees only a few.
    const span = Number(query.get("end")) - Number(query.get("start"));
    const roams = span > 0 && span < 3600 ? 3 : 140;
    return { body: { results: r[1] === VAN_SITE ? [{ type: "CLIENT_ROAMED", count: roams }, { type: "CLIENT_AUTHENTICATED", count: 60 }] : [] } };
  }
  if ((r = m(/^\/sites\/([^/]+)\/stats$/))) return { body: { num_clients: (CLIENTS[r[1]] || []).length * 12 } };
  if ((r = m(/^\/sites\/([^/]+)\/insights\/top-app-by-bytes$/))) return { body: { results: r[1] === "site-hq" ? APPS.map(appRow) : [] } };
  if ((r = m(/^\/sites\/([^/]+)\/insights\/device\/([0-9a-f]{12})\/top-app-by-bytes$/))) {
    return { body: { results: r[1] === "site-hq" ? APPS.map((a) => ({ ...appRow(a), app: a[0].toUpperCase().replace(/ /g, "-") })) : [] } };
  }
  if ((r = m(/^\/sites\/([^/]+)\/insights\/device\/([0-9a-f]{12})\/top-grouped-apps$/))) {
    const cats = [...new Set(APPS.map((a) => a[1]))];
    return { body: { results: r[1] === "site-hq" ? cats.map((category) => ({ category,
      apps: APPS.filter((a) => a[1] === category).map((a) => ({ ...appRow(a), app: a[0].toUpperCase().replace(/ /g, "-") })) })) : [] } };
  }
  if ((r = m(/^\/sites\/([^/]+)\/stats\/apps\/count$/))) {
    if (r[1] !== "site-hq") return { body: { results: [] } };
    if (query.get("distinct") === "wcid") return { body: { results: APP_CLIENTS(query.get("app")) } };
    const wan = query.has("wired");
    return { body: { results: APPS.map((a) => ({ app: wan ? a[0].toUpperCase().replace(/ /g, "-") : a[0], count: a[4] * 30 })) } };
  }
  if (path === `/orgs/${ORG_ID}/sites`) return { body: SITES };
  if (path === `/orgs/${ORG_ID}/templates`) return { body: TEMPLATES };
  if (path === `/orgs/${ORG_ID}/inventory`) {
    const type = query.get("type");
    return { body: type && type !== "switch" ? [] : type === "switch" ? inventory() : [...inventory(), ...OTHER_DEVICES] };
  }
  if (path === `/orgs/${ORG_ID}/inventory/search`) {
    const rows = SWITCHES.map((sw) => ({ ...inventory().find((x) => x.mac === sw.mac),
      members: (sw.vc || []).map((m, i) => ({ mac: m.mac, serial: m.serial, member_id: i + 1 })) }));
    return { body: { results: rows, total: rows.length } };
  }
  if (path === `/orgs/${ORG_ID}/stats/devices`) {
    return { body: query.get("type") === "gateway" ? GATEWAYS.map((g) => gatewayStats(g)) : SWITCHES.map(switchStats) };
  }
  if (path === `/orgs/${ORG_ID}/stats/bgp_peers/search`) return { body: { results: BGP_PEERS, total: BGP_PEERS.length } };
  if (path === `/orgs/${ORG_ID}/stats/vpn_peers/search`) {
    // Flow Path Analyzer asks per WAN edge and shows how fresh each path is.
    const rows = query.get("mac") ? VPN_PEERS.filter((p) => p.mac === query.get("mac")).map((p) => ({ ...p, last_seen: liveNow() - 30 })) : VPN_PEERS;
    return { body: { results: rows, total: rows.length } };
  }
  if (path === `/orgs/${ORG_ID}/stats/tunnels/search`) return { body: { results: [], total: 0 } };
  if ((r = m(/^\/sites\/([^/]+)\/stats\/devices\/00000000-0000-0000-1000-([0-9a-f]{12})$/))) {
    const gw = GATEWAYS.find((g) => g.site === r[1] && g.mac === r[2]);
    const sw = SWITCHES.find((x) => x.site === r[1] && x.mac === r[2]);
    return gw ? { body: gatewayStats(gw) } : sw ? { body: { ...switchStats(sw), ...(VAN_STATS[sw.mac] || {}) } } : null;
  }
  if ((r = m(/^\/sites\/[^/]+\/sle\/gateway\/[^/]+\/metrics$/))) return { body: { enabled: ["wan-link-health", "gateway-health"], supported: ["wan-link-health", "gateway-health"] } };
  if ((r = m(/^\/sites\/[^/]+\/sle\/gateway\/[^/]+\/metric\/([^/]+)\/summary-trend$/))) return { body: gatewaySle(r[1]) };
  if (path === `/orgs/${ORG_ID}/stats/ports/search`) {
    const rows = SWITCHES.flatMap((sw) => switchStats(sw).ports.map((p) => ({ ...p, mac: sw.mac, site_id: sw.site })));
    return { body: { results: rows, total: rows.length } };
  }
  if ((r = m(/^\/sites\/([^/]+)\/wlans\/derived$/))) return { body: WLANS[r[1]] || [] };
  if ((r = m(/^\/sites\/([^/]+)\/stats\/clients$/))) return { body: CLIENTS[r[1]] || [] };
  if ((r = m(/^\/sites\/([^/]+)\/stats\/devices$/))) {
    if (query.get("type") === "ap") return { body: r[1] === PHY_SITE ? apStats() : [] };
    if (query.get("type") === "gateway") return { body: GATEWAYS.filter((g) => g.site === r[1]).map((g) => gatewayStats(g)) };
    const sws = SWITCHES.filter((s) => s.site === r[1]).map((sw) => ({ ...switchStats(sw), ...(VAN_STATS[sw.mac] || {}) }));
    if (query.get("type") === "all") return { body: [...sws, ...GATEWAYS.filter((g) => g.site === r[1]).map((g) => gatewayStats(g))] };
    return { body: sws };
  }
  if (path === `/orgs/${ORG_ID}/networktemplates`) return { body: SWITCH_TEMPLATES };
  if (path === "/sites/site-hq/setting") {
    return { body: { ...SITE_SETTING["site-hq"], blacklist_url: `https://${host}/api/v1/sites/site-hq/setting/blacklist` } };
  }
  if ((r = m(/^\/sites\/([^/]+)\/setting$/))) return { body: SITE_SETTING[r[1]] || {} };
  if (path === "/sites/site-hq/setting/blacklist") return { body: { macs: HQ_BANNED } };
  if (path === `/orgs/${ORG_ID}/setting`) return { body: {} };
  if (path === `/orgs/${ORG_ID}/wlans`) return { body: ORG_WLANS };
  if ((r = m(/^\/sites\/([^/]+)\/wlans$/))) return { body: SITE_OWN_WLANS[r[1]] || [] };
  if (path === `/orgs/${ORG_ID}/clients/search`) {
    const hit = query.get("mac") === PHY_MAC;
    return { body: { results: hit ? [{ mac: PHY_MAC, site_id: PHY_SITE, last_seen: liveNow() - 20 }] : [], total: hit ? 1 : 0 } };
  }
  if (path === `/sites/${PHY_SITE}/stats/clients/${PHY_MAC}`) return { body: phyClient() };
  if (path === `/sites/${PHY_SITE}/clients/search`) return { body: { results: [phyClient()], total: 1 } };
  if (path === `/sites/${PHY_SITE}/clients/${PHY_MAC}/events`) return { body: { results: phyEvents() } };
  if (path === `/sites/${PHY_SITE}/clients/sessions/search`) {
    const rows = phySessions();
    return { body: { results: rows, total: rows.length } };
  }
  if ((r = m(new RegExp(`^/sites/${PHY_SITE}/insights/client/${PHY_MAC}/([^/]+)$`)))) {
    const body = phySeries(decodeURIComponent(r[1]));
    return body ? { body } : null;
  }
  if ((r = m(/^\/sites\/([^/]+)\/stats\/ports\/search$/))) {
    if (query.get("device_type") === "gateway") {
      const rows = GATEWAYS.filter((g) => g.site === r[1] && (!query.get("mac") || g.mac === query.get("mac"))).flatMap(gatewayPorts);
      return { body: { results: rows, total: rows.length } };
    }
    const rows = SWITCHES.filter((s) => s.site === r[1]).flatMap((sw) => switchStats(sw).ports.map((p) => ({ ...p, mac: sw.mac,
      ...(sw.site === VAN_SITE ? portCounters(sw, p) : {}),
      // HQ: a desk switch behind ge-0/0/3 tripped BPDU guard; Vancouver: a customer STP switch made ge-0/0/9 an alternate.
      ...(sw.mac === mac(0x112) && p.port_id === "ge-0/0/3" ? { stp_state: "blocking", stp_role: "disabled" } : {}),
      ...(sw.mac === mac(0x403) && p.port_id === "ge-0/0/2" ? { stp_state: "blocking", stp_role: "alternate", neighbor_system_name: "unknown-desk-switch" } : {}) })));
    return { body: { results: rows, total: rows.length } };
  }
  if ((r = m(/^\/sites\/([^/]+)\/devices$/))) return { body: SWITCHES.filter((s) => s.site === r[1]).map(siteDevice) };
  if ((r = m(/^\/sites\/([^/]+)\/devices\/([^/]+)\/config_cmd$/))) {
    const sw = SWITCHES.find((s) => s.id === r[2] || `00000000-0000-0000-1000-${s.mac}` === r[2]);
    return sw ? { body: { cli: configCmd(sw) } } : null;
  }
  if ((r = m(/^\/sites\/([^/]+)\/devices\/([^/]+)$/))) {
    const sw = SWITCHES.find((s) => s.id === r[2] || devId(s) === r[2]);
    return sw ? { body: siteDevice(sw) } : null;
  }
  if ((r = m(/^\/sites\/([^/]+)\/alarms\/search$/))) {
    const rows = (ALARMS[r[1]] || []).map((a) => ({ ...a, site_id: r[1] }));
    return { body: { results: rows, total: rows.length, limit: Number(query.get("limit")) || 100 } };
  }
  return null;
}

// ---- SSR Conductor --------------------------------------------------------------

const ROUTERS = [["rtr-hq", ["rtr-hq-a", "rtr-hq-b"]], ["rtr-ott", ["rtr-ott-a"]]];

function bgpText(router, phase) {
  const peers = router === "rtr-hq"
    ? [["192.0.2.1", 65010, phase === "post" ? "Active" : "48", phase === "post" ? "never" : "3d04h11m"],
       ["198.51.100.1", 65020, phase === "post" ? "52" : "51", "12d02h40m"]]
    : [["203.0.113.1", 65030, "17", "6d01h05m"]];
  return [
    `BGP router identifier 10.255.0.${router === "rtr-hq" ? 1 : 2}, local AS number 65001 vrf-id 0`,
    "BGP table version 1842",
    `RIB entries ${router === "rtr-hq" ? 211 : 64}, using 39 KiB of memory`,
    `Peers ${peers.length}, using 43 KiB of memory`,
    "",
    "Neighbor        V         AS   MsgRcvd   MsgSent   TblVer  InQ OutQ  Up/Down State/PfxRcd",
    ...peers.map(([ip, as, state, up]) =>
      `${ip.padEnd(15)} 4 ${String(as).padStart(10)} ${String(phase === "post" ? 9213 : 9180).padStart(9)} ${String(phase === "post" ? 9208 : 9175).padStart(9)} ${String(1842).padStart(8)} ${String(0).padStart(4)} ${String(0).padStart(4)} ${up.padStart(8)} ${state}`),
    "",
    `Total number of neighbors ${peers.length}`,
  ].join("\n");
}

/** Answer one Conductor request, given whether the post-check is running. */
export function conductor(method, path, phase) {
  if (method === "POST" && path === "/api/v1/login") return { body: { token: "demo-session" } };
  if (path.startsWith("/api/v1/asset")) {
    return { body: ROUTERS.flatMap(([routerName, nodes]) => nodes.map((nodeName) => ({ routerName, nodeName, status: "RUNNING" }))) };
  }
  let r = path.match(/^\/api\/v1\/router\/([^/]+)\/(.*)$/);
  if (!r) return null;
  const [, router, rest] = r;
  const nodeOf = rest.match(/^node\/([^/]+)\/(.*)$/);
  if (rest.startsWith("bgp")) return { body: bgpText(router, phase) };
  if (rest.startsWith("ospf")) {
    return { body: [{ neighborId: "10.255.0.9", priority: 1, state: "Full/DR", deadTime: "00:00:35", address: "10.255.9.2", interface: "wan1" }] };
  }
  if (rest.startsWith("alarm")) {
    return { body: phase === "post" && router === "rtr-hq"
      ? [{ id: "a-77", severity: "major", category: "peer", message: "BGP peer 192.0.2.1 down", node: "rtr-hq-a" }]
      : [] };
  }
  if (rest.startsWith("stats/aggregate-session")) {
    return { body: [{ node: `${router}-a`, value: phase === "post" ? 1311 : 1287 }] };
  }
  if (nodeOf) {
    const [, node, what] = nodeOf;
    if (what === "networkInterface") {
      return { body: [
        { name: "wan1", type: "external", address: "203.0.113.10/30", operationalStatus: "OPER_UP", mtu: 1500 },
        { name: "lan1", type: "internal", address: "10.10.0.1/24", operationalStatus: "OPER_UP", mtu: 1500 },
      ] };
    }
    if (what === "deviceInterface") {
      return { body: [
        { name: "wan1-dev", pciAddress: "0000:02:00.0", operationalStatus: "OPER_UP", speed: 1000 },
        { name: "lan1-dev", pciAddress: "0000:03:00.0", operationalStatus: "OPER_UP", speed: 1000 },
      ] };
    }
    if (what === "adjacency") {
      return { body: [{ peer: "dc-east", status: phase === "post" && node === "rtr-hq-a" ? "DOWN" : "UP", latency: 12, loss: 0 }] };
    }
    if (what === "status") return { body: { node, status: "RUNNING", role: "combo", uptime: 1209600 } };
    if (what === "version") return { body: { node, version: "6.2.5-5.r2", build: "demo" } };
  }
  return null;
}
