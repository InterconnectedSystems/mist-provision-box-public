// Disable / Enable Ports by OUI - a Mist Provision Box tool. MAKES CHANGES.
//
// Two workflows, picked in step 1:
//   Disable  ports where the OUI devices are connected -> Mist's "disabled" profile
//   Enable   ports where the OUI devices were seen that are now on "disabled" ->
//            a profile you pick per port: one defined on the switch, the site or
//            the network template, Mist's built-in "default", or "inherit"
//            (the device-level entry is removed so the site / template rule
//            applies again). The look-back defaults to 7 days, because a
//            disabled port learns no MACs.
//
// Install it through Manage tools -> Install. It needs a write-capable (admin)
// token: it PUTs the device port_config. It walks through six steps:
//
//   1. Site & OUI   one site, one or more OUIs (or full MACs), the look-back
//   2. Find         every wired device whose MAC starts with the OUI (and, if
//                   ticked, every LLDP neighbour MAC), the switch and port it
//                   is on, and whether the port may be disabled. STRICT rules:
//                   a port is offered only when it is the device's LATEST
//                   port, no other (non-OUI) MAC is seen on it, it is not an
//                   uplink or a link to another Mist switch, it is a physical
//                   port, and it is not a LAG (LACP) member or an EVPN fabric
//                   port. LAG / EVPN are found from Mist only: device and
//                   site/template port_config (aggregated, ae_idx, esilag,
//                   evpn/fabric usages) and port stats (port_parent aeN).
//   3. Pre-change   inventory of every port on the affected switches
//                   -> PRE_CHANGE .xlsx
//   4. Review       tick the ports, then "Build API calls": every call the
//                   tool will make is printed (method, URL, full JSON body)
//                   and saved -> PLAN .xlsx. Nothing is sent until you
//                   approve. Each switch / VC gets one PUT that adds ONE
//                   device-level port_config entry with usage "disabled"
//                   (Mist's built-in disabled profile); a port with its own
//                   description keeps a separate entry. Just before each PUT
//                   the device is read again; if its port_config changed
//                   since the plan was built, that PUT is NOT sent.
//   5. Post-change  the same inventory again -> POST_CHANGE .xlsx
//   6. Diff         pre vs post, port by port -> DIFF .xlsx
//
// Mist endpoints:
//   GET  /orgs/{org}/sites                                    (ctx.listSites)
//   GET  /orgs/{org}/inventory?type=switch&vc=true&site_id=   switches + VCs, connected, device id
//   GET  /sites/{site}/wired_clients/search                   MACs learned on switch ports
//   GET  /sites/{site}/stats/ports/search                     port state, uplink, LLDP, port_parent
//   GET  /sites/{site}/stats/devices?type=switch              switch names, VC members
//   GET  /sites/{site}/devices?type=switch                    device-level port_config
//   GET  /sites/{site}/setting/derived                        site + template switch rules
//   GET  /sites/{site}/setting, /sites/{site}                 (enable) site profiles, network template id
//   GET  /orgs/{org}/networktemplates/{id}                    (enable) template profiles
//   GET  /sites/{site}/devices/{id}                           fresh config, before planning and before each PUT
//   PUT  /sites/{site}/devices/{id}  { port_config }          the change (a VC uses its VC device id)

import { buildSwitchList } from "../lib/switchlist.js";
import {
  expandPortKey, first, fmtSpeedDuplex, fpcFromPort, harvestPortConfig, norm_mac, norm_port, portStatus,
} from "../lib/switchports.js";

// ---- Pure helpers (from OUI Device Finder) ---------------------------------------------

/** aa:bb:cc:dd:ee:ff style, for any run of hex digits. */
export const fmtHex = (h) => String(h || "").match(/.{1,2}/g)?.join(":") || "";

/**
 * The OUI prefixes to search for, as lowercase hex. Accepts OUIs or full MACs
 * in any format, separated by commas, spaces, semicolons or new lines. A full
 * MAC (12 digits) is cut to its 6-digit OUI; 7-11 digits are kept as given.
 */
export function parseOuis(text) {
  const out = [];
  const bad = [];
  for (const tok of String(text ?? "").split(/[\s,;]+/).filter(Boolean)) {
    const hex = tok.toLowerCase().replace(/[^0-9a-f]/g, "");
    const clean = /^[0-9a-f:.\-]+$/i.test(tok);
    if (!clean || hex.length < 6 || hex.length > 12) { bad.push(tok); continue; }
    const pre = hex.length === 12 ? hex.slice(0, 6) : hex;
    if (!out.includes(pre)) out.push(pre);
  }
  if (bad.length) throw new Error(`Not an OUI or MAC: ${bad.join(", ")}. Enter at least 6 hex digits, e.g. 00:04:5f.`);
  if (!out.length) throw new Error("Enter at least one OUI, e.g. 00:04:5f.");
  return out;
}

/** The prefix this MAC starts with, or "". */
export function matchOui(mac, prefixes) {
  const m = norm_mac(mac);
  if (m.length !== 12) return "";
  return prefixes.find((p) => m.startsWith(p)) || "";
}

const arr = (v) => (Array.isArray(v) ? v : v === null || v === undefined || v === "" ? [] : [v]);
const uniq = (a) => [...new Set(a.map((x) => String(x)).filter(Boolean))];

/**
 * (switch MAC, port) pairs a wired client was seen on. `latest` marks the
 * pair matching last_device_mac / last_port_id, or the only pair.
 */
export function clientPortPairs(c) {
  const devs = arr(c?.device_mac).map(norm_mac).filter(Boolean);
  const ports = arr(c?.port_id).map(norm_port).filter(Boolean);
  const lastDev = norm_mac(first(c || {}, ["last_device_mac"]));
  const lastPort = norm_port(first(c || {}, ["last_port_id"]));
  let pairs;
  if (devs.length && devs.length === ports.length) pairs = devs.map((d, i) => [d, ports[i]]);
  else if (lastDev && lastPort) pairs = [[lastDev, lastPort]];
  else pairs = devs.flatMap((d) => ports.map((p) => [d, p]));
  if (lastDev && lastPort && !pairs.some(([d, p]) => d === lastDev && p === lastPort)) pairs.push([lastDev, lastPort]);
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

/** ge-0/0/10 after ge-0/0/9; named interfaces after numbered ones. */
export function comparePorts(a, b) {
  const k = (p) => /^([a-z]+)-(\d+)\/(\d+)\/(\d+)$/i.exec(String(p));
  const ka = k(a);
  const kb = k(b);
  if (ka && kb) {
    for (const i of [2, 3, 4]) if (Number(ka[i]) !== Number(kb[i])) return Number(ka[i]) - Number(kb[i]);
    return ka[1].localeCompare(kb[1]);
  }
  if (ka || kb) return ka ? -1 : 1;
  return String(a).localeCompare(String(b));
}

const sliceMatch = (value, from, to, want) => {
  let v = String(value ?? "");
  if (from !== undefined) v = v.slice(Number(from), Number(to));
  return v.toLowerCase() === String(want ?? "").toLowerCase();
};
const MATCH_KEY = /^match_(name|model|role)(?:\[(\d+):(\d+)\])?$/;

/** Does a switch_matching rule apply to this device? Reads both Mist rule formats. */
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

/** The first site/template switch rule that applies to the device, or null. */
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
    const memberMacs = [];
    let members = 0;
    for (const mod of st.module_stat || []) {
      if (!mod || typeof mod !== "object") continue;
      if ((mod.fpc_idx ?? mod._idx ?? mod.idx ?? mod.fpc) != null) members += 1;
      if (norm_mac(mod.mac)) memberMacs.push(norm_mac(mod.mac));
    }
    const sw = { mac, name: st.name || cfg.name || st.hostname || mac, model: st.model || cfg.model || "",
      role: cfg.role || st.role || "", cfg, members: Math.max(1, members) };
    switches.push(sw);
    byMac.set(mac, sw);
    if (norm_mac(st.vc_mac)) byMac.set(norm_mac(st.vc_mac), sw);
    for (const m of memberMacs) if (!byMac.has(m)) byMac.set(m, sw);
    for (const m of arr(cfg.virtual_chassis?.members)) {
      const mm = norm_mac(m?.mac);
      if (mm && !byMac.has(mm)) byMac.set(mm, sw);
    }
  }
  // A switch with config but no stats (offline) still gets a name.
  for (const [mac, cfg] of cfgByMac) {
    if (byMac.has(mac)) continue;
    const sw = { mac, name: cfg.name || mac, model: cfg.model || "", role: cfg.role || "", cfg, members: 1 };
    switches.push(sw);
    byMac.set(mac, sw);
  }
  return { switches, byMac };
}

// ---- Pure helpers (from Disable Down Switch Ports) -------------------------------------

/** Physical switch ports only: no vme, irb, ae or sub-interfaces. */
export const PHYSICAL = /^(ge|xe|et|mge|te|fe)-\d+\/\d+\/\d+$/i;

/** A port_config map with every range/list key expanded: norm port -> entry. */
export function rawEntries(portConfig) {
  const map = new Map();
  for (const [k, e] of Object.entries(portConfig || {})) {
    for (const p of expandPortKey(k)) map.set(norm_port(p), e && typeof e === "object" ? e : {});
  }
  return map;
}

const hasAe = (e) => e && (e.aggregated === true || (e.ae_idx !== undefined && e.ae_idx !== null && e.ae_idx !== ""));
const isFabricUsage = (u) => /evpn|esilag|esi_lag|fabric/i.test(String(u || ""));

/** A Mist port_config entry this tool must never replace: a LAG member or an EVPN fabric link. */
export const protectedEntry = (e) => Boolean(e && (hasAe(e) || e.esilag === true || isFabricUsage(e.usage)));

/** Why a port is a LAG (LACP) or EVPN port, from Mist config and port stats, or "". */
export function lagOrFabric({ dev, rule, usage, parent }) {
  if (/^ae\d+/i.test(parent || "")) return `LAG member (${parent})`;
  if (dev?.esilag === true || rule?.esilag === true) return "EVPN fabric (ESI-LAG)";
  if (hasAe(dev) || hasAe(rule)) return "LAG member (Mist config)";
  if (isFabricUsage(usage)) return `EVPN fabric (${usage})`;
  if (isFabricUsage(dev?.usage)) return `EVPN fabric (${dev.usage})`;
  if (isFabricUsage(rule?.usage)) return `EVPN fabric (${rule.usage})`;
  return "";
}

const KIND_ORDER = ["fe", "ge", "mge", "xe", "te", "et"];

/**
 * Port names folded into one Mist port_config key, the way Mist writes them:
 * ["ge-0/0/3","ge-0/0/1","ge-0/0/2","xe-0/1/0"] -> "ge-0/0/1-3, xe-0/1/0".
 */
export function compressPortKey(names) {
  const groups = new Map();
  const odd = [];
  for (const raw of names) {
    const n = norm_port(raw);
    const m = /^([a-z]+)-(\d+)\/(\d+)\/(\d+)$/.exec(n);
    if (!m) { if (n && !odd.includes(n)) odd.push(n); continue; }
    const g = `${m[1]}-${m[2]}/${m[3]}`;
    if (!groups.has(g)) groups.set(g, { kind: m[1], fpc: Number(m[2]), pic: Number(m[3]), nums: new Set() });
    groups.get(g).nums.add(Number(m[4]));
  }
  const rank = (k) => (KIND_ORDER.includes(k) ? KIND_ORDER.indexOf(k) : KIND_ORDER.length);
  const parts = [];
  const sorted = [...groups.entries()].sort(([, a], [, b]) => rank(a.kind) - rank(b.kind)
    || a.kind.localeCompare(b.kind) || a.fpc - b.fpc || a.pic - b.pic);
  for (const [g, v] of sorted) {
    const nums = [...v.nums].sort((a, b) => a - b);
    for (let i = 0; i < nums.length;) {
      let j = i;
      while (j + 1 < nums.length && nums[j + 1] === nums[j] + 1) j += 1;
      parts.push(i === j ? `${g}/${nums[i]}` : `${g}/${nums[i]}-${nums[j]}`);
      i = j + 1;
    }
  }
  return [...parts, ...odd].join(", ");
}

