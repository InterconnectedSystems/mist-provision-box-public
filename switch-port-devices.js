// switch-port-devices.js — Switch Port Devices & VLAN Audit, a Mist Provision Box tool
// (read-only, stand-alone).
//
// One row per switch port at one site or every site: the MAC addresses learned on
// it, the LLDP neighbour, the IEEE vendor of every MAC, the port profile and the
// VLAN(s) it carries. Ports on the default profile or on VLAN 1 are flagged red.
//
// Vendors come from the IEEE registry file the user picks (oui.csv, required;
// mam.csv / oas.csv / Wireshark manuf also parse). It is read locally: no MAC
// leaves Mist. Mist's own "manufacture" field is shown beside it for comparison.
//
// Sources (all GET, nothing is changed in Mist):
//   /sites/{site}/wired_clients/search   MACs learned on switch ports over the look-back
//   /sites/{site}/stats/ports/search     port state, LLDP neighbour, running profile
//   /sites/{site}/stats/devices          switch names, models, VC members
//   /sites/{site}/devices?type=switch    device-level port_config / port_usages / networks
//   /sites/{site}/setting/derived        site + template port_usages, networks, switch rules
//   ctx.junosShow `show interfaces descriptions` (optional, admin token): the descriptions
//                                        actually on the switch, including ones set outside Mist

import {
  norm_mac, norm_port, first, harvestPortConfig, fpcFromPort, fmtSpeedDuplex, portStatus,
} from "../lib/switchports.js";
import { asList, junosJson } from "../lib/junos-shell.js";

export const IEEE_URL = "https://standards-oui.ieee.org/oui/oui.csv";

// ---- IEEE registry -------------------------------------------------------------------------

/** Split one CSV line, honouring double quotes ("" is a literal quote). */
export function csvLine(line) {
  const out = [];
  let cur = "";
  let q = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (q) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i += 1; }
      else if (ch === '"') q = false;
      else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ",") { out.push(cur); cur = ""; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}

const tidy = (s) => String(s ?? "").replace(/\s+/g, " ").trim();

/**
 * IEEE registry text -> Map(lowercase hex prefix -> vendor). Reads the IEEE CSV
 * files (oui.csv MA-L, mam.csv MA-M, oas.csv MA-S / IAB / CID), IEEE oui.txt
 * and Wireshark manuf. Prefixes are 6 (MA-L), 7 (MA-M) or 9 (MA-S) hex digits.
 */
export function parseOuiFile(text) {
  const table = new Map();
  const lines = String(text ?? "").replace(/^﻿/, "").split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    // IEEE CSV: Registry,Assignment,Organization Name,Organization Address
    if (/^(MA-[LMS]|IAB|CID|OUI36|OUI),/i.test(line)) {
      const [, assign, org] = csvLine(line);
      const hex = String(assign || "").toLowerCase().replace(/[^0-9a-f]/g, "");
      if ([6, 7, 9].includes(hex.length) && tidy(org)) table.set(hex, tidy(org));
      continue;
    }
    // IEEE oui.txt: "00-22-72   (hex)		American Micro-Fuel Device Corp."
    let m = /^([0-9a-f]{2}-[0-9a-f]{2}-[0-9a-f]{2})\s+\(hex\)\s+(.+)$/i.exec(line);
    if (m) {
      table.set(m[1].toLowerCase().replace(/-/g, ""), tidy(m[2]));
      continue;
    }
    // Wireshark manuf: "00:00:0C<TAB>Cisco<TAB>Cisco Systems, Inc" or "00:1B:C5:00:00/36 ..."
    m = /^([0-9a-f]{2}(?:[:\-.][0-9a-f]{2}){2,5})(?:\/(\d+))?\s+(\S[^\t]*?)(?:\t+(.+))?$/i.exec(line);
    if (m) {
      const hex = m[1].toLowerCase().replace(/[^0-9a-f]/g, "");
      const bits = m[2] ? Number(m[2]) : 24;
      const len = Math.ceil(bits / 4);
      if ([6, 7, 9].includes(len) && hex.length >= len) table.set(hex.slice(0, len), tidy(m[4] || m[3]));
    }
  }
  return table;
}

/** The vendor of a MAC from the IEEE table, longest prefix first. */
export function vendorOf(mac, table) {
  const m = norm_mac(mac);
  if (m.length !== 12) return "";
  const firstOctet = parseInt(m.slice(0, 2), 16);
  for (const len of [9, 7, 6]) {
    const v = table.get(m.slice(0, len));
    if (!v) continue;
    if (len === 6 && /^IEEE Registration Authority/i.test(v)) {
      return `${v} (sub-assigned block; load mam.csv / oas.csv for the exact vendor)`;
    }
    return v;
  }
  if (firstOctet & 0x01) return "Multicast MAC";
  if (firstOctet & 0x02) return "Random / private MAC";
  return "Not in IEEE registry";
}

