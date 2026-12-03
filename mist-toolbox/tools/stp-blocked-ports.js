// stp-blocked-ports.js — STP Blocks, Loops & DDoS, a built-in Mist Provision Box tool (read-only).
//
// At one site or every site in the org, over the look-back (default 7 days), lists:
//   * every switch port that went into spanning-tree blocking (discarding), and
//     why: BPDU guard, loop protect, root protect, or an alternate / backup role
//   * every Mist loop event / alarm: a switch port loop detected (loop-detect
//     frames came back) and a fabric loop (EVPN loop detection, duplicate MAC,
//     MAC move limit)
//   * every DDoS protection violation (a control-plane protocol policer was
//     exceeded), per switch, with the protocol group
// Loop and DDoS findings with no port named are listed once per switch as
// "(switch-wide)". A "...CLEAR" event after the last violation marks it cleared.
//
// In a Mist EVPN fabric no port should ever be an STP alternate or backup: one
// that is has another STP-speaking switch plugged into it (usually into an
// access port). Those ports are listed and flagged as problems, not hidden.
//
// Sources (all GET, nothing is changed in Mist):
//   /sites/{s}/devices/events/count?distinct=type   which switch event types happened (look-back)
//   /sites/{s}/devices/events/search?type=…        the STP / BPDU / loop / DDoS events
//   /sites/{s}/alarms/search                       STP / BPDU / loop / DDoS alarms over the look-back
//   /sites/{s}/stats/ports/search                  STP state and role NOW, LLDP neighbour
//   /sites/{s}/stats/devices?type=switch           switch names, models, VC members
//   /sites/{s}/devices?type=switch                 device-level port_config / port_usages
//   /sites/{s}/setting/derived                     site + template port_usages and switch rules
//   /const/device_events, /const/alarm_defs        readable names (optional)
//
// Mist's exact STP / loop / DDoS event and alarm type names are not checked on
// live hardware: the tool asks Mist which switch event types happened and keeps
// the ones whose name matches the patterns below, so it does not depend on
// fixed names. The Summary sheet lists the type keys it found.

import { norm_mac, norm_port, first, harvestPortConfig, fpcFromPort, portStatus } from "../lib/switchports.js";

// ---- Pure helpers (exported for tests) -----------------------------------------------------

/** An event / alarm type (or text) about spanning tree. */
export const STP_EVENT_RE = /STP|SPANNING|BPDU|ROOT[_ -]?PROTECT|ROOT[_ -]?INC/i;
/** ... about a loop (any kind; not loopback). */
export const LOOP_EVENT_RE = /LOOP(?!BACK)/i;
/** ... about a loop through the EVPN fabric. Plain MAC moves are left out: roaming clients cause them. */
export const FABRIC_LOOP_RE = /FABRIC[_ -]?LOOP|EVPN[\w -]*LOOP|LOOP[\w -]*EVPN|DUP(?:LICATE)?[_ -]?MAC|MAC[_ -]?MOVE[_ -]?LIMIT|MAC[_ -]?FLAP/i;
/** ... about DDoS protection (control-plane protocol policers). */
export const DDOS_RE = /DDOS/i;
/** Wording that says a port was blocked (not only, say, a topology change). */
const BLOCK_RE = /BLOCK|DISCARD|ALTERNATE|BACKUP|INCONSIST|[-_ ]INC\b|PREVENT/i;
/** Wording that says a loop / violation ended. */
const CLEAR_RE = /CLEAR|RECOVER|RESOLVED|NO[_ -]?LONGER|_OK\b|_END\b/i;
/** Switch port names (and LAGs), with or without a unit (ge-0/0/1.0). */
const PORT_RE = /\b(?:(?:ge|xe|et|mge|te|fe)-\d+\/\d+\/\d+|ae\d+)(?:\.\d+)?\b/gi;

const arr = (v) => (Array.isArray(v) ? v : v === null || v === undefined || v === "" ? [] : [v]);
const uniq = (a) => [...new Set(a.map((x) => String(x)).filter(Boolean))];
const num = (v) => (v === null || v === undefined || v === "" || Number.isNaN(Number(v)) ? null : Number(v));

/** ge-0/0/1.0 -> ge-0/0/1, lowercase. */
export const basePort = (p) => norm_port(p).replace(/\.\d+$/, "");

/** Every distinct port name in a piece of text. */
export function portsInText(text) {
  return uniq((String(text ?? "").match(PORT_RE) || []).map(basePort));
}