/**
 * The new device-level port_config.
 *  - Chosen ports without a description of their own go into ONE entry per
 *    profile: { "ge-0/0/3, ge-0/0/7-12": { usage: "disabled" } }.
 *  - A chosen port whose current device entry has a description keeps its own
 *    entry, { usage, description }.
 *  - A target with `inherit: true` gets no device entry at all: it is only
 *    taken out of the existing keys, so the site / template rule applies again.
 *    Unless it has a description the rule would not bring back (one on the
 *    device entry, or `description` with `descFrom` other than "rule"): then
 *    it gets { usage: inheritUsage, description } so the description is kept
 *    (the inherited profile is pinned on the switch). Listed in `pinned`.
 *  - `description` on a target (enabling) is the port's previous description,
 *    used when the device entry being replaced has none of its own.
 *  - A range or list key that covers a chosen port loses that port; the ports
 *    left over keep the entry's settings under one compressed key.
 *  - Every other entry is kept as it is.
 *  - A target whose current entry is a LAG member or EVPN fabric link is
 *    refused and left untouched.
 * @param {object} current   the device's port_config now
 * @param {{port:string, usage?:string, inherit?:boolean, inheritUsage?:string, description?:string,
 *   descFrom?:string}[]} targets   usage defaults to "disabled"
 */
export function planPortConfig(current, targets) {
  const want = new Map();
  for (const t of targets) want.set(norm_port(t.port), t);
  const blocked = new Set();
  for (const [key, entry] of Object.entries(current || {})) {
    if (!protectedEntry(entry)) continue;
    for (const p of expandPortKey(key).map(norm_port)) if (want.has(p)) blocked.add(want.get(p));
  }
  const out = {};
  const splits = [];
  const before = {};
  for (const [key, entry] of Object.entries(current || {})) {
    const ports = expandPortKey(key).map(norm_port);
    const hit = ports.filter((p) => want.has(p) && !blocked.has(want.get(p)));
    if (!hit.length) { out[key] = entry; continue; }
    for (const p of hit) before[p] = entry;
    const rest = ports.filter((p) => !hit.includes(p));
    if (rest.length) {
      const kept = compressPortKey(rest);
      out[kept] = entry;
      splits.push({ key, ports: ports.length, kept });
    }
  }
  const entryKey = {};
  const pinned = [];
  const combined = new Map(); // usage -> targets
  for (const [n, t] of want) {
    if (blocked.has(t)) continue;
    const own = before[n]?.description || "";
    const description = own || t.description || "";
    if (t.inherit) {
      if (description && (own || t.descFrom !== "rule")) {
        out[n] = { usage: t.inheritUsage || "default", description };
        entryKey[t.port] = n;
        pinned.push(t.port);
      } else {
        entryKey[t.port] = "";
      }
      continue;
    }
    const usage = t.usage || "disabled";
    if (description) {
      out[n] = { usage, description };
      entryKey[t.port] = n;
    } else {
      if (!combined.has(usage)) combined.set(usage, []);
      combined.get(usage).push(t);
    }
  }
  for (const [usage, list] of combined) {
    const k = compressPortKey(list.map((t) => t.port));
    out[k] = { usage };
    for (const t of list) entryKey[t.port] = k;
  }
  return { portConfig: out, splits, before, skipped: [...blocked].map((t) => t.port), entryKey, pinned };
}

// ---- Port profiles (for enabling) ------------------------------------------------------

/** The "inherit" choice when enabling: no device entry. "@" can't be in a Mist profile name. */
export const INHERIT = "@inherit";

/** Mist's built-in profile every switch has, besides "disabled". */
export const BUILTIN_PROFILES = ["default"];

/** One line on what a profile sets: "access · data", "trunk · native 1 · all". */
export function profileSummary(def) {
  const d = def && typeof def === "object" ? def : {};
  const nets = d.all_networks ? "all VLANs" : Array.isArray(d.networks) ? d.networks.join(", ") : (d.networks || "");
  return [d.mode, d.port_network && `${d.mode === "trunk" ? "native " : ""}${d.port_network}`, d.mode === "trunk" ? nets : "",
    d.voip_network && `voice ${d.voip_network}`, d.port_auth && `auth ${d.port_auth}`].filter(Boolean).join(" · ");
}

/**
 * The profiles a switch can be given, with where each is defined.
 * Switch (device port_usages) > Site (site setting) > Template (network
 * template) > Built-in. derived.port_usages (template + site, merged) is used
 * for any name the site / template reads missed. "disabled" and EVPN fabric
 * profiles are never offered.
 * @returns {{name:string, source:string, sources:string[], summary:string}[]}
 */
export function profileCatalog({ deviceUsages, siteUsages, templateUsages, derivedUsages }) {
  const out = new Map();
  const add = (usages, source) => {
    for (const [name, def] of Object.entries(usages || {})) {
      if (!name || name === "disabled" || isFabricUsage(name) || !def || typeof def !== "object") continue;
      if (!out.has(name)) out.set(name, { name, source, sources: [], summary: profileSummary(def) });
      if (!out.get(name).sources.includes(source)) out.get(name).sources.push(source);
    }
  };
  add(deviceUsages, "Switch");
  add(siteUsages, "Site");
  add(templateUsages, "Template");
  add(derivedUsages, "Site / template");
  for (const b of BUILTIN_PROFILES) if (!out.has(b)) out.set(b, { name: b, source: "Built-in", sources: ["Built-in"], summary: "Mist default" });
  const rank = { Switch: 0, Site: 1, Template: 2, "Site / template": 3, "Built-in": 4 };
  return [...out.values()].sort((a, b) => rank[a.source] - rank[b.source] || a.name.localeCompare(b.name));
}

/** JSON with sorted object keys, so two reads of the same config compare equal. */
export function stableJson(v) {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stableJson(v[k])}`).join(",")}}`;
  }
  return JSON.stringify(v ?? null);
}

// ---- Find: which ports carry the OUI devices, and which may be disabled ---------------

/**
 * One site's OUI matches, grouped by switch port, each port with the reasons
 * it may NOT be disabled (empty = offered).
 * @param {object} p
 * @param {string[]} p.prefixes      parseOuis()
 * @param {object[]} p.clients       wired_clients/search
 * @param {object[]} p.ports         stats/ports/search
 * @param {object[]} p.devStats      stats/devices?type=switch
 * @param {object[]} p.devConfigs    devices?type=switch
 * @param {object}   p.derived       setting/derived
 * @param {object[]} p.listed        loadSwitches().all: inventory records with device_id, connected, memberMacs
 * @returns {{ports: object[], devices: object[]}}
 */