// ---- Shared helpers (copied from oui-device-finder.js; a stand-alone tool cannot import another) ----

export const fmtHex = (h) => String(h || "").match(/.{1,2}/g)?.join(":") || "";
const arr = (v) => (Array.isArray(v) ? v : v === null || v === undefined || v === "" ? [] : [v]);
const uniq = (a) => [...new Set(a.map((x) => String(x)).filter(Boolean))];
const num = (v) => (v === null || v === undefined || v === "" || Number.isNaN(Number(v)) ? null : Number(v));

/** (switch MAC, port) pairs a wired client was seen on; `latest` marks the current one. */
export function clientPortPairs(c) {
  const devs = arr(c?.device_mac).map(norm_mac).filter(Boolean);
  const ports = arr(c?.port_id).map(norm_port).filter(Boolean);
  const lastDev = norm_mac(first(c || {}, ["last_device_mac"]));
  const lastPort = norm_port(first(c || {}, ["last_port_id"]));
  let pairs;
  if (devs.length && devs.length === ports.length) pairs = devs.map((d, i) => [d, ports[i]]);
  else if (lastDev && lastPort) pairs = [[lastDev, lastPort]];
  else pairs = devs.flatMap((d) => ports.map((p) => [d, p]));
  if (lastDev && lastPort && !pairs.some(([d, p]) => d === lastDev && p === lastPort)) {
    pairs.push([lastDev, lastPort]);
  }
  const seen = new Set();
  const out = [];
  for (const [switchMac, port] of pairs) {
    const k = `${switchMac}|${port}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ switchMac, port, latest: pairs.length === 1 || (switchMac === lastDev && port === lastPort) });
  }
  return out;
}

/** ge-0/0/9 before ge-0/0/10; named interfaces after numbered ones. */
export function comparePorts(a, b) {
  const k = (p) => /^([a-z]+)-(\d+)\/(\d+)\/(\d+)(?::(\d+))?$/i.exec(String(p));
  const ka = k(a);
  const kb = k(b);
  if (ka && kb) {
    for (const i of [2, 3, 4]) if (Number(ka[i]) !== Number(kb[i])) return Number(ka[i]) - Number(kb[i]);
    if ((ka[5] ?? "") !== (kb[5] ?? "")) return Number(ka[5] ?? -1) - Number(kb[5] ?? -1);
    return ka[1].localeCompare(kb[1]);
  }
  if (ka || kb) return ka ? -1 : 1;
  return String(a).localeCompare(String(b), undefined, { numeric: true });
}

const sliceMatch = (value, from, to, want) => {
  let v = String(value ?? "");
  if (from !== undefined) v = v.slice(Number(from), Number(to));
  return v.toLowerCase() === String(want ?? "").toLowerCase();
};
const MATCH_KEY = /^match_(name|model|role)(?:\[(\d+):(\d+)\])?$/;

export function ruleMatches(rule, dev) {
  if (!rule || typeof rule !== "object") return false;
  const field = { name: dev.name, model: dev.model, role: dev.role };
  let tested = false;
  for (const [k, v] of Object.entries(rule)) {
    const m = MATCH_KEY.exec(k);
    if (!m) continue;
    tested = true;
    if (!sliceMatch(field[m[1]], m[2], m[3], v)) return false;
  }
  const old = MATCH_KEY.exec(String(rule.match_type || ""));
  if (old) {
    tested = true;
    if (!sliceMatch(field[old[1]], old[2], old[3], rule.match_value)) return false;
  }
  return tested;
}

export function matchingRule(derived, dev) {
  const sm = derived?.switch_matching;
  if (!sm || sm.enable === false || !Array.isArray(sm.rules)) return null;
  return sm.rules.find((r) => ruleMatches(r, dev)) || null;
}

/** Index one site's switches: every MAC (switch, VC, member) -> the switch record. */
export function indexSiteSwitches(devStats, devConfigs) {
  const byMac = new Map();
  const cfgByMac = new Map();
  for (const c of devConfigs || []) {
    const m = norm_mac(c?.mac);
    if (m) cfgByMac.set(m, c);
  }
  const switches = [];
  for (const st of devStats || []) {
    const mac = norm_mac(st?.mac);
    if (!mac) continue;
    const cfg = cfgByMac.get(mac) || {};
    const members = new Map();
    for (const mod of st.module_stat || []) {
      if (!mod || typeof mod !== "object") continue;
      const fpc = num(mod.fpc_idx ?? mod._idx ?? mod.idx ?? mod.fpc);
      if (fpc !== null) {
        members.set(fpc, { fpc, mac: norm_mac(mod.mac), model: mod.model || "", role: mod.vc_role || "" });
      }
    }
    const sw = {
      mac, id: st.id || cfg.id || "", name: st.name || cfg.name || st.hostname || mac,
      model: st.model || cfg.model || "", role: cfg.role || st.role || "", cfg, members,
      vc: members.size > 1 || Boolean(st.vc_mac && norm_mac(st.vc_mac) !== mac),
    };
    switches.push(sw);
    byMac.set(mac, sw);
    if (norm_mac(st.vc_mac)) byMac.set(norm_mac(st.vc_mac), sw);
    for (const m of members.values()) if (m.mac && !byMac.has(m.mac)) byMac.set(m.mac, sw);
    for (const m of arr(cfg.virtual_chassis?.members)) {
      const mm = norm_mac(m?.mac);
      if (mm && !byMac.has(mm)) byMac.set(mm, sw);
    }
  }
  for (const [mac, cfg] of cfgByMac) {
    if (byMac.has(mac)) continue;
    const sw = { mac, id: cfg.id || "", name: cfg.name || mac, model: cfg.model || "", role: cfg.role || "",
      cfg, members: new Map(), vc: false };
    switches.push(sw);
    byMac.set(mac, sw);
  }
  return { switches, byMac };
}

/**
 * Port config per switch: device-level entries over the matching rule's.
 * key `${switchMac}|${port}` -> { ...record, source }. Also the merged
 * port_usages and networks per switch.
 */
export function sitePortConfigs(switches, derived) {
  const out = new Map();
  const usages = new Map();
  const networks = new Map();
  for (const sw of switches) {
    const merged = { ...(derived?.port_usages || {}), ...(sw.cfg?.port_usages || {}) };
    usages.set(sw.mac, merged);
    networks.set(sw.mac, { ...(derived?.networks || {}), ...(sw.cfg?.networks || {}) });
    const rule = matchingRule(derived, { name: sw.cfg?.name || sw.name, model: sw.cfg?.model || sw.model,
      role: sw.cfg?.role || sw.role });
    const ruleMap = new Map();
    if (rule?.port_config) harvestPortConfig({ port_config: rule.port_config, port_usages: merged }, sw.mac, ruleMap);
    for (const [k, v] of ruleMap) out.set(k, { ...v, source: `rule: ${rule.name || "switch rule"}` });
    const devMap = new Map();
    if (sw.cfg?.port_config) harvestPortConfig({ port_config: sw.cfg.port_config, port_usages: merged }, sw.mac, devMap);
    for (const [k, v] of devMap) out.set(k, { ...v, source: "device" });
  }
  return { configs: out, usages, networks };
}

// ---- Profiles and VLANs --------------------------------------------------------------------

/** Mist's built-in "default" profile: access on the default network (VLAN 1). */
const BUILTIN_DEFAULT = { mode: "access", port_network: "default" };

/** VLAN id of a network name: device/site networks, "default" = 1, a bare number = itself. */
export function vlanIdOf(name, networks) {
  const n = String(name ?? "").trim();
  if (!n) return "";
  const net = networks?.[n];
  if (net && net.vlan_id !== undefined && net.vlan_id !== null && net.vlan_id !== "") return String(net.vlan_id);
  if (n.toLowerCase() === "default") return "1";
  if (/^\d+$/.test(n)) return n;
  return "";
}

const withId = (name, networks) => {
  const id = vlanIdOf(name, networks);
  return id && id !== name ? `${name} (${id})` : name;
};

/** What a profile sets, resolved to VLAN ids. */
export function profileVlans(profile, def, cfg, networks) {
  const d = def && typeof def === "object" ? def
    : String(profile).toLowerCase() === "default" ? BUILTIN_DEFAULT : {};
  const mode = d.mode || cfg?.mode || "";
  const native = d.port_network || cfg?.port_network || "";
  const names = Array.isArray(d.networks) ? d.networks.map(String)
    : d.networks ? String(d.networks).split(",").map((s) => s.trim()).filter(Boolean)
      : cfg?.networks ? String(cfg.networks).split(",").map((s) => s.trim()).filter(Boolean) : [];
  const voip = d.voip_network || "";
  const allIds = names.map((n) => vlanIdOf(n, networks));
  return {
    mode,
    native,
    nativeId: vlanIdOf(native, networks),
    allowed: d.all_networks ? "all" : names.map((n) => withId(n, networks)).join(", "),
    voip: voip ? withId(voip, networks) : "",
    vlan1Allowed: d.all_networks === true || allIds.includes("1"),
    auth: d.port_auth || cfg?.port_auth || "",
  };
}

/** Is the port on the default profile or VLAN 1? Returns the reasons ([] = no). */
export function defaultReasons({ profile, profileImplicit, nativeId, native }) {
  const why = [];
  if (String(profile).toLowerCase() === "default") {
    why.push(profileImplicit ? "no profile set (falls back to default)" : "default profile");
  }
  if (nativeId === "1") why.push(String(native).toLowerCase() === "default" ? "default network (VLAN 1)" : `native VLAN 1 (${native})`);
  else if (String(native).toLowerCase() === "default") why.push("default network");
  return why;
}

// ---- Port descriptions from the switch -----------------------------------------------------

const collect = (v, key, out = []) => {
  if (Array.isArray(v)) v.forEach((x) => collect(x, key, out));
  else if (v && typeof v === "object") {
    for (const [k, x] of Object.entries(v)) { if (k === key) out.push(...asList(x)); else collect(x, key, out); }
  }
  return out;
};

/** `show interfaces descriptions` JSON -> Map(port -> description), physical interfaces only. */
export function parseDescriptions(raw) {
  const tree = raw && typeof raw === "object" && Object.values(raw).some(Array.isArray) ? junosJson(raw) : raw;
  const map = new Map();
  for (const pi of collect(tree, "physical-interface")) {
    const name = norm_port(String(pi?.name ?? "").trim());
    const desc = String(pi?.description ?? "").trim();
    if (name && desc) map.set(name, desc);
  }
  return map;
}

/** "xe-0/0" for xe-0/0/12 (type, FPC, PIC); "" for anything else. */
export const portGroup = (port) => /^([a-z]+-\d+\/\d+)\/\d+/.exec(norm_port(port))?.[1] || "";

/** For a switch with no port stats: QFX / EX4650 / EX92xx have no copper mge- or ge- ports. */
export function portFitsModel(port, model) {
  const m = String(model || "").toUpperCase();
  if (/^(QFX|EX4650|EX92)/.test(m) && /^mge-/.test(norm_port(port))) return false;
  return true;
}

// ---- Rows ----------------------------------------------------------------------------------

const PHYSICAL = /^([a-z]+-\d+\/\d+\/\d+(:\d+)?|ae\d+)$/;

export const PORT_COLUMNS = [
  { header: "Site", key: "site", width: 18 },
  { header: "Switch", key: "switch", width: 20 },
  { header: "Model", key: "model", width: 12 },
  { header: "VC Member", key: "member", width: 10 },
  { header: "Port", key: "port", width: 12 },
  { header: "Description", key: "desc", width: 26, wrap: true },
  { header: "Description From", key: "descFrom", width: 12 },
  { header: "Status", key: "status", width: 9 },
  { header: "Speed/Duplex", key: "speed", width: 10 },
  { header: "Port Profile", key: "profile", width: 16 },
  { header: "Profile From", key: "profileFrom", width: 16 },
  { header: "Mode", key: "mode", width: 8 },
  { header: "Native Network", key: "native", width: 14 },
  { header: "Native VLAN ID", key: "nativeId", width: 8 },
  { header: "Allowed Networks (VLAN)", key: "allowed", width: 26, wrap: true },
  { header: "Voice VLAN", key: "voip", width: 12 },
  { header: "Default / VLAN 1", key: "flag", width: 9 },
  { header: "Why Flagged", key: "why", width: 26, wrap: true },
  { header: "Connected MACs", key: "macCount", width: 8 },
  { header: "MACs (Vendor)", key: "macs", width: 44, wrap: true },
  { header: "Client IPs", key: "ips", width: 16, wrap: true },
  { header: "Client VLANs", key: "vlans", width: 9 },
  { header: "LLDP Neighbor", key: "lldpName", width: 20 },
  { header: "LLDP Port", key: "lldpPort", width: 14 },
  { header: "LLDP MAC", key: "lldpMac", width: 18 },
  { header: "LLDP Vendor", key: "lldpVendor", width: 24 },
  { header: "Note", key: "note", width: 30, wrap: true },
];

export const DEVICE_COLUMNS = [
  { header: "Site", key: "site", width: 18 },
  { header: "Switch", key: "switch", width: 20 },
  { header: "Port", key: "port", width: 12 },
  { header: "MAC", key: "mac", width: 18 },
  { header: "OUI", key: "oui", width: 10 },
  { header: "IEEE Vendor", key: "vendor", width: 28 },
  { header: "Mist Manufacturer", key: "mistMaker", width: 18 },
  { header: "Source", key: "source", width: 14 },
  { header: "Hostname", key: "hostname", width: 20 },
  { header: "IP", key: "ip", width: 16 },
  { header: "Client VLAN", key: "vlan", width: 9 },
  { header: "Last Seen", key: "lastSeen", width: 19 },
  { header: "Latest Port", key: "latest", width: 8 },
  { header: "Port Profile", key: "profile", width: 16 },
  { header: "Native VLAN ID", key: "nativeId", width: 8 },
  { header: "Default / VLAN 1", key: "flag", width: 9 },
];

/** One site's port rows and device rows. */
export function buildSiteRows({ siteName, clients, ports, devStats, devConfigs, derived, ouiTable, cliDesc = new Map(),
  fmtTime = (t) => (t ? new Date(Number(t) * 1000).toISOString().replace("T", " ").slice(0, 19) : "") }) {
  // Switches only: a record that says it is a gateway / AP is dropped, and every
  // port, client and LLDP row must belong to a MAC of a known switch.
  const isSwitch = (d) => !d?.type || String(d.type).toLowerCase() === "switch";
  const { switches, byMac } = indexSiteSwitches((devStats || []).filter(isSwitch), (devConfigs || []).filter(isSwitch));
  const { configs, usages, networks } = sitePortConfigs(switches, derived);
  const canon = (mac) => byMac.get(norm_mac(mac))?.mac || "";

  // Port keys: every physical port in stats, plus device-level config ports
  // (rule ranges can overshoot a smaller model, so rule-only ports are left out).
  const statByKey = new Map();
  for (const p of ports || []) {
    const port = norm_port(p?.port_id);
    if (!PHYSICAL.test(port)) continue;
    if (p?.device_type && String(p.device_type).toLowerCase() !== "switch") continue;
    const sw = canon(p?.mac || p?.device_mac);
    if (!sw) continue;
    const k = `${sw}|${port}`;
    statByKey.set(k, { ...(statByKey.get(k) || {}), ...p });
  }
  const keys = new Set(statByKey.keys());
  // A port named only in Mist config is listed only when the switch really has
  // that kind of port in that slot (type-fpc/pic seen in its stats or CLI), so a
  // config written for another model (mge- on a QFX) adds no phantom ports.
  const seenGroups = new Map(); // switch mac -> Set("xe-0/0")
  const addSeen = (swMac, port) => {
    const g = portGroup(port);
    if (!g) return;
    if (!seenGroups.has(swMac)) seenGroups.set(swMac, new Set());
    seenGroups.get(swMac).add(g);
  };
  for (const k of statByKey.keys()) addSeen(k.slice(0, k.indexOf("|")), k.slice(k.indexOf("|") + 1));
  for (const [swMac, map] of cliDesc) for (const port of map.keys()) addSeen(swMac, port);
  for (const [k, v] of configs) {
    const swMac = k.slice(0, k.indexOf("|"));
    const port = k.slice(k.indexOf("|") + 1);
    if (v.source !== "device" || !PHYSICAL.test(port)) continue;
    const seen = seenGroups.get(swMac);
    const sw = byMac.get(swMac);
    if (seen ? !seen.has(portGroup(port)) && !/^ae\d+$/.test(port) : !portFitsModel(port, sw?.model)) continue;
    keys.add(k);
  }

  // Learned MACs per port.
  const macsOnPort = new Map(); // key -> Map(mac -> {client, latest})
  for (const c of clients || []) {
    const mac = norm_mac(c?.mac);
    if (mac.length !== 12) continue;
    for (const pr of clientPortPairs(c)) {
      const sw = canon(pr.switchMac);
      if (!sw) continue; // learned on a gateway or an unknown device
      const key = `${sw}|${pr.port}`;
      if (!macsOnPort.has(key)) macsOnPort.set(key, new Map());
      macsOnPort.get(key).set(mac, { client: c, latest: pr.latest });
      keys.add(key);
    }
  }

  const portRows = [];
  const deviceRows = [];
  for (const key of keys) {
    const swMac = key.slice(0, key.indexOf("|"));
    const port = key.slice(key.indexOf("|") + 1);
    const sw = byMac.get(swMac);
    if (!sw) continue;
    const fpc = fpcFromPort(port);
    const member = fpc !== null ? sw.members.get(fpc) : null;
    const p = statByKey.get(key) || {};
    const cfg = configs.get(`${sw.mac}|${port}`) || {};
    const nets = networks.get(sw.mac) || derived?.networks || {};
    const descOptions = [
      [cliDesc.get(sw.mac)?.get(port), "switch CLI"],
      [first(p, ["port_desc", "description", "desc", "if_descr", "if_alias"]), "port stats"],
      [cfg.description, cfg.source ? `config (${cfg.source})` : "config"],
    ];
    const [desc, descFrom] = descOptions.find(([d]) => d) || ["", ""];

    const running = first(p, ["port_usage", "usage"]);
    let profile = running || cfg.usage || "";
    let profileFrom = running ? (cfg.usage === running ? cfg.source : "port stats") : (cfg.usage ? cfg.source : "");
    const profileImplicit = !profile;
    if (profileImplicit) { profile = "default"; profileFrom = "none (implicit)"; }
    const def = usages.get(sw.mac)?.[profile];
    const v = profileVlans(profile, def, cfg, nets);
    const why = defaultReasons({ profile, profileImplicit, nativeId: v.nativeId, native: v.native });
    const flagged = why.length > 0;

    const up = p.up === undefined ? null : p.up;
    const disabled = p.disabled ?? cfg.disabled;
    const learned = macsOnPort.get(key) || new Map();
    const macList = [...learned.keys()].sort();
    const lldpMac = norm_mac(p.neighbor_mac);
    const lldpVendor = lldpMac.length === 12 ? vendorOf(lldpMac, ouiTable) : "";

    const notes = [];
    if (v.vlan1Allowed && !flagged) notes.push("VLAN 1 is allowed on this trunk");
    if (disabled === true && macList.length) notes.push("port disabled; MACs are from the look-back");
    else if (up === false && macList.length) notes.push("port down now; MACs are from the look-back");
    if (!Object.keys(p).length) notes.push("no port stats (configured or learned only)");
    if (profile && !def && profile.toLowerCase() !== "default") notes.push(`profile "${profile}" not found in port_usages`);

    const base = {
      site: siteName, switch: sw.name, model: member?.model || sw.model,
      member: sw.vc && fpc !== null ? `FPC ${fpc}${member?.role ? ` (${member.role})` : ""}` : "",
      port,
    };
    const clientIps = [];
    const clientVlans = [];
    for (const mac of macList) {
      const { client: c, latest } = learned.get(mac);
      const ip = uniq([...arr(c.last_ip), ...arr(c.ip)]);
      const vl = uniq([...arr(c.last_vlan), ...arr(c.vlan)]);
      clientIps.push(...ip);
      clientVlans.push(...vl);
      deviceRows.push({
        site: siteName, switch: sw.name, port, mac: fmtHex(mac), oui: fmtHex(mac.slice(0, 6)),
        vendor: vendorOf(mac, ouiTable),
        mistMaker: first(c, ["manufacture", "manufacturer", "vendor"]) || "",
        source: mac === lldpMac ? "Wired client + LLDP" : "Wired client",
        hostname: uniq([...arr(c.hostname), ...arr(c.last_hostname), ...arr(c.dhcp_hostname)]).join(", "),
        ip: ip.join(", "), vlan: vl.join(", "),
        lastSeen: fmtTime(first(c, ["timestamp", "last_seen"], null)),
        latest: latest ? "yes" : "no",
        profile, nativeId: v.nativeId, flag: flagged ? "yes" : "",
        __style: flagged ? "red" : undefined,
      });
    }
    if (lldpMac.length === 12 && !learned.has(lldpMac)) {
      deviceRows.push({
        site: siteName, switch: sw.name, port, mac: fmtHex(lldpMac), oui: fmtHex(lldpMac.slice(0, 6)),
        vendor: lldpVendor, mistMaker: "", source: "LLDP",
        hostname: first(p, ["neighbor_system_name"]) || "", ip: "", vlan: "", lastSeen: "", latest: "yes",
        profile, nativeId: v.nativeId, flag: flagged ? "yes" : "",
        __style: flagged ? "red" : "blue",
      });
    }

    portRows.push({
      ...base,
      desc, descFrom,
      status: portStatus(up, disabled),
      speed: fmtSpeedDuplex(p.speed, p.full_duplex, p.duplex),
      profile, profileFrom,
      mode: v.mode, native: v.native, nativeId: v.nativeId, allowed: v.allowed, voip: v.voip,
      flag: flagged ? "yes" : "no",
      why: why.join("; "),
      macCount: macList.length,
      macs: macList.map((m) => `${fmtHex(m)} (${vendorOf(m, ouiTable)})`).join("\n"),
      ips: uniq(clientIps).join(", "),
      vlans: uniq(clientVlans).join(", "),
      lldpName: first(p, ["neighbor_system_name"]) || "",
      lldpPort: first(p, ["neighbor_port_desc", "neighbor_port_id"]) || "",
      lldpMac: lldpMac ? fmtHex(lldpMac) : "",
      lldpVendor,
      note: notes.join("; "),
      __flagged: flagged,
      __style: flagged ? "red" : macList.length > 1 ? "yellow" : undefined,
    });
  }
  const order = (a, b) => a.switch.localeCompare(b.switch) || comparePorts(a.port, b.port);
  portRows.sort(order);
  deviceRows.sort((a, b) => order(a, b) || a.mac.localeCompare(b.mac));
  return { portRows, deviceRows, switchCount: switches.length };
}

/** Vendor -> distinct MACs and ports. */
export function vendorRows(deviceRows) {
  const m = new Map();
  for (const r of deviceRows) {
    const e = m.get(r.vendor) || { vendor: r.vendor, macs: new Set(), ports: new Set(), flagged: new Set() };
    e.macs.add(r.mac);
    e.ports.add(`${r.site}|${r.switch}|${r.port}`);
    if (r.flag === "yes") e.flagged.add(`${r.site}|${r.switch}|${r.port}`);
    m.set(r.vendor, e);
  }
  return [...m.values()]
    .map((e) => ({ vendor: e.vendor, macs: e.macs.size, ports: e.ports.size, flagged: e.flagged.size }))
    .sort((a, b) => b.macs - a.macs || a.vendor.localeCompare(b.vendor));
}

// ---- The tool ------------------------------------------------------------------------------

const DURATION_S = { "1h": 3600, "1d": 86400, "7d": 604800 };

export default {
  id: "switch-port-devices",
  name: "Switch Port Devices & VLAN Audit",
  description: "Read-only. Every switch port at one site or every site, with its description, the MACs learned "
    + "on it, its LLDP neighbour, the IEEE vendor of each MAC, and its port profile and VLANs. Ports on the default profile "
    + "or VLAN 1 are flagged red. Needs the IEEE oui.csv file.",
  tag: "Mist API",
  needs: { mistToken: true, org: true },
  scope: "site",
  params: [
    { id: "ouiFile", label: "IEEE OUI registry file (oui.csv), required", type: "file", full: true,
      hint: `Download it from ${IEEE_URL} and pick it here. The file is read locally; no MAC leaves Mist. `
        + "mam.csv, oas.csv or Wireshark's manuf file also work." },
    { id: "duration", label: "Look back for learned MACs", type: "select", default: "1d",
      options: [
        { value: "1h", label: "Last hour" },
        { value: "1d", label: "Last day" },
        { value: "7d", label: "Last 7 days" },
      ],
      hint: "How far back Mist's wired client list goes. A longer window also shows devices since unplugged." },
    { id: "cliDesc", label: "Read port descriptions from each switch (CLI)", type: "checkbox", default: true,
      hint: "Runs the read-only `show interfaces descriptions` on every connected switch, so descriptions set "
        + "outside Mist show too. Needs an admin token; otherwise Mist's own description is used." },
    { id: "onlyDefault", label: "Only list ports on the default profile or VLAN 1", type: "checkbox", default: false },
  ],

  async run(ctx) {
    const { log, params } = ctx;
    const file = params.ouiFile;
    if (!file) throw new Error(`Pick the IEEE oui.csv file (download it from ${IEEE_URL}).`);
    const ouiTable = parseOuiFile(await file.text());
    if (!ouiTable.size) {
      throw new Error(`${file.name || "The file"} has no OUI entries. Pick the IEEE oui.csv (download it from ${IEEE_URL}).`);
    }
    log(`IEEE registry: ${ouiTable.size} prefix(es) from ${file.name || "file"}`, "info");
    const duration = DURATION_S[params.duration] ? params.duration : "1d";
    const onlyDefault = params.onlyDefault === true;
    const useCli = params.cliDesc !== false;
    let cliRead = 0;
    let cliFailed = 0;
    let cliDenied = false;
    const readDescriptions = async (siteId, siteName, devStats) => {
      const out = new Map();
      if (!useCli || cliDenied) return out;
      const live = devStats.filter((d) => (!d.type || d.type === "switch") && norm_mac(d.mac)
        && (!d.status || d.status === "connected"));
      await ctx.pool(2, live.map((d) => async () => {
        if (cliDenied || ctx.signal?.aborted) return;
        try {
          const map = parseDescriptions(await ctx.junosShow(siteId, d.id || d.mac, "show interfaces descriptions"));
          out.set(norm_mac(d.mac), map);
          cliRead += 1;
        } catch (e) {
          if (/403|admin/i.test(e.message)) {
            if (!cliDenied) log(`Switch CLI not allowed for this token (${e.message}); using Mist's descriptions`, "info");
            cliDenied = true;
          } else {
            cliFailed += 1;
            log(`${siteName} / ${d.name || d.mac}: CLI descriptions failed (${e.message}); using Mist's`, "err");
          }
        }
      }));
      return out;
    };

    const scope = await ctx.targetSites();
    log(`Scope: ${scope.label}`, "info");
    const sites = scope.sites;
    const failed = [];
    let ports = [];
    let devices = [];
    let switchCount = 0;
    let done = 0;
    ctx.progress(0, sites.length, "Sites");

    const wiredClients = async (siteId) => {
      try {
        return await ctx.searchAll(`/sites/${siteId}/wired_clients/search`, { duration, limit: 1000 });
      } catch (e) {
        if (!/400/.test(e.message) || duration === "1h") throw e;
        const end = Math.trunc(Date.now() / 1000);
        return ctx.searchAll(`/sites/${siteId}/wired_clients/search`,
          { start: end - DURATION_S[duration], end, limit: 1000 });
      }
    };

    await ctx.pool(ctx.POOL_LIMIT, sites.map((site) => async () => {
      if (ctx.signal?.aborted) return;
      const name = site.name || site.id;
      try {
        const [clients, portStats, devStats, devConfigs, derived] = await Promise.all([
          wiredClients(site.id).catch((e) => { log(`${name}: wired clients unavailable (${e.message})`, "err"); return []; }),
          ctx.searchAll(`/sites/${site.id}/stats/ports/search`, { device_type: "switch", limit: 1000 })
            .catch((e) => { log(`${name}: port stats unavailable (${e.message})`, "err"); return []; }),
          ctx.getAll(`/sites/${site.id}/stats/devices`, { type: "switch" })
            .catch((e) => { log(`${name}: switch stats unavailable (${e.message})`, "err"); return []; }),
          ctx.getAll(`/sites/${site.id}/devices`, { type: "switch" })
            .catch((e) => { log(`${name}: switch config unavailable (${e.message})`, "err"); return []; }),
          ctx.mistGet(`/sites/${site.id}/setting/derived`)
            .catch((e) => { log(`${name}: site settings unavailable (${e.message}); inherited profiles limited`, "info"); return {}; }),
        ]);
        if (!devStats.length && !devConfigs.length) {
          log(`${name}: no switches`, "info");
        } else {
          const cliDesc = await readDescriptions(site.id, name, devStats);
          const r = buildSiteRows({ siteName: name, clients, ports: portStats, devStats, devConfigs,
            derived: derived || {}, ouiTable, cliDesc, fmtTime: ctx.fmtTime });
          ports.push(...r.portRows);
          devices.push(...r.deviceRows);
          switchCount += r.switchCount;
          const flagged = r.portRows.filter((x) => x.__flagged).length;
          log(`${name}: ${r.portRows.length} port(s) on ${r.switchCount} switch(es), ${flagged} on default / VLAN 1`,
            flagged ? "err" : "ok");
        }
      } catch (e) {
        failed.push({ site: name, error: e.message });
        log(`${name}: ${e.message}`, "err");
      }
      ctx.progress(++done, sites.length, name);
    }));
    if (ctx.signal?.aborted) throw new Error("Cancelled.");

    const allPorts = ports.length;
    const flaggedCount = ports.filter((r) => r.__flagged).length;
    if (onlyDefault) {
      ports = ports.filter((r) => r.__flagged);
      devices = devices.filter((r) => r.flag === "yes");
    }
    const order = (a, b) => a.site.localeCompare(b.site) || a.switch.localeCompare(b.switch) || comparePorts(a.port, b.port);
    ports.sort(order);
    devices.sort((a, b) => order(a, b) || a.mac.localeCompare(b.mac));
    const vRows = vendorRows(devices);
    const distinctMacs = new Set(devices.map((d) => d.mac)).size;

    const vendorColumns = [
      { header: "IEEE Vendor", key: "vendor", width: 40 },
      { header: "MACs", key: "macs", width: 8 },
      { header: "Ports", key: "ports", width: 8 },
      { header: "Ports on Default / VLAN 1", key: "flagged", width: 12 },
    ];
    const sumColumns = [{ header: "Item", key: "k", width: 30 }, { header: "Value", key: "v", width: 70, wrap: true }];
    const sum = [
      { k: "Org", v: ctx.orgName || "" },
      { k: "Scope", v: scope.label },
      { k: "Look back", v: duration },
      { k: "IEEE registry file", v: `${file.name || ""} (${ouiTable.size} prefixes)` },
      { k: "Sites searched", v: sites.length },
      { k: "Switches", v: switchCount },
      { k: "Ports", v: allPorts },
      { k: "Ports on default profile / VLAN 1", v: flaggedCount, __style: flaggedCount ? "red" : "green" },
      { k: "Port descriptions", v: !useCli ? "from Mist only"
        : cliDenied ? "from Mist only (token may not open the switch CLI)"
          : `switch CLI on ${cliRead} switch(es)${cliFailed ? `, failed on ${cliFailed}` : ""}; Mist elsewhere` },
      { k: "Listed", v: onlyDefault ? "flagged ports only" : "every port" },
      { k: "Distinct MACs (learned + LLDP)", v: distinctMacs },
      { k: "Ports with more than one MAC", v: ports.filter((r) => r.macCount > 1).length },
      { k: "Flag rule", v: "Red when the port runs the default profile, has no profile (Mist falls back to default), "
        + "or its native / access network is VLAN 1." },
      { k: "Row colours", v: "red: default profile or VLAN 1; yellow: more than one MAC on the port; blue (Devices): LLDP only" },
      ...failed.map((f) => ({ k: `Failed: ${f.site}`, v: f.error, __style: "red" })),
    ];

    const summary = `${flaggedCount} of ${allPorts} port(s) on the default profile / VLAN 1 across ${switchCount} switch(es)`
      + (failed.length ? `; ${failed.length} site(s) failed` : "");
    log(summary, flaggedCount || failed.length ? "err" : "ok");
    const preview = [...ports].sort((a, b) => Number(b.__flagged) - Number(a.__flagged));
    return {
      summary,
      filename: ctx.stampedName("mist_port_devices_vlans", scope.fileLabel, "xlsx"),
      sheets: [
        ctx.xlsx.sheet("Ports", PORT_COLUMNS, ports),
        ctx.xlsx.sheet("Devices", DEVICE_COLUMNS, devices),
        ctx.xlsx.sheet("Vendors", vendorColumns, vRows),
        ctx.xlsx.sheet("Summary", sumColumns, sum, { autofilter: false }),
      ],
      preview: { title: "Switch ports (default / VLAN 1 first)", columns: PORT_COLUMNS, rows: preview },
    };
  },
};