/** Is this event / alarm about STP, a loop or DDoS, from its type and text? */
export const isRelevant = (type, text = "") => [STP_EVENT_RE, LOOP_EVENT_RE, FABRIC_LOOP_RE, DDOS_RE]
  .some((re) => re.test(String(type || "")) || re.test(String(text || "")));
export const isStpRecord = isRelevant;

/** Does this event / alarm say the loop / violation ended? */
export const isClear = (type, text = "") => CLEAR_RE.test(String(type || ""))
  || /\b(cleared|recovered|no longer|is ok)\b/i.test(String(text || ""));

// Reasons, worst first. `problem` marks the ones that mean something is wrong.
// `family` groups them: STP (port blocked), Loop, DDoS.
export const REASONS = {
  fabricLoop: { order: 1, family: "Loop", label: "Fabric loop (EVPN)", problem: true,
    note: "A loop through the EVPN fabric: the same MACs learned from more than one place "
      + "(EVPN loop detection, duplicate MAC or MAC move limit)" },
  loopDetect: { order: 2, family: "Loop", label: "Loop detected", problem: true,
    note: "The switch's loop-detect frames came back in: a loop on, or behind, this port" },
  bpdu: { order: 3, family: "STP", label: "BPDU guard", problem: true,
    note: "BPDUs arrived on a port that must not see them (edge / BPDU guard): a switch is plugged in here" },
  loop: { order: 4, family: "STP", label: "Loop protect", problem: true,
    note: "The port stopped receiving BPDUs and loop protect blocked it: a unidirectional link or a loop" },
  root: { order: 5, family: "STP", label: "Root protect", problem: true,
    note: "A superior BPDU arrived (something tried to become root) and root protect blocked the port" },
  alternate: { order: 6, family: "STP", label: "Alternate / backup role", problem: true,
    note: "A Mist EVPN fabric has no STP alternates: another STP switch is attached to this port" },
  ddos: { order: 7, family: "DDoS", label: "DDoS violation", problem: true,
    note: "A DDoS protection (control-plane) policer was exceeded for a protocol: often a loop or broadcast "
      + "storm, or a flood of that protocol" },
  blocking: { order: 8, family: "STP", label: "Blocking (other)", problem: false,
    note: "STP put the port in blocking / discarding" },
};

/** The reason key for an event / alarm / stat, from its type, text, state and role. */
export function classify({ type = "", text = "", state = "", role = "" } = {}) {
  const t = `${type} ${text}`;
  if (DDOS_RE.test(t)) return "ddos";
  if (FABRIC_LOOP_RE.test(t)) return "fabricLoop";
  if (/BPDU/i.test(t)) return "bpdu";
  if (/LOOP[_ -]?(PROTECT|INC)/i.test(t)) return "loop";
  if (/ROOT[_ -]?(PROTECT|INC|PREVENT)/i.test(t) || /root[-_ ]?prevent/i.test(role)) return "root";
  if (/ALTERNATE|BACKUP/i.test(t) || /alternate|backup/i.test(role)) return "alternate";
  if (LOOP_EVENT_RE.test(t)) return "loopDetect";
  if (/block|discard/i.test(state) || BLOCK_RE.test(t)) return "blocking";
  return "";
}

/** Short detail from event text: DDoS protocol group, FPC, VLAN. */
export function detailsInText(text) {
  const s = String(text ?? "");
  const out = [];
  const proto = /protocol(?:\s+group)?\s+([A-Za-z0-9_-]+(?::[A-Za-z0-9_-]+)?)/i.exec(s);
  if (proto) out.push(`protocol ${proto[1]}`);
  const fpc = /\bfpc\s*(\d+)/i.exec(s);
  if (fpc) out.push(`FPC ${fpc[1]}`);
  const vlan = /\bvlan[\s:=]+([A-Za-z0-9_.-]+)/i.exec(s);
  if (vlan) out.push(`VLAN ${vlan[1]}`);
  return out;
}

/** A port's STP state / role from Mist port stats means it is blocking now. */
export function blockingNow(p) {
  const state = String(first(p || {}, ["stp_state"]) || "");
  const role = String(first(p || {}, ["stp_role"]) || "");
  return /block|discard/i.test(state) || /alternate|backup|prevent/i.test(role) || /-inc\b|inconsist/i.test(`${state} ${role}`);
}