export function findTargets({ siteName = "", siteId = "", prefixes, clients, ports, devStats, devConfigs, derived,
  listed = [], includeLldp = true, mode = "disable", siteSetting = {}, template = null }) {
  const enable = mode === "enable";
  const { switches, byMac } = indexSiteSwitches(devStats, devConfigs);
  const canon = (mac) => byMac.get(norm_mac(mac))?.mac || norm_mac(mac);

  // Inventory (write target) per switch: matched on any of its MACs.
  const listedByMac = new Map();
  for (const l of listed) for (const m of [l.mac, ...(l.memberMacs || [])]) if (m) listedByMac.set(norm_mac(m), l);
  const listedFor = (swMac) => {
    if (listedByMac.has(swMac)) return listedByMac.get(swMac);
    for (const [m, sw] of byMac) if (sw.mac === swMac && listedByMac.has(m)) return listedByMac.get(m);
    return null;
  };

  // Config: device-level and the matching rule, resolved and raw.
  const cfgBy = new Map();
  for (const sw of switches) {
    const merged = { ...(derived?.port_usages || {}), ...(sw.cfg?.port_usages || {}) };
    const rule = matchingRule(derived, { name: sw.cfg?.name || sw.name, model: sw.cfg?.model || sw.model,
      role: sw.cfg?.role || sw.role });
    const dev = new Map();
    const rul = new Map();
    if (sw.cfg?.port_config) harvestPortConfig({ port_config: sw.cfg.port_config, port_usages: merged }, sw.mac, dev);
    if (rule?.port_config) harvestPortConfig({ port_config: rule.port_config, port_usages: merged }, sw.mac, rul);
    cfgBy.set(sw.mac, { dev, rul, devRaw: rawEntries(sw.cfg?.port_config), ruleRaw: rawEntries(rule?.port_config),
      ruleName: rule ? (rule.name || "switch rule") : "",
      profiles: enable ? profileCatalog({ deviceUsages: sw.cfg?.port_usages, siteUsages: siteSetting?.port_usages,
        templateUsages: template?.port_usages, derivedUsages: derived?.port_usages }) : [] });
  }

  const statByKey = new Map();
  for (const p of ports || []) {
    const k = `${canon(p?.mac || p?.device_mac)}|${norm_port(p?.port_id)}`;
    statByKey.set(k, { ...(statByKey.get(k) || {}), ...p });
  }

  const macsOnPort = new Map();
  const add = (key, mac) => {
    if (!macsOnPort.has(key)) macsOnPort.set(key, new Set());
    macsOnPort.get(key).add(mac);
  };
  const found = new Map(); // `${mac}|${key}` -> match
  for (const c of clients || []) {
    const mac = norm_mac(c?.mac);
    if (!mac) continue;
    const oui = matchOui(mac, prefixes);
    for (const pr of clientPortPairs(c)) {
      const key = `${canon(pr.switchMac)}|${pr.port}`;
      add(key, mac);
      if (oui) found.set(`${mac}|${key}`, { mac, oui, key, client: c, latest: pr.latest, sources: new Set(["Wired client"]) });
    }
  }
  if (includeLldp) {
    for (const [key, p] of statByKey) {
      const nmac = norm_mac(p.neighbor_mac);
      const oui = matchOui(nmac, prefixes);
      if (!oui) continue;
      const k = `${nmac}|${key}`;
      const e = found.get(k) || { mac: nmac, oui, key, client: null, latest: true, sources: new Set() };
      e.latest = true; // LLDP is live: the neighbour is on this port now
      e.sources.add("LLDP");
      found.set(k, e);
      add(key, nmac);
    }
  }

  const switchNames = new Set(switches.map((s) => String(s.name).toLowerCase()));
  const byPort = new Map();
  const devices = [];
  for (const e of found.values()) {
    if (!byPort.has(e.key)) byPort.set(e.key, []);
    byPort.get(e.key).push(e);
  }

  const out = [];
  for (const [key, matches] of byPort) {
    const swMac = key.slice(0, key.indexOf("|"));
    const port = key.slice(key.indexOf("|") + 1);
    const sw = byMac.get(swMac) || { mac: swMac, name: swMac, model: "", members: 1 };
    const inv = listedFor(swMac);
    const p = statByKey.get(key) || {};
    const c = cfgBy.get(sw.mac) || { dev: new Map(), rul: new Map(), devRaw: new Map(), ruleRaw: new Map() };
    const dev = c.dev.get(`${sw.mac}|${port}`);
    const rul = c.rul.get(`${sw.mac}|${port}`);
    const profile = first(p, ["port_usage", "usage"]) || dev?.usage || rul?.usage || "";
    const source = dev?.usage ? "Device" : rul?.usage ? `Rule: ${c.ruleName}` : profile ? "Port stats" : "Not configured";
    const ouiMacs = new Set(matches.map((m) => m.mac));
    const others = [...(macsOnPort.get(key) || [])].filter((m) => !ouiMacs.has(m) && !matchOui(m, prefixes));
    const nmac = norm_mac(p.neighbor_mac);
    const nname = String(first(p, ["neighbor_system_name"]) || "").toLowerCase();

    const why = [];
    if (!PHYSICAL.test(port)) why.push("Not a physical port");
    const lag = lagOrFabric({ dev: c.devRaw.get(port), rule: c.ruleRaw.get(port), usage: profile,
      parent: String(first(p, ["port_parent"]) || "") });
    if (lag) why.push(lag);
    if (p.uplink === true || p.uplink === "true") why.push("Uplink (Mist port stats)");
    else if ((nmac && byMac.has(nmac)) || (nname && switchNames.has(nname))) why.push("Link to a Mist switch (LLDP)");
    if (others.length) why.push(`Shared port (${others.length} other MAC${others.length === 1 ? "" : "s"})`);
    if (!matches.some((m) => m.latest)) why.push("Stale entry (not the device's latest port)");
    if (!enable && profile === "disabled") why.push("Already disabled");
    if (enable && profile !== "disabled") why.push(`Not disabled (profile ${profile || "none"})`);
    // Enabling: what the port falls back to with no device entry (the site / template rule, else default).
    const inherited = rul?.usage || "default";
    // The description to keep when enabling: the device entry's, the rule entry's, else what the switch reports.
    const devDesc = c.devRaw.get(port)?.description || "";
    const ruleDesc = c.ruleRaw.get(port)?.description || "";
    const statDesc = first(p, ["port_desc", "description"]) || "";
    const prevDesc = devDesc || ruleDesc || statDesc;
    const descFrom = devDesc ? "device" : ruleDesc ? "rule" : statDesc ? "switch" : "";
    if (!inv) why.push("Switch not in the site inventory");
    else if (!inv.connected) why.push("Switch not connected");

    const fpc = fpcFromPort(port);
    const vc = (inv?.members || sw.members || 1) > 1;
    const devTxt = matches.map((m) => {
      const cl = m.client || {};
      const extra = [uniq([...arr(cl.hostname), ...arr(cl.last_hostname)]).join("/"), uniq([...arr(cl.last_ip), ...arr(cl.ip)]).join("/")]
        .filter(Boolean).join(", ");
      return `${fmtHex(m.mac)}${extra ? ` (${extra})` : ""}`;
    });
    for (const m of matches) {
      const cl = m.client || {};
      devices.push({
        Site: siteName, MAC: fmtHex(m.mac), OUI: fmtHex(m.oui),
        Manufacturer: first(cl, ["manufacture", "manufacturer", "vendor"]) || "",
        Hostname: uniq([...arr(cl.hostname), ...arr(cl.last_hostname), ...arr(cl.dhcp_hostname)]).join(", "),
        IP: uniq([...arr(cl.last_ip), ...arr(cl.ip)]).join(", "),
        VLAN: uniq([...arr(cl.last_vlan), ...arr(cl.vlan)]).join(", "),
        Source: [...m.sources].sort().reverse().join(" + "),
        "Latest Port": m.latest ? "yes" : "no",
        Switch: inv?.name || sw.name, Port: port,
        "Port Offered": why.length ? "no" : "yes", "Why Not Offered": why.join("; "),
        __style: why.length ? undefined : "yellow",
      });
    }
    out.push({
      key,
      Site: siteName,
      Switch: inv?.name || sw.name,
      Type: vc ? "Virtual chassis" : "Standalone",
      "Member (FPC)": vc ? (fpc ?? "") : "",
      Port: port,
      Devices: devTxt.join("; "),
      "OUI Devices": ouiMacs.size,
      "Other MACs": others.map(fmtHex).join(", "),
      Status: portStatus(p.up === undefined ? null : p.up, p.disabled ?? dev?.disabled) || (Object.keys(p).length ? "" : "not reported"),
      "Port Profile": profile || "(none)",
      "Profile Source": source,
      Description: statDesc || devDesc || ruleDesc,
      "LLDP Neighbor": [first(p, ["neighbor_system_name"]), first(p, ["neighbor_port_desc", "neighbor_port_id"])].filter(Boolean).join(" / "),
      Offered: why.length ? "no" : "yes",
      "Why Not Offered": why.join("; "),
      __offer: !why.length,
      __profiles: c.profiles || [],
      __inherited: inherited,
      __hasDevEntry: Boolean(c.devRaw.get(port)),
      __mode: mode,
      __prevDesc: prevDesc,
      __descFrom: descFrom,
      __switchMac: sw.mac,
      __siteId: inv?.site_id || siteId,
      __deviceId: inv?.device_id || "",
    });
  }
  out.sort((a, b) => Number(b.__offer) - Number(a.__offer) || a.Switch.localeCompare(b.Switch) || comparePorts(a.Port, b.Port));
  devices.sort((a, b) => a.Switch.localeCompare(b.Switch) || comparePorts(a.Port, b.Port) || a.MAC.localeCompare(b.MAC));
  return { ports: out, devices };
}

// ---- Inventory (Mist only) -----------------------------------------------------------

/**
 * Every port on the given switches (stats MACs from findTargets), from port
 * stats and config. Rows are keyed like findTargets: `${switchMac}|${port}`.
 */
export function inventoryRows({ siteName, prefixes, switchMacs, clients, ports, devStats, devConfigs, derived }) {
  const { switches, byMac } = indexSiteSwitches(devStats, devConfigs);
  const want = new Set(switchMacs);
  const canon = (mac) => byMac.get(norm_mac(mac))?.mac || norm_mac(mac);
  const learned = new Map();
  for (const c of clients || []) {
    const mac = norm_mac(c?.mac);
    if (!mac) continue;
    for (const pr of clientPortPairs(c)) {
      const k = `${canon(pr.switchMac)}|${pr.port}`;
      if (!learned.has(k)) learned.set(k, new Set());
      learned.get(k).add(mac);
    }
  }
  const stat = new Map();
  for (const p of ports || []) {
    const k = `${canon(p?.mac || p?.device_mac)}|${norm_port(p?.port_id)}`;
    stat.set(k, { ...(stat.get(k) || {}), ...p });
  }
  const rows = [];
  for (const sw of switches.filter((s) => want.has(s.mac))) {
    const merged = { ...(derived?.port_usages || {}), ...(sw.cfg?.port_usages || {}) };
    const rule = matchingRule(derived, { name: sw.cfg?.name || sw.name, model: sw.cfg?.model || sw.model,
      role: sw.cfg?.role || sw.role });
    const dev = new Map();
    const rul = new Map();
    if (sw.cfg?.port_config) harvestPortConfig({ port_config: sw.cfg.port_config, port_usages: merged }, sw.mac, dev);
    if (rule?.port_config) harvestPortConfig({ port_config: rule.port_config, port_usages: merged }, sw.mac, rul);
    const devRaw = rawEntries(sw.cfg?.port_config);
    const ruleRaw = rawEntries(rule?.port_config);
    const keys = new Set([...stat.keys(), ...dev.keys(), ...rul.keys()].filter((k) => k.startsWith(`${sw.mac}|`)));
    for (const key of keys) {
      const port = key.slice(key.indexOf("|") + 1);
      const p = stat.get(key) || {};
      const d = dev.get(key);
      const r = rul.get(key);
      const profile = d?.usage || r?.usage || first(p, ["port_usage", "usage"]) || "";
      const macs = [...(learned.get(key) || [])].sort();
      const fpc = fpcFromPort(port);
      rows.push({
        key,
        Site: siteName,
        Switch: sw.name,
        Type: sw.members > 1 ? `Virtual chassis (${sw.members})` : "Standalone",
        "Member (FPC)": sw.members > 1 ? (fpc ?? "") : "",
        Port: port,
        Status: portStatus(p.up === undefined ? null : p.up, p.disabled ?? d?.disabled) || "not reported",
        "Port Profile": profile || "(none)",
        "Profile Source": d?.usage ? "Device" : r?.usage ? `Rule: ${rule.name || "switch rule"}` : profile ? "Port stats" : "Not configured",
        "Speed/Duplex": fmtSpeedDuplex(p.speed, p.full_duplex, p.duplex),
        Description: first(p, ["port_desc", "description"]) || d?.description || "",
        "Learned MACs": macs.map(fmtHex).join(", "),
        "OUI MACs": macs.filter((m) => matchOui(m, prefixes)).map(fmtHex).join(", "),
        Uplink: p.uplink === true || p.uplink === "true" ? "yes" : "",
        "LLDP Neighbor": [first(p, ["neighbor_system_name"]), first(p, ["neighbor_port_desc", "neighbor_port_id"])].filter(Boolean).join(" / "),
        "LAG / EVPN": PHYSICAL.test(port) ? lagOrFabric({ dev: devRaw.get(port), rule: ruleRaw.get(port), usage: profile,
          parent: String(first(p, ["port_parent"]) || "") }) : "",
        "Switch MAC": fmtHex(sw.mac),
      });
    }
  }
  rows.sort((a, b) => a.Switch.localeCompare(b.Switch) || comparePorts(a.Port, b.Port));
  return rows;
}

export const DIFF_FIELDS = ["Status", "Port Profile", "Speed/Duplex", "Description", "Learned MACs", "OUI MACs"];

/**
 * Pre vs post, port by port.
 * @param {Map<string, {result:string, expect?:string}>} applied   key -> what happened to a chosen port;
 *   `expect` is the profile the port should end up on ("disabled" when absent)
 */
export function diffInventories(pre, post, applied = new Map()) {
  const preBy = new Map(pre.map((r) => [r.key, r]));
  const postBy = new Map(post.map((r) => [r.key, r]));
  const differences = [];
  const base = (r) => ({ Site: r.Site, Switch: r.Switch, Port: r.Port });
  for (const key of new Set([...preBy.keys(), ...postBy.keys()])) {
    const a = preBy.get(key);
    const b = postBy.get(key);
    const targeted = applied.has(key);
    if (!a || !b) {
      differences.push({ ...base(a || b), Field: "(port)", Before: a ? "present" : "", After: b ? "present" : "",
        Change: a ? "Port no longer reported" : "Port newly reported", Targeted: targeted ? "yes" : "",
        Outcome: targeted ? "Targeted port" : "Not targeted", __style: "yellow" });
      continue;
    }
    for (const f of DIFF_FIELDS) {
      const before = String(a[f] ?? "");
      const after = String(b[f] ?? "");
      if (before === after) continue;
      let outcome;
      let style;
      if (targeted) {
        const expect = applied.get(key).expect || "disabled";
        const good = (f === "Port Profile" && after === expect)
          || (f === "Status" && (expect === "disabled" ? after === "disabled" : before === "disabled" && after !== "disabled"));
        outcome = good ? (expect === "disabled" ? "Disabled as planned" : "Enabled as planned") : "Targeted port";
        style = good ? "green" : f === "Learned MACs" || f === "OUI MACs" ? undefined : "yellow";
      } else if (f === "Learned MACs" || f === "OUI MACs") {
        outcome = "Client churn";
      } else {
        outcome = "Unexpected change";
        style = "red";
      }
      differences.push({ ...base(b), Field: f, Before: before, After: after, Change: "Changed",
        Targeted: targeted ? "yes" : "", Outcome: outcome, __style: style });
    }
  }
  differences.sort((x, y) => String(x.Switch).localeCompare(String(y.Switch)) || comparePorts(x.Port, y.Port));

  const targeted = [...applied.entries()].map(([key, a]) => {
    const p = preBy.get(key) || {};
    const q = postBy.get(key) || {};
    let verdict;
    let style;
    const expect = a.expect || "disabled";
    if (/^Failed/.test(a.result)) { verdict = a.result; style = "red"; }
    else if (/^Skipped/.test(a.result)) { verdict = a.result; style = "yellow"; }
    else if (expect === "disabled") {
      if (q["Port Profile"] === "disabled" && q.Status === "disabled") { verdict = "Disabled and confirmed (port stats)"; style = "green"; }
      else if (q["Port Profile"] === "disabled" || q.Status === "disabled") { verdict = "Disabled as planned (Mist config)"; style = "green"; }
      else { verdict = "Not reflected yet: run the post-change check again later"; style = "yellow"; }
    } else if (q["Port Profile"] === expect && q.Status === "up") { verdict = `Enabled on ${expect}, link up`; style = "green"; }
    else if (q["Port Profile"] === expect && q.Status !== "disabled") { verdict = `Enabled on ${expect} (no link yet)`; style = "green"; }
    else if (q["Port Profile"] === expect) { verdict = `Enabled on ${expect} (Mist config; port stats not updated yet)`; style = "green"; }
    else { verdict = "Not reflected yet: run the post-change check again later"; style = "yellow"; }
    return {
      Site: p.Site || q.Site || a.Site, Switch: p.Switch || q.Switch || a.Switch, Port: p.Port || q.Port || a.Port,
      "Status Before": p.Status || "", "Status After": q.Status || "",
      "Profile Before": p["Port Profile"] || "", Requested: a.Requested || expect, "Profile After": q["Port Profile"] || "",
      "OUI MACs Before": p["OUI MACs"] || "", "OUI MACs After": q["OUI MACs"] || "",
      Result: a.result, Verdict: verdict, __style: style, __ok: style === "green",
    };
  }).sort((x, y) => String(x.Switch).localeCompare(String(y.Switch)) || comparePorts(x.Port, y.Port));
  return { differences, targeted };
}

// ---- Mist calls (take ctx) ---------------------------------------------------------------

const DURATION_S = { "1h": 3600, "1d": 86400, "7d": 604800 };

/** Everything one site read needs, in parallel. Failures of optional reads are logged. */
export async function readSite(ctx, site, duration = "1h", { profiles = false } = {}) {
  const name = site.name || site.id;
  const wiredClients = async () => {
    try {
      return await ctx.searchAll(`/sites/${site.id}/wired_clients/search`, { duration, limit: 1000 });
    } catch (e) {
      if (!/400/.test(e.message) || duration === "1h") throw e;
      const end = Math.trunc(Date.now() / 1000);
      return ctx.searchAll(`/sites/${site.id}/wired_clients/search`, { start: end - DURATION_S[duration], end, limit: 1000 });
    }
  };
  // Port stats and switch config are required: without them a LAG / EVPN port
  // could not be recognised, so a failure stops the run.
  const [clients, ports, devStats, devConfigs, derived] = await Promise.all([
    wiredClients(),
    ctx.searchAll(`/sites/${site.id}/stats/ports/search`, { device_type: "switch", limit: 1000 }),
    ctx.getAll(`/sites/${site.id}/stats/devices`, { type: "switch" }),
    ctx.getAll(`/sites/${site.id}/devices`, { type: "switch" }),
    ctx.mistGet(`/sites/${site.id}/setting/derived`)
      .catch((e) => { ctx.log(`${name}: site settings unavailable (${e.message}); rule-inherited profiles limited`, "err"); return {}; }),
  ]);
  const out = { clients, ports, devStats, devConfigs, derived: derived || {} };
  if (profiles) {
    // Where each profile is defined: the site's own setting, and its network template.
    const [siteSetting, siteRec] = await Promise.all([
      ctx.mistGet(`/sites/${site.id}/setting`).catch((e) => { ctx.log(`${name}: site setting unavailable (${e.message})`, "info"); return {}; }),
      ctx.mistGet(`/sites/${site.id}`).catch(() => ({})),
    ]);
    const tid = siteRec?.networktemplate_id || site.networktemplate_id;
    out.siteSetting = siteSetting || {};
    out.template = tid ? await ctx.mistGet(`/orgs/${ctx.orgId}/networktemplates/${tid}`)
      .catch((e) => { ctx.log(`${name}: network template unavailable (${e.message})`, "info"); return null; }) : null;
  }
  return out;
}

/** The site's switches and VCs from the org inventory, one record each, with device id. */
export async function loadSwitches(ctx, siteId, sitesById) {
  const rows = (await ctx.getAll(`/orgs/${ctx.orgId}/inventory`, { type: "switch", vc: true, site_id: siteId }))
    .filter((r) => r && r.site_id === siteId);
  const all = buildSwitchList(rows, sitesById);
  for (const sw of all) {
    const mine = rows.filter((r) => norm_mac(r.vc_mac || r.mac) === sw.mac);
    sw.memberMacs = [...new Set([sw.mac, ...mine.map((r) => norm_mac(r.mac))].filter(Boolean))];
  }
  return all;
}

const apiUrl = (ctx, path) => `https://${ctx.host}/api/v1${path}`;

/** What a row is asked to become: "disabled", a profile, or inherit. */
export const requestOf = (r) => (r.__inherit ? `(inherit: ${r.__inherited})` : r.__usage || "disabled");
/** The profile a row should end up on. */
export const expectOf = (r) => (r.__inherit ? r.__inherited : r.__usage || "disabled");

/** Why a ticked row can't be planned as asked, or "". */
export function requestProblem(r) {
  if (!r.__offer || !PHYSICAL.test(r.Port)) return "Not offered";
  if (r.__inherit) {
    if (!r.__hasDevEntry) return "No device-level entry to remove: the disable comes from the site / template rule";
    if (r.__inherited === "disabled") return "The site / template rule disables this port too";
    return "";
  }
  const u = r.__usage || "disabled";
  if (u === "disabled") return r["Port Profile"] === "disabled" ? "Already disabled" : "";
  if (isFabricUsage(u)) return "EVPN fabric profile";
  if (!(r.__profiles || []).some((p) => p.name === u)) return `Profile "${u}" is not defined for this switch`;
  return "";
}

/**
 * Build the API calls: per switch / VC, read the device config now and plan
 * the new port_config. Nothing is written. Each row carries what it should
 * become: __usage (a profile; "disabled" when absent) or __inherit.
 * @returns {{calls: object[], refused: object[]}}
 */
export async function buildPlan(ctx, chosen) {
  const groups = new Map();
  const refused = [];
  for (const r of chosen) {
    const why = requestProblem(r);
    if (why) { refused.push({ ...r, why }); continue; } // never written, whatever was ticked
    if (!groups.has(r.__switchMac)) groups.set(r.__switchMac, []);
    groups.get(r.__switchMac).push(r);
  }
  const calls = [];
  for (const rows of groups.values()) {
    const f = rows[0];
    const path = `/sites/${f.__siteId}/devices/${f.__deviceId}`;
    const cfg = await ctx.mistGet(path) || {};
    const plan = planPortConfig(cfg.port_config,
      rows.map((r) => ({ port: r.Port, usage: r.__usage || "disabled", inherit: Boolean(r.__inherit), inheritUsage: r.__inherited,
        // Enabling keeps the port's previous description; disabling keeps only a device entry's own (as before).
        ...(r.__mode === "enable" ? { description: r.__prevDesc || "", descFrom: r.__descFrom } : {}) })));
    const no = new Set(plan.skipped.map(norm_port));
    for (const r of rows.filter((x) => no.has(norm_port(x.Port)))) refused.push({ ...r, why: "LAG / EVPN entry in the device config" });
    const go = rows.filter((x) => !no.has(norm_port(x.Port)));
    if (!go.length) continue;
    const entries = [...new Set(go.map((r) => plan.entryKey[r.Port]).filter(Boolean))];
    calls.push({
      n: calls.length + 1,
      switch: f.Switch, switchMac: f.__switchMac, siteId: f.__siteId, deviceId: f.__deviceId,
      path, url: apiUrl(ctx, path),
      body: { port_config: plan.portConfig },
      base: stableJson(cfg.port_config || {}),
      rows: go,
      ports: go.map((r) => r.Port),
      changes: go.map((r) => {
        const key = plan.entryKey[r.Port];
        const kept = key ? plan.portConfig[key]?.description : "";
        const pin = plan.pinned.includes(r.Port);
        const note = pin ? `${r.__inherited} pinned on the switch to keep description "${kept}"`
          : kept ? `keeps description "${kept}"`
            : r.__inherit && r.__prevDesc ? `description "${r.__prevDesc}" comes back from the site / template rule` : "";
        return { port: r.Port, from: r["Port Profile"], to: requestOf(r), key, note };
      }),
      entries: entries.map((k) => ({ key: k, value: plan.portConfig[k] })),
      removed: go.filter((r) => r.__inherit && !plan.pinned.includes(r.Port)).map((r) => r.Port),
      splits: plan.splits.map((s) => `${s.key} -> ${s.kept}`),
      before: plan.before,
    });
  }
  return { calls, refused };
}

/** The calls as plain text, numbered, as they will be sent. */
export function callsText(calls) {
  const lines = [];
  let i = 0;
  for (const c of calls) {
    lines.push(`${++i}. GET  ${c.url}`);
    lines.push(`   Re-read ${c.switch}'s config. The PUT below is sent only if port_config is unchanged since this plan.`);
    lines.push(`${++i}. PUT  ${c.url}`);
    lines.push(`   Switch: ${c.switch}`);
    for (const ch of c.changes) lines.push(`   ${ch.port}: ${ch.from} -> ${ch.to}${ch.note ? ` (${ch.note})` : ""}`);
    for (const e of c.entries) lines.push(`   New entry: "${e.key}": ${JSON.stringify(e.value)}`);
    if (c.removed.length) lines.push(`   Device entry removed (site / template rule applies): ${c.removed.join(", ")}`);
    for (const s of c.splits) lines.push(`   Range split (rest keeps its settings): ${s}`);
    lines.push(`   Body: ${JSON.stringify(c.body)}`);
    lines.push("");
  }
  return lines.join("\n");
}

/**
 * Send the approved plan: per switch, re-read the config; if it changed, skip;
 * else PUT exactly the planned body. One at a time, never retried.
 * Returns Map(key -> result row).
 */
export async function applyPlan(ctx, calls, hooks = {}) {
  if (!ctx.access?.canWrite) {
    throw new Error(`Your token cannot make changes in this org (${ctx.access?.label || "permission unknown"}). Nothing was sent.`);
  }
  const applied = new Map();
  let n = 0;
  for (const c of calls) {
    const mark = (result) => c.rows.forEach((r) => applied.set(r.key, {
      Site: r.Site, Switch: r.Switch, Port: r.Port, Devices: r.Devices,
      "Profile Before": r["Port Profile"],
      "Device Entry Before": c.before[norm_port(r.Port)] ? JSON.stringify(c.before[norm_port(r.Port)]) : "",
      Requested: requestOf(r), expect: expectOf(r), "API Call": `PUT ${c.url}`, result,
      "Config Entry": c.changes.find((ch) => ch.port === r.Port)?.key || (r.__inherit ? "(device entry removed)" : ""),
      "Range Split": c.splits.join("; "),
    }));
    if (hooks.cancelled?.()) { mark("Skipped: cancelled"); continue; }
    try {
      const now = await ctx.mistGet(c.path) || {};
      if (stableJson(now.port_config || {}) !== c.base) {
        mark("Skipped: config changed since review; rebuild the plan");
        ctx.log(`${c.switch}: port_config changed since the plan was built; PUT not sent`, "err");
      } else {
        await ctx.mistWrite("PUT", c.path, c.body);
        mark("Applied");
        ctx.log(`${c.switch}: ${c.changes.map((ch) => `${ch.port} -> ${ch.to}`).join(", ")}`, "ok");
      }
    } catch (e) {
      mark(`Failed: ${e.message}`);
      ctx.log(`${c.switch}: ${e.message}`, "err");
    }
    hooks.progress?.(++n, calls.length, c.switch);
  }
  return applied;
}