/** Compare ge-0/0/9 before ge-0/0/10; named interfaces after numbered ones. */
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

/** Rows of a Mist `count?distinct=…` reply: [{ key, count }]. */
export function countRows(v) {
  const rows = Array.isArray(v) ? v : arr(v?.results);
  return rows.map((r) => ({ key: String(r?.type ?? r?.key ?? ""), count: num(r?.count) ?? 0 })).filter((r) => r.key);
}

/** A /const list (array of {key, display} or an object keyed by type) -> Map type -> display. */
export function constNames(raw) {
  const out = new Map();
  if (Array.isArray(raw)) {
    for (const d of raw) if (d?.key) out.set(String(d.key), d.display || d.name || d.key);
  } else if (raw && typeof raw === "object") {
    for (const [k, d] of Object.entries(raw)) out.set(k, (d && (d.display || d.name)) || k);
  }
  return out;
}

// ---- Switch / port context (same logic as the OUI Device Finder) ---------------------------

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

function matchingRule(derived, dev) {
  const sm = derived?.switch_matching;
  if (!sm || sm.enable === false || !Array.isArray(sm.rules)) return null;
  return sm.rules.find((r) => ruleMatches(r, dev)) || null;
}

/** Every MAC (switch, VC, member) -> switch record, for one site. */
export function indexSiteSwitches(devStats, devConfigs) {
  const byMac = new Map();
  const cfgByMac = new Map();
  for (const c of devConfigs || []) {
    const m = norm_mac(c?.mac);
    if (m) cfgByMac.set(m, c);
  }
  const switches = [];
  const add = (sw) => { switches.push(sw); byMac.set(sw.mac, sw); };
  for (const st of devStats || []) {
    const mac = norm_mac(st?.mac);
    if (!mac) continue;
    const cfg = cfgByMac.get(mac) || {};
    const members = new Map();
    for (const mod of st.module_stat || []) {
      const fpc = num(mod?.fpc_idx ?? mod?._idx ?? mod?.idx ?? mod?.fpc);
      if (fpc !== null) members.set(fpc, { mac: norm_mac(mod.mac), model: mod.model || "", role: mod.vc_role || "" });
    }
    const sw = { mac, name: st.name || cfg.name || st.hostname || mac, model: st.model || cfg.model || "",
      role: cfg.role || st.role || "", cfg, members, vc: members.size > 1 };
    add(sw);
    if (norm_mac(st.vc_mac)) byMac.set(norm_mac(st.vc_mac), sw);
    for (const m of members.values()) if (m.mac && !byMac.has(m.mac)) byMac.set(m.mac, sw);
    for (const m of arr(cfg.virtual_chassis?.members)) {
      const mm = norm_mac(m?.mac);
      if (mm && !byMac.has(mm)) byMac.set(mm, sw);
    }
  }
  for (const [mac, cfg] of cfgByMac) {
    if (!byMac.has(mac)) add({ mac, name: cfg.name || mac, model: cfg.model || "", role: cfg.role || "", cfg, members: new Map(), vc: false });
  }
  return { switches, byMac };
}

/** `${switchMac}|${port}` -> port_config record (device over switch rule). */
export function sitePortConfigs(switches, derived) {
  const out = new Map();
  for (const sw of switches) {
    const merged = { ...(derived?.port_usages || {}), ...(sw.cfg?.port_usages || {}) };
    const rule = matchingRule(derived, { name: sw.cfg?.name || sw.name, model: sw.cfg?.model || sw.model, role: sw.cfg?.role || sw.role });
    if (rule?.port_config) harvestPortConfig({ port_config: rule.port_config, port_usages: merged }, sw.mac, out);
    if (sw.cfg?.port_config) harvestPortConfig({ port_config: sw.cfg.port_config, port_usages: merged }, sw.mac, out);
  }
  return out;
}

// ---- Building the report -------------------------------------------------------------------