// ---- Workbook columns ----------------------------------------------------------------------

const cols = (names) => names.map((n) => ({ header: n, key: n }));
const FOUND_COLS = cols(["Site", "Switch", "Type", "Member (FPC)", "Port", "Devices", "OUI Devices", "Other MACs", "Status",
  "Port Profile", "Profile Source", "Description", "LLDP Neighbor", "Offered", "Why Not Offered"]);
const DEVICE_COLS = cols(["Site", "MAC", "OUI", "Manufacturer", "Hostname", "IP", "VLAN", "Source", "Latest Port", "Switch",
  "Port", "Port Offered", "Why Not Offered"]);
const PORT_COLS = cols(["Site", "Switch", "Type", "Member (FPC)", "Port", "Status", "Port Profile", "Profile Source",
  "Speed/Duplex", "Description", "Learned MACs", "OUI MACs", "Uplink", "LLDP Neighbor", "LAG / EVPN", "Switch MAC"]);
const CALL_COLS = cols(["#", "Method", "URL", "Switch", "Ports", "New Entries", "Entries Removed", "Range Splits", "Body"]);
const CHANGE_COLS = cols(["Site", "Switch", "Port", "Devices", "Profile Before", "Device Entry Before", "Requested",
  "API Call", "Result", "Config Entry", "Range Split"]);
const TARGET_COLS = cols(["Site", "Switch", "Port", "Status Before", "Status After", "Profile Before", "Requested", "Profile After",
  "OUI MACs Before", "OUI MACs After", "Result", "Verdict"]);
const DIFF_COLS = cols(["Site", "Switch", "Port", "Field", "Before", "After", "Change", "Targeted", "Outcome"]);

export const callRows = (calls) => calls.flatMap((c, i) => [
  { "#": 2 * i + 1, Method: "GET", URL: c.url, Switch: c.switch, Ports: "", "New Entries": "", "Range Splits": "",
    Body: "(re-read; the PUT is sent only if port_config is unchanged)" },
  { "#": 2 * i + 2, Method: "PUT", URL: c.url, Switch: c.switch,
    Ports: c.changes.map((ch) => `${ch.port}: ${ch.from} -> ${ch.to}`).join("; "),
    "New Entries": c.entries.map((e) => `"${e.key}": ${JSON.stringify(e.value)}`).join("; "),
    "Entries Removed": c.removed.join(", "),
    "Range Splits": c.splits.join("; "), Body: JSON.stringify(c.body), __style: "yellow" },
]);

// ---- The tool --------------------------------------------------------------------------------

export default {
  id: "oui-disable-ports",
  name: "Disable / Enable Ports by OUI",
  description: "Finds the switch ports at one site where devices with the OUIs you enter are connected, and either "
    + "sets them to the disabled port profile, or enables disabled ones again on a profile you pick (switch, site, "
    + "template or built-in, or back to the inherited one). Only a device's latest port, with no other MACs on it, "
    + "is offered; uplinks, LAG (LACP) members and EVPN fabric ports are never touched. Every API call is shown for "
    + "your approval before it is sent. Saves pre-change, plan, post-change and diff .xlsx files.",
  tag: "Mist API",
  level: "Site",
  needs: { mistToken: true, org: true },
  writes: true,

  async mount(ctx) {
    const E = ctx.esc;
    const root = ctx.mount;
    const $ = (sel) => root.querySelector(sel);
    const $$ = (sel) => [...root.querySelectorAll(sel)];
    const STEPS = ["Site & OUI", "Find", "Pre-change", "Review & send", "Post-change", "Diff"];
    const S = {
      step: 1, mode: "disable", choice: new Map(), bulk: "",
      sites: [], sitesById: {}, siteId: "", siteFilter: "", ouiText: "", duration: "1h", lldp: true,
      prefixes: [], found: null, listed: [], pre: null, ticked: new Set(), plan: null, applied: null,
      post: null, diff: null, files: {}, busy: false, cancel: false, timer: 0, waitSec: 90,
    };

    root.innerHTML = `
<style>
  .odp h2{font-size:1rem;margin:0}
  .odp h3{font-size:.8rem;margin:.2rem 0 .5rem;color:var(--subtle);text-transform:uppercase;letter-spacing:.04em;font-weight:600}
  .odp .odp-steps{display:flex;flex-wrap:wrap;gap:.35rem;align-items:center;margin:0;padding:0;list-style:none}
  .odp .odp-steps li{display:flex;align-items:center;gap:.4rem;font-size:12px;font-weight:600;color:var(--subtle);padding:.3rem .6rem;border-radius:999px;border:1px solid var(--border)}
  .odp .odp-steps li b{display:inline-grid;place-items:center;width:20px;height:20px;border-radius:99px;background:var(--surface-2);font-size:11px}
  .odp .odp-steps li.cur{color:var(--fg);border-color:color-mix(in oklab,var(--accent) 55%,var(--border));background:color-mix(in oklab,var(--accent) 14%,var(--surface))}
  .odp .odp-steps li.cur b,.odp .odp-steps li.done b{background:var(--accent);color:var(--accent-fg)}
  .odp .odp-steps li.done{color:var(--muted)}
  .odp .odp-steps .sep{color:var(--subtle);border:0;padding:0}
  .odp .odp-top{display:flex;flex-wrap:wrap;gap:.75rem;justify-content:space-between;align-items:center}
  .odp .odp-files{display:flex;flex-wrap:wrap;gap:.35rem;align-items:center;margin-top:.75rem;font-size:12px}
  .odp .odp-files .chip:disabled{opacity:.45}
  .odp .odp-step.locked{opacity:.45}
  .odp .odp-sh{display:flex;align-items:center;gap:.75rem}
  .odp .odp-sh .odp-num{display:grid;place-items:center;flex:none;width:28px;height:28px;border-radius:99px;background:var(--surface-2);border:1px solid var(--border);font-weight:700;font-size:13px}
  .odp .odp-step.cur .odp-num,.odp .odp-step.done .odp-num{background:var(--accent);color:var(--accent-fg);border-color:transparent}
  .odp .odp-sh .odp-t{flex:1;min-width:0}
  .odp .odp-sum{font-size:13px;margin-top:.1rem}
  .odp .odp-body{margin-top:1rem;display:grid;gap:.85rem}
  .odp .odp-body>*{min-width:0}
  .odp .odp-bar{display:flex;gap:.5rem;align-items:center;flex-wrap:wrap}
  .odp .odp-bar input[type=search]{flex:1;min-width:180px}
  .odp .odp-grid{max-height:240px;overflow:auto;border:1px solid var(--border);border-radius:10px;padding:.4rem .7rem;display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:0 .8rem}
  .odp label.odp-check{display:flex;align-items:center;gap:.55rem;font-size:13px;min-height:32px;cursor:pointer}
  .odp input[type=checkbox],.odp input[type=radio]{width:auto;min-height:0;margin:0;accent-color:var(--accent)}
  .odp .odp-form{display:grid;gap:.75rem;grid-template-columns:repeat(auto-fit,minmax(220px,1fr))}
  .odp .odp-form label{display:grid;gap:.3rem;font-size:13px}
  .odp .odp-form .full{grid-column:1/-1}
  .odp .odp-foot{display:flex;flex-wrap:wrap;gap:.5rem;align-items:center;justify-content:flex-end}
  .odp .odp-foot .muted{margin-right:auto;font-size:13px}
  .odp .odp-note{font-size:12px;color:var(--subtle);margin:0}
  .odp .odp-metric{border:1px solid var(--border);border-radius:12px;padding:.7rem .85rem;background:var(--surface-2)}
  .odp .odp-metric div{font-size:11px;text-transform:uppercase;letter-spacing:.04em;color:var(--subtle)}
  .odp .odp-metric strong{font-size:1.5rem;font-weight:700}
  .odp .odp-metric.good strong{color:var(--good)} .odp .odp-metric.warn strong{color:var(--warn)} .odp .odp-metric.crit strong{color:var(--crit)}
  .odp .p-up{color:var(--good);background:color-mix(in oklab,var(--good) 16%,var(--surface-2))}
  .odp .p-down{color:var(--warn);background:color-mix(in oklab,var(--warn) 16%,var(--surface-2))}
  .odp .p-crit{color:var(--crit);background:color-mix(in oklab,var(--crit) 14%,var(--surface-2))}
  .odp .ap-table td{vertical-align:middle}
  .odp .ap-table td.c{width:28px}
  .odp .btn-d{background:var(--crit);color:#fff}
  .odp .odp-busy{display:grid;gap:.45rem}
  .odp .odp-busy .row{display:flex;gap:.6rem;align-items:center;justify-content:space-between;font-size:13px}
  .odp .odp-count{font-size:2.2rem;font-weight:700;font-variant-numeric:tabular-nums;color:var(--accent)}
  .odp .odp-wait{display:flex;flex-wrap:wrap;gap:1rem;align-items:center}
  .odp .odp-wait input{width:6rem}
  .odp .odp-calls{display:grid;gap:.5rem}
  .odp .odp-call{border:1px solid var(--border);border-radius:10px;padding:.55rem .75rem;font-size:13px}
  .odp .odp-call.put{border-color:color-mix(in oklab,var(--crit) 45%,var(--border))}
  .odp .odp-call .m{display:inline-block;min-width:3.2rem;font-weight:700}
  .odp .odp-call.put .m{color:var(--crit)}
  .odp .odp-call pre{white-space:pre-wrap;word-break:break-all;font-size:12px;max-height:260px;overflow:auto;margin:.4rem 0 0;padding:.5rem;background:var(--surface-2);border-radius:8px}
</style>
<div class="odp stack">
  <div class="card">
    <div class="odp-top">
      <ol class="odp-steps" id="odpSteps"></ol>
      <button class="btn btn-g" type="button" id="odpReset">Start over</button>
    </div>
    <div class="odp-files"><span class="muted">Files:</span>
      <button class="chip" type="button" data-file="pre" disabled>⤓ Pre-change</button>
      <button class="chip" type="button" data-file="plan" disabled>⤓ Plan</button>
      <button class="chip" type="button" data-file="post" disabled>⤓ Post-change</button>
      <button class="chip" type="button" data-file="diff" disabled>⤓ Diff</button>
    </div>
  </div>
  ${STEPS.map((t, i) => `
  <section class="card odp-step" data-step="${i + 1}">
    <div class="odp-sh">
      <span class="odp-num">${i + 1}</span>
      <div class="odp-t"><h2>${E(t)}</h2><div class="odp-sum muted"></div></div>
      <button class="btn btn-g odp-edit hidden" type="button">Change</button>
    </div>
    <div class="odp-body hidden"></div>
  </section>`).join("")}
</div>`;

    // ---- helpers ------------------------------------------------------------------------
    const sec = (n) => $(`.odp-step[data-step="${n}"]`);
    const body = (n) => sec(n).querySelector(".odp-body");
    const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
    const site = () => S.sitesById[S.siteId] || { id: S.siteId, name: S.siteId };
    const ouiTxt = () => S.prefixes.map(fmtHex).join(", ");
    const offered = () => (S.found?.ports || []).filter((r) => r.__offer);
    const affected = () => [...new Set(offered().map((r) => r.__switchMac))];
    const EN = () => S.mode === "enable";
    const verb = () => (EN() ? "enable" : "disable");
    const fileTag = () => (EN() ? "ENABLE" : "DISABLE");
    const cancelled = () => S.cancel;
    const pill = (status) => {
      const cls = status === "up" ? "p-up" : status === "down" ? "p-down" : "";
      return `<span class="pill ${cls}">${E(status || "-")}</span>`;
    };
    const metric = (label, value, tone = "") =>
      `<div class="odp-metric ${tone}"><div>${E(label)}</div><strong>${E(value)}</strong></div>`;

    const summary = (n) => {
      if (n === 1) return S.siteId ? `${EN() ? "Enable" : "Disable"} · ${site().name} · OUI ${ouiTxt()} · ${S.duration}` : "";
      if (n === 2 && S.found) return `${plural(S.found.ports.length, "port")} found · ${offered().length} offered`;
      if (n === 3 && S.pre) return `${plural(S.pre.rows.length, "port")} on ${plural(affected().length, "switch")}`.replace("switchs", "switches");
      if (n === 4 && S.applied) {
        const ok = [...S.applied.values()].filter((a) => a.result === "Applied").length;
        return S.applied.size ? `${ok} of ${plural(S.applied.size, "port")} ${EN() ? "enabled" : "disabled"}` : "No changes made";
      }
      if (n === 5 && S.post) return `${plural(S.post.rows.length, "port")} re-checked`;
      if (n === 6 && S.diff) return `${S.diff.differences.length} difference(s)`;
      return "";
    };

    const refresh = () => {
      $("#odpSteps").innerHTML = STEPS.map((t, i) => {
        const n = i + 1;
        const cls = n === S.step ? "cur" : n < S.step ? "done" : "";
        return `${i ? '<li class="sep" aria-hidden="true">›</li>' : ""}<li class="${cls}"><b>${n < S.step ? "✓" : n}</b>${E(t)}</li>`;
      }).join("");
      for (let n = 1; n <= STEPS.length; n += 1) {
        const s = sec(n);
        s.classList.toggle("cur", n === S.step);
        s.classList.toggle("done", n < S.step);
        s.classList.toggle("locked", n > S.step);
        s.querySelector(".odp-body").classList.toggle("hidden", n !== S.step);
        s.querySelector(".odp-sum").textContent = n === S.step ? "" : summary(n);
        s.querySelector(".odp-edit").classList.toggle("hidden", !(n < S.step && n === 1 && !S.applied && !S.busy));
      }
      $$("[data-file]").forEach((b) => { b.disabled = !S.files[b.dataset.file]; });
      $("#odpReset").disabled = S.busy;
    };

    const busy = (n, text) => {
      S.busy = true;
      S.cancel = false;
      refresh();
      const el = document.createElement("div");
      el.className = "odp-busy";
      el.innerHTML = `<div class="row"><span class="muted" data-t>${E(text)}</span>
        <button class="btn btn-g" type="button" data-x>Cancel</button></div><div class="bar"><i></i></div>`;
      body(n).prepend(el);
      el.querySelector("[data-x]").onclick = () => { S.cancel = true; el.querySelector("[data-t]").textContent = "Cancelling…"; };
      $$(".odp-body button:not([data-x])").forEach((b) => { b.dataset.wasDisabled = b.disabled ? "1" : ""; b.disabled = true; });
      return {
        progress: (done, total, label) => {
          el.querySelector("i").style.width = `${Math.round((100 * done) / Math.max(total, 1))}%`;
          if (label && !S.cancel) el.querySelector("[data-t]").textContent = `${text} ${label}`;
        },
        end: () => {
          el.remove();
          S.busy = false;
          $$(".odp-body button").forEach((b) => { b.disabled = b.dataset.wasDisabled === "1"; });
          refresh();
        },
      };
    };

    const fail = (n, e) => {
      body(n).insertAdjacentHTML("afterbegin", `<div class="alert" style="margin:0">${E(e.message)}</div>`);
      ctx.log(e.message, "err");
    };

    const saveFile = async (which, prefix, sheets) => {
      const blob = await ctx.xlsx.workbook(sheets);
      const name = ctx.stampedName(prefix.replace("mist_oui_ports_", `mist_oui_ports_${fileTag()}_`), `${ctx.orgName}_${site().name}`, "xlsx");
      S.files[which] = { blob, name };
      ctx.download(blob, name);
      ctx.log(`Saved ${name}`, "ok");
      refresh();
    };
    $$("[data-file]").forEach((b) => { b.onclick = () => {
      const f = S.files[b.dataset.file];
      if (f) ctx.download(f.blob, f.name);
    }; });

    const infoSheet = (pairs) => ctx.xlsx.sheet("Summary", cols(["Item", "Value"]),
      pairs.map(([Item, Value]) => ({ Item, Value })), { autofilter: false, freeze: null, tabColor: "1F4E79" });
    const baseInfo = (title) => [["Org", ctx.orgName], ["Action", EN() ? "Enable disabled ports" : "Disable ports"],
      ["Site", site().name], ["OUI(s)", ouiTxt()],
      ["Look back (device search)", S.duration], ["LLDP neighbours matched", S.lldp ? "yes" : "no"], ["File", title],
      ["Mist API host", ctx.host]];

    // Read the affected switches' ports now (Mist only).
    const inventory = async (w) => {
      w.progress(0, 1, "");
      const raw = await readSite(ctx, site(), "1h");
      if (S.cancel) throw new Error("Cancelled.");
      w.progress(1, 1, "");
      return { rows: inventoryRows({ siteName: site().name, prefixes: S.prefixes, switchMacs: affected(), ...raw }), taken: new Date() };
    };
    const portsSheet = (rows) => ctx.xlsx.sheet("Ports", PORT_COLS, rows.map((r) => ({ ...r,
      __style: r["LAG / EVPN"] ? undefined : offered().some((o) => o.key === r.key) ? "yellow" : r.Status === "disabled" ? "blue" : undefined })));

    const go = (n) => {
      S.step = n;
      refresh();
      body(n).innerHTML = "";
      ({ 1: step1, 2: step2, 3: step3, 4: step4, 5: step5, 6: step6 })[n]();
      sec(n).scrollIntoView({ block: "nearest", behavior: "smooth" });
    };
    const resetAll = () => {
      clearInterval(S.timer);
      Object.assign(S, { found: null, pre: null, ticked: new Set(), choice: new Map(), bulk: "", plan: null, applied: null,
        post: null, diff: null, files: {} });
    };
    $$(".odp-edit").forEach((btn) => { btn.onclick = () => { resetAll(); go(1); }; });
    $("#odpReset").onclick = () => {
      if (S.applied && !window.confirm("Start over? The changes already sent stay in place; the files you saved stay in your downloads.")) return;
      resetAll();
      go(1);
    };

    // ---- 1. Site & OUI -------------------------------------------------------------------
    function step1() {
      const b = body(1);
      b.innerHTML = `
        <div class="odp-bar" role="radiogroup" aria-label="Action">
          <label class="odp-check"><input type="radio" name="odpMode" value="disable"${EN() ? "" : " checked"}/><strong>Disable</strong>&nbsp;ports where the devices are</label>
          <label class="odp-check"><input type="radio" name="odpMode" value="enable"${EN() ? " checked" : ""}/><strong>Enable</strong>&nbsp;disabled ports where the devices were</label>
        </div>
        <div class="odp-bar"><input type="search" data-f placeholder="Filter sites…" aria-label="Filter sites" value="${E(S.siteFilter)}"/></div>
        <div class="odp-grid" data-list role="radiogroup" aria-label="Site"></div>
        <div class="odp-form">
          <label class="full"><span>OUI(s) or MAC(s)</span>
            <textarea data-oui rows="2" placeholder="00:04:5f, 00-0B-82, 0004.5f11.2233">${E(S.ouiText)}</textarea></label>
          <label><span>Look back</span><select data-dur>
            ${[["1h", "Last hour"], ["1d", "Last day"], ["7d", "Last 7 days"]].map(([v, t]) =>
              `<option value="${v}"${S.duration === v ? " selected" : ""}>${t}</option>`).join("")}</select></label>
          <label class="odp-check" style="display:flex"><input type="checkbox" data-lldp${S.lldp ? " checked" : ""}/>Also match LLDP neighbour MACs</label>
        </div>
        <p class="odp-note" data-help></p>
        <div class="odp-foot"><span class="muted" data-n></span>
          <button class="btn btn-p" type="button" data-next>Find devices →</button></div>`;
      const draw = () => {
        const q = S.siteFilter.toLowerCase();
        b.querySelector("[data-list]").innerHTML = S.sites.filter((s) => !q || s.name.toLowerCase().includes(q)).map((s) =>
          `<label class="odp-check"><input type="radio" name="odpSite" data-site="${E(s.id)}"${S.siteId === s.id ? " checked" : ""}/>${E(s.name)}</label>`).join("")
          || '<span class="muted odp-note">No site matches.</span>';
        b.querySelector("[data-n]").textContent = S.siteId ? `Site: ${site().name}` : "Pick a site";
        b.querySelector("[data-help]").textContent = EN()
          ? "One site only. A full MAC is cut to its OUI. Offered: ports now on the disabled profile where an OUI device was "
            + "last seen, with no other MACs. A disabled port learns no MACs, so use a look-back that reaches back before the "
            + "ports were disabled (7 days by default)."
          : "One site only. A full MAC is cut to its OUI. Only ports where a device was last seen, with no other MACs on them, "
            + "can be disabled; a short look-back gives the freshest picture.";
        b.querySelector("[data-next]").disabled = !S.siteId || !S.ouiText.trim();
      };
      b.querySelector("[data-f]").oninput = (e) => { S.siteFilter = e.target.value.trim(); draw(); };
      $$('[name="odpMode"]').forEach((r) => { r.onchange = () => {
        S.mode = r.value === "enable" ? "enable" : "disable";
        S.duration = EN() ? "7d" : "1h";
        b.querySelector("[data-dur]").value = S.duration;
        draw();
      }; });
      b.querySelector("[data-list]").onchange = (e) => { if (e.target?.dataset?.site) { S.siteId = e.target.dataset.site; draw(); } };
      b.querySelector("[data-oui]").oninput = (e) => { S.ouiText = e.target.value; draw(); };
      b.querySelector("[data-dur]").onchange = (e) => { S.duration = DURATION_S[e.target.value] ? e.target.value : "1h"; };
      b.querySelector("[data-lldp]").onchange = (e) => { S.lldp = e.target.checked; };
      b.querySelector("[data-next]").onclick = () => {
        try {
          S.prefixes = parseOuis(S.ouiText);
        } catch (e) {
          b.querySelector(".alert")?.remove();
          fail(1, e);
          return;
        }
        resetAll();
        go(2);
      };
      draw();
    }

    // ---- 2. Find --------------------------------------------------------------------------
    async function step2() {
      const b = body(2);
      if (!S.found) {
        const w = busy(2, "Searching…");
        try {
          ctx.log(`${site().name}: searching for OUI ${ouiTxt()} (look back ${S.duration})`, "info");
          const [raw, listed] = await Promise.all([readSite(ctx, site(), S.duration, { profiles: EN() }),
            loadSwitches(ctx, S.siteId, S.sitesById)]);
          if (S.cancel) throw new Error("Cancelled.");
          S.listed = listed;
          S.found = findTargets({ siteName: site().name, siteId: S.siteId, prefixes: S.prefixes, includeLldp: S.lldp, listed,
            mode: S.mode, ...raw });
          S.ticked = new Set(offered().map((r) => r.key));
          // Enabling: each port starts on its inherited profile when that works, else "default".
          for (const r of offered()) {
            S.choice.set(r.key, r.__hasDevEntry && r.__inherited !== "disabled" ? INHERIT : "default");
          }
          ctx.log(`${site().name}: ${S.found.devices.length} match(es) on ${S.found.ports.length} port(s); ${offered().length} can be ${verb()}d`, "info");
        } catch (e) {
          w.end();
          S.found = null;
          fail(2, e);
          b.insertAdjacentHTML("beforeend", '<div class="odp-foot"><button class="btn btn-s" type="button" data-retry>Try again</button></div>');
          b.querySelector("[data-retry]").onclick = () => go(2);
          return;
        }
        w.end();
      }
      const { ports } = S.found;
      const n = offered().length;
      b.innerHTML = `
        <div class="metrics">${metric("Devices", new Set(S.found.devices.map((d) => d.MAC)).size)}${metric("Ports", ports.length)}
          ${metric(`Can be ${verb()}d`, n, n ? "warn" : "")}${metric("Not offered", ports.length - n)}</div>
        <p class="odp-note">Offered: the device's latest port, only OUI devices on it, not an uplink or switch link, not a LAG
          (LACP) member or EVPN fabric port, on a connected switch${EN() ? ", and now on the disabled profile" : ""}.
          Every other port is listed with the reason.</p>
        <div class="res-scroll"><table class="ap-table"><thead><tr><th>Switch</th><th>Port</th><th>Devices</th><th>Status</th>
          <th>Profile</th><th>Offered</th></tr></thead><tbody>
          ${ports.map((r) => `<tr><td>${E(r.Switch)}</td><td class="mono">${E(r.Port)}</td><td class="mono">${E(r.Devices)}</td>
            <td>${pill(r.Status)}</td><td>${E(r["Port Profile"])}</td>
            <td>${r.__offer ? '<span class="pill p-down">yes</span>' : `<span class="muted">${E(r["Why Not Offered"])}</span>`}</td></tr>`).join("")
            || '<tr><td colspan="6" class="muted">No device with these OUIs was found at this site.</td></tr>'}
          </tbody></table></div>
        <div class="odp-foot"><span class="muted">${plural(n, "port")} on ${affected().length} switch(es) can be ${verb()}d</span>
          <button class="btn btn-p" type="button" data-next${n ? "" : " disabled"}>Run pre-change inventory →</button></div>`;
      b.querySelector("[data-next]").onclick = () => go(3);
    }

    // ---- 3. Pre-change ----------------------------------------------------------------------
    async function step3() {
      const b = body(3);
      if (!S.pre) {
        const w = busy(3, "Reading ports…");
        try {
          S.pre = await inventory(w);
          await saveFile("pre", "mist_oui_ports_PRE_CHANGE", [
            infoSheet([...baseInfo("Pre-change inventory"), ["Taken", S.pre.taken.toLocaleString()],
              ["Switches", [...new Set(offered().map((r) => r.Switch))].join(", ")], ["Ports on these switches", S.pre.rows.length],
              ["Ports with OUI devices", S.found.ports.length], [`Ports that can be ${verb()}d`, offered().length]]),
            ctx.xlsx.sheet("Port Decisions", FOUND_COLS, S.found.ports.map((r) => ({ ...r, __style: r.__offer ? "yellow" : undefined }))),
            ctx.xlsx.sheet("Devices Found", DEVICE_COLS, S.found.devices),
            portsSheet(S.pre.rows),
          ]);
        } catch (e) {
          w.end();
          S.pre = null;
          fail(3, e);
          b.insertAdjacentHTML("beforeend", '<div class="odp-foot"><button class="btn btn-s" type="button" data-retry>Try again</button></div>');
          b.querySelector("[data-retry]").onclick = () => go(3);
          return;
        }
        w.end();
      }
      const rows = S.pre.rows;
      b.innerHTML = `<div class="metrics">${metric("Ports", rows.length)}${metric("Up", rows.filter((r) => r.Status === "up").length, "good")}
          ${metric("Disabled", rows.filter((r) => r.Status === "disabled" || r["Port Profile"] === "disabled").length)}
          ${metric("LAG / EVPN (never changed)", rows.filter((r) => r["LAG / EVPN"]).length)}</div>
        <p class="odp-note">Pre-change file saved: every port on the affected switches, with the port decisions and devices found.</p>
        <div class="odp-foot"><button class="btn btn-p" type="button" data-next>Review ports →</button></div>`;
      b.querySelector("[data-next]").onclick = () => go(4);
    }

    // ---- 4. Review & send -----------------------------------------------------------------
    // Enabling: the profile picked for a row ("@inherit" = remove the device entry).
    const asRow = (r) => {
      if (!EN()) return r;
      const c = S.choice.get(r.key) || "default";
      return c === INHERIT ? { ...r, __inherit: true } : { ...r, __usage: c };
    };
    const profileSelect = (r) => {
      const cur = S.choice.get(r.key) || "default";
      const groups = new Map();
      for (const p of r.__profiles) {
        if (!groups.has(p.source)) groups.set(p.source, []);
        groups.get(p.source).push(p);
      }
      const canInherit = r.__hasDevEntry && r.__inherited !== "disabled";
      const opt = (v, label, title = "") => `<option value="${E(v)}"${cur === v ? " selected" : ""}${title ? ` title="${E(title)}"` : ""}>${E(label)}</option>`;
      return `<select data-prof="${E(r.key)}" aria-label="Profile for ${E(r.Switch)} ${E(r.Port)}">
        ${canInherit ? opt(INHERIT, r.__prevDesc && r.__descFrom !== "rule"
          ? `Inherit: ${r.__inherited} (pinned on the switch to keep the description)`
          : `Inherit: ${r.__inherited} (remove device override)`) : ""}
        ${[...groups].map(([src, list]) => `<optgroup label="${E(src)}">${list.map((p) =>
          opt(p.name, `${p.name}${p.summary ? ` — ${p.summary}` : ""}`, p.sources.length > 1 ? `Defined in: ${p.sources.join(", ")}` : "")).join("")}</optgroup>`).join("")}
      </select>`;
    };

    function step4() {
      const b = body(4);
      const cands = offered();
      const allProfiles = [...new Map(cands.flatMap((r) => r.__profiles).map((p) => [p.name, p])).values()];
      b.innerHTML = `
        <p class="odp-note" style="font-size:13px">Every offered port is ticked. Untick any to keep.
          ${EN() ? "Pick the profile each port goes to: one defined on the switch, the site or the network template, Mist's "
            + "built-in default, or <strong>Inherit</strong>, which removes the device-level entry so the site / template "
            + "rule applies again. Only profiles that exist for that switch are listed. Every port keeps its previous "
            + "description; when Inherit would lose it, the inherited profile is set on the switch together with the description." : ""}
          Then build the API calls: they are read from Mist now and shown in full. Nothing is sent until you approve them.</p>
        ${EN() ? `<div class="odp-bar"><span class="muted" style="font-size:13px">Set every ticked port to</span>
          <select data-bulk aria-label="Profile for every ticked port"><option value="">Choose…</option>
            <option value="${INHERIT}">Inherit (remove device override)</option>
            ${allProfiles.map((p) => `<option value="${E(p.name)}">${E(p.name)} (${E(p.source)})</option>`).join("")}</select>
          <button class="btn btn-g" type="button" data-bulkgo>Apply</button></div>` : ""}
        <div class="res-scroll"><table class="ap-table"><thead><tr><th class="c"></th><th>Switch</th><th>Port</th><th>Devices</th>
          <th>Status</th><th>Profile now</th>${EN() ? "<th>Enable on</th>" : ""}<th>Description</th></tr></thead><tbody>
          ${cands.map((r) => `<tr><td class="c"><input type="checkbox" data-port="${E(r.key)}"${S.ticked.has(r.key) ? " checked" : ""}
            aria-label="${EN() ? "Enable" : "Disable"} ${E(r.Switch)} ${E(r.Port)}"/></td><td>${E(r.Switch)}</td><td class="mono">${E(r.Port)}</td>
            <td class="mono">${E(r.Devices)}</td><td>${pill(r.Status)}</td><td>${E(r["Port Profile"])}</td>
            ${EN() ? `<td>${profileSelect(r)}</td>` : ""}<td>${E(r.Description)}</td></tr>`).join("")}
          </tbody></table></div>
        <div class="odp-foot"><span class="muted" data-n></span>
          <button class="btn btn-g" type="button" data-all>Select all</button>
          <button class="btn btn-g" type="button" data-none>Select none</button>
          <button class="btn btn-p" type="button" data-build>Build API calls</button></div>
        <div data-plan></div>`;
      const drawCount = () => {
        b.querySelector("[data-n]").textContent = `${S.ticked.size} of ${cands.length} port(s) ticked`;
        b.querySelector("[data-build]").disabled = !S.ticked.size || S.busy;
      };
      const invalidate = () => {
        if (S.plan) { S.plan = null; delete S.files.plan; refresh(); }
        b.querySelector("[data-plan]").innerHTML = "";
        drawCount();
      };
      b.querySelector("tbody").onchange = (e) => {
        const k = e.target?.dataset?.port;
        const pk = e.target?.dataset?.prof;
        if (k) { if (e.target.checked) S.ticked.add(k); else S.ticked.delete(k); }
        else if (pk) S.choice.set(pk, e.target.value);
        else return;
        invalidate();
      };
      const setAll = (on) => { S.ticked = new Set(on ? cands.map((r) => r.key) : []); $$("[data-port]").forEach((i) => { i.checked = on; }); invalidate(); };
      b.querySelector("[data-all]").onclick = () => setAll(true);
      b.querySelector("[data-none]").onclick = () => setAll(false);
      const bulk = b.querySelector("[data-bulkgo]");
      if (bulk) bulk.onclick = () => {
        const v = b.querySelector("[data-bulk]").value;
        if (!v) return;
        const missed = [];
        for (const r of cands.filter((x) => S.ticked.has(x.key))) {
          const ok = v === INHERIT ? r.__hasDevEntry && r.__inherited !== "disabled" : r.__profiles.some((p) => p.name === v);
          if (!ok) { missed.push(`${r.Switch} ${r.Port}`); continue; }
          S.choice.set(r.key, v);
          const sel = b.querySelector(`[data-prof="${CSS.escape(r.key)}"]`);
          if (sel) sel.value = v;
        }
        if (missed.length) ctx.log(`Not available on ${missed.join(", ")}; those ports keep their own choice`, "info");
        invalidate();
      };

      const drawPlan = () => {
        const { calls, refused } = S.plan;
        const el = b.querySelector("[data-plan]");
        const text = callsText(calls);
        let i = 0;
        el.innerHTML = `<h3>API calls to be made (${calls.length * 2})</h3>
          ${refused.length ? `<div class="alert" style="margin:0 0 .5rem">Left out:
            <ul style="margin:.3rem 0 0 1.1rem;padding:0">${refused.map((r) => `<li>${E(r.Switch)} ${E(r.Port)}: ${E(r.why)}</li>`).join("")}</ul></div>` : ""}
          ${calls.length ? `<div class="odp-calls">${calls.map((c) => `
            <div class="odp-call"><span class="m">${++i}. GET</span> <span class="mono">${E(c.url)}</span>
              <div class="odp-note">Re-reads ${E(c.switch)}'s config; the PUT below is sent only if port_config is unchanged since this plan.</div></div>
            <div class="odp-call put"><span class="m">${++i}. PUT</span> <span class="mono">${E(c.url)}</span>
              <div><strong>${E(c.switch)}</strong></div>
              ${c.changes.map((ch) => `<div class="mono">${E(ch.port)}: ${E(ch.from)} → <strong>${E(ch.to)}</strong>${ch.note ? ` <span class="muted">(${E(ch.note)})</span>` : ""}</div>`).join("")}
              ${c.entries.map((e) => `<div class="mono">+ "${E(e.key)}": ${E(JSON.stringify(e.value))}</div>`).join("")}
              ${c.removed.length ? `<div class="mono">− device entry removed: ${E(c.removed.join(", "))}</div>` : ""}
              ${c.splits.map((s) => `<div class="mono muted">range split: ${E(s)}</div>`).join("")}
              <details><summary class="muted" style="cursor:pointer">Full request body</summary><pre>${E(JSON.stringify(c.body, null, 2))}</pre></details></div>`).join("")}</div>`
            : `<p class="muted">No calls: nothing left to ${verb()}.</p>`}
          <p class="odp-note">The plan is saved in the Plan file. Changing a tick${EN() ? " or a profile" : ""} discards it.</p>
          <div class="odp-foot"><button class="btn btn-g" type="button" data-copy>Copy calls</button>
            <button class="btn btn-d" type="button" data-send${calls.length ? "" : " disabled"}>Approve and send ${calls.length} PUT${calls.length === 1 ? "" : "s"}</button></div>`;
        el.querySelector("[data-copy]").onclick = async () => {
          try { await navigator.clipboard.writeText(text); ctx.log("API calls copied", "ok"); } catch (e) { ctx.log(`Copy failed: ${e.message}`, "err"); }
        };
        el.querySelector("[data-send]").onclick = async () => {
          if (!ctx.access?.canWrite) {
            fail(4, new Error(`Your token cannot make changes in this org (${ctx.access?.label || "permission unknown"}). Nothing was sent.`));
            return;
          }
          const nPorts = calls.reduce((s, c) => s + c.ports.length, 0);
          const what = EN() ? "enable them on the profiles shown" : "set them to the \"disabled\" port profile";
          if (!window.confirm(`Send ${calls.length} PUT call(s) for ${plural(nPorts, "port")} at ${site().name} to ${what}?`
            + `\n\nOrg: ${ctx.orgName}\nYour token: ${ctx.access?.label || "permission unknown"}\n\n${text.slice(0, 1500)}`
            + `${text.length > 1500 ? "\n…" : ""}\n\nThis changes the switch configuration in Mist.`)) return;
          const w = busy(4, "Sending changes…");
          try {
            S.applied = await applyPlan(ctx, calls, { progress: w.progress, cancelled });
          } catch (e) {
            w.end();
            fail(4, e);
            return;
          }
          w.end();
          go(5);
        };
      };

      b.querySelector("[data-build]").onclick = async () => {
        const w = busy(4, "Reading switch configs…");
        try {
          S.plan = await buildPlan(ctx, cands.filter((r) => S.ticked.has(r.key)).map(asRow));
          await saveFile("plan", "mist_oui_ports_PLAN", [
            infoSheet([...baseInfo("Plan (API calls, not yet sent)"), ["Built", new Date().toLocaleString()],
              ["PUT calls", S.plan.calls.length], ["Ports", S.plan.calls.reduce((s, c) => s + c.ports.length, 0)],
              ["Left out", S.plan.refused.map((r) => `${r.Switch} ${r.Port} (${r.why})`).join("; ")]]),
            ctx.xlsx.sheet("API Calls", CALL_COLS, callRows(S.plan.calls)),
            ctx.xlsx.sheet("Ports", cols([...FOUND_COLS.map((c) => c.key), "Requested"]),
              S.plan.calls.flatMap((c) => c.rows.map((r) => ({ ...r, Requested: requestOf(r) })))),
          ]);
        } catch (e) {
          w.end();
          S.plan = null;
          fail(4, e);
          return;
        }
        w.end();
        drawPlan();
      };
      drawCount();
      if (S.plan) drawPlan();
    }

    // ---- 5. Post-change ---------------------------------------------------------------------
    function step5() {
      const b = body(5);
      const applied = [...(S.applied || new Map()).values()];
      const ok = applied.filter((a) => a.result === "Applied").length;
      const failed = applied.filter((a) => /^Failed/.test(a.result)).length;
      const skipped = applied.filter((a) => /^Skipped/.test(a.result)).length;
      b.innerHTML = `
        <div class="metrics">${metric("Ports sent", applied.length)}${metric("Applied", ok, "good")}
          ${metric("Skipped", skipped, skipped ? "warn" : "")}${metric("Failed", failed, failed ? "crit" : "")}</div>
        <div class="odp-wait" data-wait>
          <div><div class="odp-count" data-c>${ok ? S.waitSec : 0}s</div><div class="odp-note">until the post-change inventory</div></div>
          <p class="odp-note" style="flex:1;min-width:220px">Mist pushes the change to the switch, and port stats refresh about once a minute.</p>
          <label><span>Wait (seconds)</span><input type="number" min="0" max="900" data-s value="${S.waitSec}"/></label>
          <button class="btn btn-p" type="button" data-now>Run now</button>
        </div>`;
      let left = ok ? S.waitSec : 0;
      const run = async () => {
        clearInterval(S.timer);
        b.querySelector("[data-wait]")?.remove();
        const w = busy(5, "Reading ports again…");
        try {
          S.post = await inventory(w);
          const changes = applied.map((a) => ({ ...a, Result: a.result,
            __style: a.result === "Applied" ? "green" : /^Failed/.test(a.result) ? "red" : "yellow" }));
          await saveFile("post", "mist_oui_ports_POST_CHANGE", [
            infoSheet([...baseInfo("Post-change inventory"), ["Taken", S.post.taken.toLocaleString()], ["Ports", S.post.rows.length],
              ["Ports sent", applied.length], ["Applied", ok], ["Skipped", skipped], ["Failed", failed]]),
            portsSheet(S.post.rows),
            ctx.xlsx.sheet("Changes Applied", CHANGE_COLS, changes),
            ctx.xlsx.sheet("API Calls", CALL_COLS, callRows(S.plan?.calls || [])),
          ]);
          S.diff = diffInventories(S.pre.rows, S.post.rows, S.applied || new Map());
          const t = S.diff.targeted;
          await saveFile("diff", "mist_oui_ports_DIFF", [
            infoSheet([...baseInfo("Diff"), ["Pre-change taken", S.pre.taken.toLocaleString()],
              ["Post-change taken", S.post.taken.toLocaleString()], ["Ports targeted", t.length],
              [EN() ? "Enabled as planned" : "Disabled as planned", t.filter((r) => r.__ok).length],
              ["Not reflected yet / skipped", t.filter((r) => r.__style === "yellow").length],
              ["Failed", t.filter((r) => r.__style === "red").length], ["Differences", S.diff.differences.length],
              ["Unexpected changes", S.diff.differences.filter((r) => r.Outcome === "Unexpected change").length]]),
            ctx.xlsx.sheet("Targeted Ports", TARGET_COLS, t),
            ctx.xlsx.sheet("Differences", DIFF_COLS, S.diff.differences),
          ]);
        } catch (e) {
          w.end();
          S.post = null;
          S.diff = null;
          fail(5, e);
          b.insertAdjacentHTML("beforeend", '<div class="odp-foot"><button class="btn btn-s" type="button" data-retry>Try again</button></div>');
          b.querySelector("[data-retry]").onclick = () => go(5);
          return;
        }
        w.end();
        go(6);
      };
      b.querySelector("[data-s]").oninput = (e) => {
        S.waitSec = Math.max(0, Math.min(900, Number(e.target.value) || 0));
        left = S.waitSec;
      };
      b.querySelector("[data-now]").onclick = run;
      if (!left) { run(); return; }
      S.timer = setInterval(() => {
        left -= 1;
        const c = b.querySelector("[data-c]");
        if (c) c.textContent = `${Math.max(left, 0)}s`;
        if (left <= 0) run();
      }, 1000);
    }

    // ---- 6. Diff ------------------------------------------------------------------------------
    function step6() {
      const b = body(6);
      const { differences, targeted } = S.diff;
      const unexpected = differences.filter((r) => r.Outcome === "Unexpected change").length;
      const tone = (s) => (s === "green" ? "p-up" : s === "red" ? "p-crit" : s === "yellow" ? "p-down" : "");
      b.innerHTML = `
        <div class="metrics">${metric(EN() ? "Enabled as planned" : "Disabled as planned", targeted.filter((r) => r.__ok).length, "good")}
          ${metric("Not reflected yet / skipped", targeted.filter((r) => r.__style === "yellow").length, "warn")}
          ${metric("Failed", targeted.filter((r) => r.__style === "red").length, targeted.some((r) => r.__style === "red") ? "crit" : "")}
          ${metric("Unexpected changes", unexpected, unexpected ? "crit" : "")}</div>
        ${targeted.length ? `<div><h3>Ports you ${EN() ? "enabled" : "disabled"}</h3><div class="res-scroll"><table class="ap-table"><thead><tr>
          <th>Switch</th><th>Port</th><th>Status</th><th>Profile</th><th>OUI MACs after</th><th>Verdict</th></tr></thead><tbody>
          ${targeted.map((r) => `<tr><td>${E(r.Switch)}</td><td class="mono">${E(r.Port)}</td>
            <td>${pill(r["Status Before"])} → ${pill(r["Status After"])}</td>
            <td>${E(r["Profile Before"] || "-")} → <strong>${E(r["Profile After"] || "-")}</strong></td>
            <td class="mono">${E(r["OUI MACs After"])}</td>
            <td><span class="pill ${tone(r.__style)}">${E(r.Verdict)}</span></td></tr>`).join("")}
          </tbody></table></div></div>` : ""}
        <div><h3>Every difference, pre → post</h3>
        ${differences.length ? `<div class="res-scroll"><table class="ap-table"><thead><tr>
          <th>Switch</th><th>Port</th><th>Field</th><th>Before</th><th>After</th><th>Outcome</th></tr></thead><tbody>
          ${differences.slice(0, 1000).map((r) => `<tr><td>${E(r.Switch)}</td><td class="mono">${E(r.Port)}</td>
            <td>${E(r.Field)}</td><td>${E(r.Before)}</td><td>${E(r.After)}</td>
            <td><span class="pill ${tone(r.__style)}">${E(r.Outcome)}</span></td></tr>`).join("")}
          </tbody></table></div>` : '<p class="muted" style="margin:0">No differences between the two inventories.</p>'}</div>
        <p class="odp-note">Learned MACs come from Mist's last hour of wired clients, so a disabled device can still be listed for a while.</p>
        <div class="odp-foot">
          <button class="btn btn-s" type="button" data-again>Run the post-change check again</button>
          <button class="btn btn-p" type="button" data-new>Start over</button></div>`;
      b.querySelector("[data-again]").onclick = () => { S.post = null; S.diff = null; delete S.files.post; delete S.files.diff; go(5); };
      b.querySelector("[data-new]").onclick = () => $("#odpReset").click();
    }

    // ---- start ---------------------------------------------------------------------------
    refresh();
    try {
      S.sites = (await ctx.listSites()).filter((s) => s && s.id);
      S.sitesById = Object.fromEntries(S.sites.map((s) => [s.id, s]));
    } catch (e) {
      go(1);
      fail(1, new Error(`Could not list sites: ${e.message}`));
      return;
    }
    go(1);
  },

  // mount() owns the view; run() exists so the tool shape stays uniform.
  async run() {
    return { rendered: true };
  },
};