/** One STP event / alarm, normalised: one entry per (switch, port) it names. */
export function eventHits(e, kind) {
  const type = String(e?.type || "");
  const text = [e?.text, ...arr(e?.reasons), e?.note].filter(Boolean).join(" ");
  const ts = num(e?.timestamp);
  const last = num(e?.last_seen) ?? ts;
  const macs = uniq([...arr(e?.mac), ...arr(e?.device_mac), ...arr(e?.switches), ...arr(e?.macs)].map(norm_mac));
  const ports = uniq([...arr(e?.port_id), ...arr(e?.port_ids), ...arr(e?.ports)].map(basePort).concat(portsInText(text)));
  const reason = classify({ type, text });
  const base = { kind, type, text, ts, last, reason, cleared: isClear(type, text), details: detailsInText(text),
    count: kind === "Alarm" ? num(e?.count) ?? 1 : 1,
    hostnames: uniq(arr(e?.hostnames).concat(arr(e?.device_name))), raw: e };
  if (!ports.length) return [{ ...base, mac: macs[0] || "", port: "" }];
  // An alarm naming several switches and the same number of ports pairs them up;
  // otherwise every port goes to the one switch (or to no switch when unclear).
  if (macs.length > 1 && macs.length === ports.length) return ports.map((port, i) => ({ ...base, mac: macs[i], port }));
  return ports.map((port) => ({ ...base, mac: macs.length === 1 ? macs[0] : "", port }));
}

export const SWITCH_WIDE = "(switch-wide)";

export const PORT_COLUMNS = [
  { header: "Site", key: "site", width: 20 },
  { header: "Switch", key: "switch", width: 22 },
  { header: "Model", key: "model", width: 14 },
  { header: "VC Member", key: "member", width: 10 },
  { header: "Port", key: "port", width: 13 },
  { header: "Port Description", key: "desc", width: 26 },
  { header: "Port Profile", key: "profile", width: 18 },
  { header: "Category", key: "family", width: 12 },
  { header: "Reason", key: "reason", width: 24 },
  { header: "Problem", key: "problem", width: 8 },
  { header: "Active Now", key: "now", width: 18 },
  { header: "STP State Now", key: "state", width: 12 },
  { header: "STP Role Now", key: "role", width: 12 },
  { header: "Port Status", key: "status", width: 10 },
  { header: "First Seen", key: "firstSeen", width: 19 },
  { header: "Last Seen", key: "lastSeen", width: 19 },
  { header: "Last Cleared", key: "lastClear", width: 19 },
  { header: "Events", key: "events", width: 8 },
  { header: "Event Types", key: "types", width: 26, wrap: true },
  { header: "Detail", key: "detail", width: 26, wrap: true },
  { header: "LLDP Neighbor", key: "lldpName", width: 20 },
  { header: "LLDP Neighbor Port", key: "lldpPort", width: 16 },
  { header: "LLDP Neighbor MAC", key: "lldpMac", width: 18 },
  { header: "Found By", key: "sources", width: 16 },
  { header: "Note", key: "note", width: 46, wrap: true },
];

const PREVIEW_KEYS = ["site", "switch", "port", "family", "reason", "problem", "now", "lastSeen", "events", "lldpName", "detail"];

export const EVENT_COLUMNS = [
  { header: "Time", key: "time", width: 19 },
  { header: "Site", key: "site", width: 20 },
  { header: "Switch", key: "switch", width: 22 },
  { header: "Port", key: "port", width: 12 },
  { header: "Source", key: "kind", width: 8 },
  { header: "Category", key: "family", width: 10 },
  { header: "Type", key: "type", width: 28 },
  { header: "Name", key: "name", width: 28 },
  { header: "Reason", key: "reason", width: 22 },
  { header: "Set / Clear", key: "phase", width: 9 },
  { header: "Count", key: "count", width: 7 },
  { header: "Detail", key: "detail", width: 22, wrap: true },
  { header: "Text", key: "text", width: 60, wrap: true },
];

const fmtHex = (m) => (m && m.length === 12 ? m.match(/../g).join(":") : m || "");
const defaultTime = (t) => (t ? new Date(Number(t) * (Number(t) > 1e12 ? 1 : 1000)).toISOString().replace("T", " ").slice(0, 19) : "");
const maxN = (a, b) => (b === null ? a : a === null ? b : Math.max(a, b));
const minN = (a, b) => (b === null ? a : a === null ? b : Math.min(a, b));

/**
 * One site's rows. `hits` come from eventHits(); `ports` are Mist port stats.
 * Returns { rows, events } — rows one per (switch, port), events one per hit.
 * Loop / DDoS hits with no port become one "(switch-wide)" row per switch;
 * STP hits with no port (e.g. a topology change) go to the events list only.
 */
export function buildSiteRows({ siteName, hits, ports, devStats, devConfigs, derived, names = new Map(), fmtTime = defaultTime }) {
  const { switches, byMac } = indexSiteSwitches(devStats, devConfigs);
  const configs = sitePortConfigs(switches, derived || {});
  const canon = (mac) => byMac.get(norm_mac(mac))?.mac || norm_mac(mac);
  const swName = (mac, fallback = "") => byMac.get(norm_mac(mac))?.name || fallback || fmtHex(norm_mac(mac));

  const stats = new Map();
  for (const p of ports || []) {
    const k = `${canon(p?.mac || p?.device_mac)}|${basePort(p?.port_id)}`;
    stats.set(k, { ...(stats.get(k) || {}), ...p });
  }

  const found = new Map(); // key -> entry
  const entry = (swMac, port) => {
    const key = `${swMac}|${port}`;
    if (!found.has(key)) {
      found.set(key, { swMac, port, reasons: new Set(), types: new Set(), sources: new Set(), details: new Set(),
        events: 0, first: null, last: null, lastSet: null, lastClear: null, hostnames: new Set() });
    }
    return found.get(key);
  };

  const events = [];
  for (const h of hits || []) {
    const swMac = h.mac ? canon(h.mac) : "";
    const r = REASONS[h.reason];
    events.push({
      ts: h.ts, time: fmtTime(h.ts), site: siteName, switch: swMac ? swName(swMac, h.hostnames[0]) : h.hostnames.join(", "),
      port: h.port, kind: h.kind, family: r?.family || "", type: h.type, name: names.get(h.type) || "", reason: r?.label || "",
      phase: r && r.family !== "STP" ? (h.cleared ? "clear" : "set") : "", count: h.count, detail: h.details.join(", "), text: h.text,
    });
    if (!r) continue; // not a block, loop or violation (e.g. a topology change)
    if (!h.port && r.family === "STP") continue; // a port block that names no port
    const e = entry(swMac, h.port || SWITCH_WIDE);
    e.reasons.add(h.reason);
    e.types.add(h.type);
    e.sources.add(h.kind);
    for (const d of h.details) e.details.add(d);
    for (const n of h.hostnames) e.hostnames.add(n);
    e.first = minN(e.first, h.ts);
    e.last = maxN(e.last, h.last);
    if (h.cleared) e.lastClear = maxN(e.lastClear, h.last);
    else {
      e.events += h.count;
      e.lastSet = maxN(e.lastSet, h.last);
    }
  }
  for (const [key, p] of stats) {
    if (!blockingNow(p)) continue;
    const e = entry(key.slice(0, key.indexOf("|")), key.slice(key.indexOf("|") + 1));
    const r = classify({ state: first(p, ["stp_state"]) || "", role: first(p, ["stp_role"]) || "" }) || "blocking";
    e.reasons.add(r);
    e.sources.add("Port stats");
  }

  const rows = [];
  for (const e of found.values()) {
    const sw = byMac.get(e.swMac) || { mac: e.swMac, name: e.swMac ? fmtHex(e.swMac) : [...e.hostnames].join(", ") || "(switch not named)", model: "", members: new Map(), vc: false };
    const wide = e.port === SWITCH_WIDE;
    const p = wide ? {} : stats.get(`${e.swMac}|${e.port}`) || {};
    const hasStats = Object.keys(p).length > 0;
    const cfg = wide ? {} : configs.get(`${e.swMac}|${e.port}`) || {};
    const fpc = wide ? null : fpcFromPort(e.port);
    const member = fpc !== null ? sw.members.get(fpc) : null;
    const keys = [...e.reasons].sort((a, b) => REASONS[a].order - REASONS[b].order);
    const families = uniq(keys.map((k) => REASONS[k].family));
    const problem = keys.some((k) => REASONS[k].problem);
    const stpRow = families.includes("STP");
    const otherRow = families.some((f) => f !== "STP");
    const blocked = stpRow && blockingNow(p);
    const cleared = e.lastClear !== null && e.lastClear >= (e.lastSet ?? 0);
    const now = [];
    if (stpRow) now.push(!hasStats ? "STP: unknown" : blocked ? "STP: blocking" : "STP: recovered");
    if (otherRow) now.push(cleared ? "cleared" : e.lastClear === null ? "no clear event" : "not cleared");
    const notes = keys.map((k) => REASONS[k].note);
    if (!wide && !hasStats) notes.push("no port stats now (switch offline, or port not reported)");
    if (!e.swMac) notes.push("the event did not say which switch");
    const role = first(p, ["stp_role"]) || "";
    if (/^root$/i.test(role) && !/uplink|evpn/i.test(first(p, ["port_usage", "usage"]) || cfg.usage || "")) {
      notes.push("this port is the STP root port: the root bridge is reached through it");
    }
    rows.push({
      site: siteName,
      switch: sw.name,
      model: member?.model || sw.model || "",
      member: sw.vc && fpc !== null ? `FPC ${fpc}${member?.role ? ` (${member.role})` : ""}` : "",
      port: e.port,
      desc: first(p, ["port_desc", "description", "desc"]) || cfg.description || "",
      profile: first(p, ["port_usage", "usage"]) || cfg.usage || "",
      family: families.join(" + "),
      reason: keys.map((k) => REASONS[k].label).join(" + "),
      problem: problem ? "yes" : "no",
      now: now.join("; "),
      state: first(p, ["stp_state"]) || "",
      role,
      status: hasStats ? portStatus(p.up === undefined ? null : p.up, p.disabled) : "",
      firstSeen: fmtTime(e.first),
      lastSeen: fmtTime(e.last),
      lastClear: fmtTime(e.lastClear),
      events: e.events || "",
      types: [...e.types].map((t) => names.get(t) || t).join(", "),
      detail: [...e.details].join(", "),
      lldpName: first(p, ["neighbor_system_name"]) || "",
      lldpPort: first(p, ["neighbor_port_desc", "neighbor_port_id"]) || "",
      lldpMac: p.neighbor_mac ? fmtHex(norm_mac(p.neighbor_mac)) : "",
      sources: [...e.sources].join(" + "),
      note: notes.join("; "),
      __reasons: keys,
      __now: blocked,
      __active: blocked || (otherRow && !cleared),
      __style: problem ? "red" : blocked ? "yellow" : undefined,
      __worst: REASONS[keys[0]].order,
    });
  }
  rows.sort((a, b) => a.switch.localeCompare(b.switch) || comparePorts(a.port, b.port));
  return { rows, events };
}

// ---- The tool ------------------------------------------------------------------------------

const DURATION_S = { "1d": 86400, "3d": 259200, "7d": 604800 };

export default {
  id: "stp-blocked-ports",
  name: "STP, Loop & DDoS Events",
  description: "Read-only. At one site or every site, over the last 7 days (or less), lists every switch port that "
    + "went into spanning-tree blocking (BPDU guard, loop protect, root protect, alternate / backup role), every "
    + "Mist loop event (switch port loop detected, EVPN fabric loop) and every DDoS protection violation, with "
    + "whether it is still active and the LLDP neighbour. In a Mist EVPN fabric an alternate port means another "
    + "STP switch is plugged in, so those are flagged as problems.",
  tag: "Mist API",
  needs: { mistToken: true, org: true },
  scope: "site",
  params: [
    { id: "duration", label: "Look back", type: "select", default: "7d",
      options: [
        { value: "7d", label: "Last 7 days" },
        { value: "3d", label: "Last 3 days" },
        { value: "1d", label: "Last day" },
      ],
      hint: "How far back to read Mist's switch events and alarms. Ports in STP blocking right now are always listed." },
  ],

  async run(ctx) {
    const { log } = ctx;
    const duration = DURATION_S[ctx.params?.duration] ? ctx.params.duration : "7d";
    const end = Math.trunc(Date.now() / 1000);
    const win = { start: end - DURATION_S[duration], end };
    const scope = await ctx.targetSites();
    const sites = scope.sites;
    log(`Scope: ${scope.label}, look back ${duration}`, "info");

    // Readable names (optional).
    const names = new Map();
    for (const path of ["/const/device_events", "/const/alarm_defs"]) {
      try { for (const [k, v] of constNames(await ctx.mistGet(path))) names.set(k, v); } catch (e) {
        log(`${path} unavailable, showing type keys (${e.message})`, "info");
      }
    }

    const failed = [];
    const typesSeen = new Set();
    const all = [];
    const allEvents = [];
    let done = 0;
    ctx.progress(0, sites.length, "Sites");

    await ctx.pool(ctx.POOL_LIMIT, sites.map((site) => async () => {
      if (ctx.signal?.aborted) return;
      const name = site.name || site.id;
      const soft = (what, p, fallback) => p.catch((e) => { log(`${name}: ${what} unavailable (${e.message})`, "err"); failed.push({ site: name, error: `${what}: ${e.message}` }); return fallback; });
      try {
        // 1. Which STP / loop / DDoS switch event types happened here, then those events.
        const hits = [];
        let counts = null;
        try {
          counts = countRows(await ctx.mistGet(`/sites/${site.id}/devices/events/count`,
            { distinct: "type", device_type: "switch", ...win, limit: 1000 }));
        } catch (e) {
          log(`${name}: event type count unavailable (${e.message}); reading all switch events`, "info");
        }
        if (counts) {
          const wanted = counts.filter((c) => isRelevant(c.key) || isRelevant(names.get(c.key))).map((c) => c.key);
          for (const t of wanted) {
            typesSeen.add(t);
            const evs = await ctx.searchAll(`/sites/${site.id}/devices/events/search`, { type: t, device_type: "switch", ...win, limit: 1000 });
            for (const ev of arr(evs)) hits.push(...eventHits(ev, "Event"));
          }
        } else {
          const evs = await ctx.searchAll(`/sites/${site.id}/devices/events/search`, { device_type: "switch", ...win, limit: 1000 });
          for (const ev of arr(evs)) {
            if (!isRelevant(ev?.type, ev?.text)) continue;
            typesSeen.add(String(ev.type || ""));
            hits.push(...eventHits(ev, "Event"));
          }
        }
        // 2. Alarms, 3. port stats, 4. switch context.
        const [alarms, ports, devStats, devConfigs, derived] = await Promise.all([
          soft("alarms", ctx.searchAll(`/sites/${site.id}/alarms/search`, { ...win, limit: 1000 }), []),
          soft("port stats", ctx.searchAll(`/sites/${site.id}/stats/ports/search`, { device_type: "switch", limit: 1000 }), []),
          soft("switch stats", ctx.getAll(`/sites/${site.id}/stats/devices`, { type: "switch" }), []),
          soft("switch config", ctx.getAll(`/sites/${site.id}/devices`, { type: "switch" }), []),
          ctx.mistGet(`/sites/${site.id}/setting/derived`).catch(() => ({})),
        ]);
        for (const a of arr(alarms)) {
          const text = [a?.text, ...arr(a?.reasons)].join(" ");
          if (!isRelevant(a?.type, text) && !isRelevant(names.get(a?.type))) continue;
          typesSeen.add(String(a.type || ""));
          hits.push(...eventHits(a, "Alarm"));
        }
        const { rows, events } = buildSiteRows({ siteName: name, hits, ports, devStats, devConfigs, derived,
          names, fmtTime: ctx.fmtTime || defaultTime });
        all.push(...rows);
        allEvents.push(...events);
        log(`${name}: ${rows.length} finding(s), ${events.length} event(s)/alarm(s)`, rows.some((r) => r.problem === "yes") ? "err" : "ok");
      } catch (e) {
        failed.push({ site: name, error: e.message });
        log(`${name}: ${e.message}`, "err");
      }
      ctx.progress(++done, sites.length, name);
    }));
    if (ctx.signal?.aborted) throw new Error("Cancelled.");

    all.sort((a, b) => a.__worst - b.__worst || a.site.localeCompare(b.site) || a.switch.localeCompare(b.switch) || comparePorts(a.port, b.port));
    allEvents.sort((a, b) => (b.ts || 0) - (a.ts || 0));

    const count = (fn) => all.filter(fn).length;
    const has = (r, k) => r.__reasons.includes(k);
    const switchCount = new Set(all.map((r) => `${r.site}|${r.switch}`)).size;
    const siteCount = new Set(all.map((r) => r.site)).size;
    const stpPorts = count((r) => r.__reasons.some((k) => REASONS[k].family === "STP"));
    const stillNow = count((r) => r.__now);
    const alternates = count((r) => has(r, "alternate"));
    const loops = count((r) => has(r, "loopDetect"));
    const fabricLoops = count((r) => has(r, "fabricLoop"));
    const ddos = count((r) => has(r, "ddos"));
    const ddosSwitches = new Set(all.filter((r) => has(r, "ddos")).map((r) => `${r.site}|${r.switch}`)).size;

    const reasonKeys = Object.keys(REASONS);
    const bySite = new Map(sites.map((s) => [s.name || s.id,
      { site: s.name || s.id, rows: 0, now: 0, events: 0, ...Object.fromEntries(reasonKeys.map((k) => [k, 0])) }]));
    for (const r of all) {
      const s = bySite.get(r.site);
      if (!s) continue;
      s.rows += 1;
      if (r.__now) s.now += 1;
      for (const k of r.__reasons) s[k] += 1;
    }
    for (const e of allEvents) if (bySite.has(e.site)) bySite.get(e.site).events += 1;
    const siteRows = [...bySite.values()]
      .map((s) => ({ ...s, __style: reasonKeys.some((k) => REASONS[k].problem && s[k]) ? "red" : s.rows ? "yellow" : undefined }))
      .sort((a, b) => b.rows - a.rows || a.site.localeCompare(b.site));
    const siteCols = [
      { header: "Site", key: "site", width: 24 },
      { header: "Findings", key: "rows", width: 9 },
      { header: "STP Blocking Now", key: "now", width: 10 },
      ...reasonKeys.map((k) => ({ header: REASONS[k].label, key: k, width: 11 })),
      { header: "Events / Alarms", key: "events", width: 10 },
    ];

    const sumCols = [{ header: "Item", key: "k", width: 34 }, { header: "Value", key: "v", width: 70, wrap: true }];
    const sum = [
      { k: "Org", v: ctx.orgName || "" },
      { k: "Scope", v: scope.label },
      { k: "Look back", v: `${duration} (${defaultTime(win.start)} to ${defaultTime(win.end)} UTC)` },
      { k: "Sites searched", v: sites.length },
      { k: "Findings (rows)", v: all.length },
      { k: "Ports that went into STP blocking", v: stpPorts },
      { k: "Still in STP blocking now", v: stillNow },
      { k: "Alternate / backup ports (foreign STP switch)", v: alternates },
      { k: "Switch port loops detected", v: loops },
      { k: "Fabric loops (EVPN)", v: fabricLoops },
      { k: "DDoS violations (rows / switches)", v: `${ddos} / ${ddosSwitches}` },
      { k: "Loops / DDoS not cleared", v: count((r) => r.__active && !r.__now) },
      { k: "Switches / sites affected", v: `${switchCount} / ${siteCount}` },
      { k: "Events / alarms read", v: allEvents.length },
      { k: "Events with no port or switch row", v: allEvents.filter((e) => !e.reason || (!e.port && e.family === "STP")).length },
      { k: "Event / alarm types found", v: [...typesSeen].filter(Boolean).sort().map((t) => (names.get(t) ? `${t} (${names.get(t)})` : t)).join(", ") || "none" },
      { k: "Row colours", v: "red: a problem (loop, fabric loop, DDoS violation, BPDU guard, loop / root protect, alternate / backup role); "
        + "yellow: other STP blocking, still blocking now" },
      { k: "Active Now", v: "STP rows: from the port's STP state in Mist port stats now. Loop / DDoS rows: \"cleared\" when a clear "
        + "event came after the last violation, \"no clear event\" when Mist sent none (it may still have ended)." },
      { k: "Note", v: "Mist records a block, loop or violation only when the switch reports an event or alarm; STP blocking right "
        + "now is read from port stats. Anything that came and went without Mist raising an event cannot be seen over REST." },
      ...failed.map((f) => ({ k: `Failed: ${f.site}`, v: f.error, __style: "red" })),
    ];

    const summary = `${all.length} finding(s) on ${switchCount} switch(es) across ${siteCount} site(s) in ${duration}: `
      + `${stpPorts} STP-blocked port(s) (${stillNow} still blocking, ${alternates} alternate/backup), `
      + `${loops} port loop(s), ${fabricLoops} fabric loop(s), ${ddos} DDoS violation(s)`
      + (failed.length ? `; ${failed.length} problem(s) reading Mist` : "");
    log(summary, failed.length ? "err" : "ok");
    return {
      summary,
      filename: ctx.stampedName("mist_stp_loop_ddos", scope.fileLabel, "xlsx"),
      sheets: [
        ctx.xlsx.sheet("Findings", PORT_COLUMNS, all, { tabColor: "C00000" }),
        ctx.xlsx.sheet("By Site", siteCols, siteRows),
        ctx.xlsx.sheet("Events", EVENT_COLUMNS, allEvents),
        ctx.xlsx.sheet("Summary", sumCols, sum, { autofilter: false }),
      ],
      // The screen shows the columns that say what and where; the .xlsx has them all.
      preview: { title: "STP blocks, loops and DDoS violations",
        columns: PORT_COLUMNS.filter((c) => PREVIEW_KEYS.includes(c.key)), rows: all },
    };
  },
};
