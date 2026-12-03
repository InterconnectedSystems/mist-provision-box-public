// Disable Down Switch Ports - a built-in Mist Provision Box tool. MAKES CHANGES.
//
// It needs a write-capable (admin) token: it PUTs the device port_config, and
// reads the port list over the switch CLI. It walks through six steps:
//
//   1. Sites        pick one site or several (never the whole org)
//   2. Switches     the CONNECTED switches and virtual chassis at those sites
//   3. Pre-change   inventory of every port: status, profile, speed/duplex,
//                   description, learned MACs  -> PRE_CHANGE .xlsx
//                   The full port list comes from the switch itself
//                   (`show chassis hardware` + `show interfaces terse`), so
//                   unconfigured ports and EMPTY SFP CAGES (no optic: Junos has
//                   no interface for them, Mist no stats) are listed too
//   4. Disable      the ports that are down or empty, all ticked; untick any
//                   to keep. LAG members and EVPN fabric / routed ports are
//                   never offered. Each switch / VC gets one PUT that adds
//                   ONE device-level port_config entry with usage "disabled"
//                   holding all the chosen ports ("mge-0/0/3, mge-0/0/7-12");
//                   a port with its own description keeps a separate entry.
//                   An empty 1G/10G/25G SFP cage is added as xe- only (never
//                   ge-/et-); a 1G-only cage as ge-, a QSFP cage as et-.
//                   QFX: speed is set per 4-port ASIC group (0-3, 4-7, …); an
//                   empty cage in a group holding a 1G (ge-) optic is disabled
//                   as ge- only
//   5. Post-change  the same inventory again, after Mist pushes the change
//                   -> POST_CHANGE .xlsx (with a Changes Applied sheet)
//   6. Diff         pre vs post, port by port  -> DIFF .xlsx
//
// Mist endpoints:
//   GET  /orgs/{org}/sites                               (ctx.listSites)
//   GET  /orgs/{org}/inventory?type=switch&vc=true&site_id=   switches + VC members, connected
//   GET  /sites/{site}/devices/{id}                      device config (port_config, role)
//   GET  /sites/{site}/stats/devices/{id}                device stats (VC module_stat)
//   GET  /sites/{site}/stats/ports/search                port status, speed, duplex, LLDP
//   GET  /sites/{site}/setting/derived                   site + template switch rules (inherited profile)
//   GET  /sites/{site}/wired_clients/search?duration=1h  learned MACs per switch port
//   PUT  /sites/{site}/devices/{id}  { port_config }     the change (a VC uses its VC device id)
//   ctx.junosShow (read-only)  `show interfaces terse`   every present port, admin/link state,
//                                                        LAG membership (aenet), routed units (inet)
//                              `show chassis hardware`   every FPC/PIC and its port count, and
//                                                        which SFP cages hold an optic (Xcvr N)
//
// A device-level port_config key that covers a chosen port with a range or a
// list ("ge-0/0/0-23", "ge-0/0/1,ge-0/0/2") loses that port; the ports left
// over keep the original settings under one compressed key, so no keys overlap.

import { buildSwitchList } from "../lib/switchlist.js";
import {
  asSwitchRecord, buildPortRows, expandPortKey, fpcFromPort, harvestPortConfig,
  norm_mac, norm_port,
} from "../lib/switchports.js";
import { asList, junosJson } from "../lib/junos-shell.js";

// ---- Pure helpers ---------------------------------------------------------------------

/** Physical switch ports only: no vme, irb, ae or sub-interfaces. */
export const PHYSICAL = /^(ge|xe|et|mge|te|fe)-\d+\/\d+\/\d+$/i;

/** Pauses between CLI attempts: 3 tries per command. */
export const CLI_RETRY_MS = [1000, 3000];
const CHASSIS_EFFECT = "Empty SFP cages not listed or offered; port names Mist has config for show as \"not on switch\"";
const TERSE_EFFECT = "No live port list: unconfigured ports and empty SFP cages not listed; LAG / fabric ports "
  + "recognised from Mist config only";

export const DIFF_FIELDS =["Status", "Admin (CLI)", "Port Profile", "Speed/Duplex", "Description", "Learned MACs"];

const fmtMac = (m) => (m.length === 12 ? m.match(/../g).join(":") : m);

/** ge-0/0/10 after ge-0/0/9; anything unparsable falls back to text order. */
export function comparePorts(a, b) {
  const k = (p) => /^([a-z]+)-(\d+)\/(\d+)\/(\d+)$/i.exec(String(p));
  const ka = k(a);
  const kb = k(b);
  if (ka && kb) {
    for (const i of [2, 3, 4]) if (Number(ka[i]) !== Number(kb[i])) return Number(ka[i]) - Number(kb[i]);
    return ka[1].localeCompare(kb[1]);
  }
  if (ka || kb) return ka ? -1 : 1; // numbered ports first, then named interfaces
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

/** "device|port" -> [client MACs], from wired_clients/search rows. */
export function learnedMacMap(clients) {
  const map = new Map();
  const arr = (v) => (Array.isArray(v) ? v : v == null || v === "" ? [] : [v]);
  for (const c of clients || []) {
    const mac = norm_mac(c?.mac);
    if (!mac) continue;
    const devs = arr(c.device_mac);
    const ports = arr(c.port_id);
    const pairs = devs.length === ports.length ? devs.map((d, i) => [d, ports[i]])
      : devs.flatMap((d) => ports.map((p) => [d, p]));
    for (const [d, p] of pairs) {
      const key = `${norm_mac(d)}|${norm_port(p)}`;
      if (!map.has(key)) map.set(key, new Set());
      map.get(key).add(mac);
    }
  }
  return map;
}

// ---- Junos CLI parsing ------------------------------------------------------------------

const txt = (v) => String(v ?? "").trim();
/** Every value stored under `key` anywhere in a tree (VC and multi-RE replies nest deeper). */
const collect = (v, key, out = []) => {
  if (Array.isArray(v)) v.forEach((x) => collect(x, key, out));
  else if (v && typeof v === "object") {
    for (const [k, x] of Object.entries(v)) { if (k === key) out.push(...asList(x)); else collect(x, key, out); }
  }
  return out;
};
const unwrap = (raw) => (raw && typeof raw === "object" && Object.values(raw).some(Array.isArray) ? junosJson(raw) : raw);

/**
 * `show interfaces terse`: norm port -> { admin, oper, lag, routed, families },
 * for every physical interface the switch has (a port with no optic is absent).
 */
export function parseTerse(raw) {
  const map = new Map();
  for (const pi of collect(unwrap(raw), "physical-interface")) {
    const name = norm_port(txt(pi?.name));
    if (!name) continue;
    const families = [];
    let lag = "";
    for (const li of asList(pi["logical-interface"])) {
      for (const af of asList(li?.["address-family"])) {
        const fam = txt(af?.["address-family-name"]).toLowerCase();
        if (!fam) continue;
        families.push(fam);
        if (fam === "aenet") lag = txt(af["ae-bundle-name"]).replace(/\.\d+$/, "") || "ae";
      }
    }
    map.set(name, {
      admin: txt(pi["admin-status"]).toLowerCase(),
      oper: txt(pi["oper-status"]).toLowerCase(),
      lag,
      routed: families.some((f) => f === "inet" || f === "inet6"),
      families: [...new Set(families)],
    });
  }
  return map;
}

/**
 * A PIC description, as `show chassis hardware` prints it, split into port
 * groups, in port-number order. Seen on real hardware:
 *   EX4400-48MP  "36x100M/1G/2.5G Base-T &amp; 12x100M/1G/2.5G/5G/10G Base-T"   copper
 *                "2x100G QSFP28 VCP"                                            VC ports: never cages
 *                "4x10G SFP+"                                                   -> ge, xe
 *   QFX5120-48Y  "48x25G-8x100G"                                                -> ge, xe / et
 * SFP+/SFP28 cages list ge only as a candidate; cageNames() picks xe (or ge
 * for a QFX 1G group).
 * Copper ports always exist, so terse lists them; only cages are returned
 * with names, because an empty cage has no interface at all.
 */
export function picGroups(desc) {
  const out = [];
  const parts = String(desc || "").replace(/&amp;/gi, "&")
    .split(/\s*(?:&|\+(?=\s)|,)\s*(?=\d+\s*x)|-(?=\d+\s*x)/i);
  for (const part of parts) {
    const m = /^\s*(\d+)\s*x\s*(.*)$/i.exec(part);
    if (!m) continue;
    const text = m[2].trim();
    const vcp = /\bVCP\b/i.test(text);
    const copper = /Base-?T|RJ-?45/i.test(text);
    const cage = !vcp && !copper && /SFP|XFP|CFP|\d+(?:\.\d+)?G/i.test(text);
    const prefixes = !cage ? []
      : /QSFP|\b(40|50|100|200|400)G/i.test(text) ? ["et"]
        : /SFP28|SFP56|SFP\+|\b(10|25)G/i.test(text) ? ["ge", "xe"]
          : ["ge"];
    out.push({ count: Number(m[1]), cage, vcp, prefixes, text });
  }
  return out;
}

/**
 * The names to disable an EMPTY cage under. A 1G/10G/25G SFP cage ([ge, xe])
 * is disabled as xe- only: Junos names these xe- by default (QFX5120-48Y 25G
 * cages too, unless extra CLI sets 25G). Cages with no xe- name (1G-only ge,
 * 100G et) are returned unchanged.
 * QFX exception: the ASIC sets port speed in groups of 4 from port 0 (0-3,
 * 4-7, …), and a group runs 1G only as a whole. If any port of the cage's
 * group is a live ge- interface (a 1G optic), the cage is disabled as ge- only.
 * @param {string[]} names   the cage's names from chassisSlots, e.g. [ge-0/0/32, xe-0/0/32]
 * @param {number} index     the cage's port number
 * @param {Map<string, object>} terse   parseTerse() of the switch
 * @param {boolean} qfx      the switch is a QFX
 */
export function cageNames(names, index, terse, qfx) {
  const xe = names.find((n) => /^xe-/i.test(n));
  const ge = names.find((n) => /^ge-/i.test(n));
  if (!xe) return names;
  if (!qfx || !ge) return [xe];
  const base = norm_port(ge).replace(/\/\d+$/, "");
  const start = index - (index % 4);
  const keys = [...(terse?.keys() || [])];
  const oneGig = [0, 1, 2, 3].some((i) => {
    const n = `${base}/${start + i}`;
    return terse?.has(n) || keys.some((k) => k.startsWith(`${n}:`));
  });
  return oneGig ? [ge] : [xe];
}

/** Expand a Junos name with a bracket range: "xe-0/0/[26-27]" -> xe-0/0/26, xe-0/0/27. */
export function expandJunosRange(name) {
  const m = /^(.*)\[(\d+)-(\d+)\](.*)$/.exec(String(name || "").trim());
  if (!m) return [norm_port(name)];
  const out = [];
  for (let i = Number(m[2]); i <= Number(m[3]); i += 1) out.push(norm_port(`${m[1]}${i}${m[4]}`));
  return out;
}

/**
 * `show configuration interfaces`: what the switch itself has configured.
 * lag: port -> ae bundle (ether-options / gigether-options 802.3ad bundle);
 * fabric: ports in an interface-range named for the EVPN fabric (evpn_uplink…).
 */
export function parseConfigInterfaces(raw) {
  const lag = new Map();
  const fabric = new Set();
  const tree = unwrap(raw);
  for (const itf of collect(tree, "interface")) {
    const name = txt(itf?.name);
    const bundle = txt((itf?.["ether-options"] || itf?.["gigether-options"])?.["ieee-802.3ad"]?.bundle);
    if (name && bundle) for (const n of expandJunosRange(name)) lag.set(n, bundle);
  }
  for (const rng of collect(tree, "interface-range")) {
    const members = asList(rng?.member).flatMap((m) => expandJunosRange(txt(m?.name)));
    const bundle = txt((rng?.["ether-options"] || rng?.["gigether-options"])?.["ieee-802.3ad"]?.bundle);
    if (bundle) for (const n of members) lag.set(n, bundle);
    if (isFabricUsage(txt(rng?.name))) for (const n of members) fabric.add(n);
  }
  return { lag, fabric };
}

/**
 * `show chassis hardware`: every SFP cage on every FPC (VC member) and PIC,
 * with the interface names it can take and whether an optic is in it.
 */
export function chassisSlots(raw) {
  const slots = [];
  for (const mod of collect(unwrap(raw), "chassis-module")) {
    const f = /^FPC\s+(\d+)/i.exec(txt(mod?.name));
    if (!f) continue;
    for (const sub of asList(mod["chassis-sub-module"])) {
      const p = /^PIC\s+(\d+)/i.exec(txt(sub?.name));
      if (!p) continue;
      const optics = new Set(asList(sub["chassis-sub-sub-module"])
        .map((x) => /^Xcvr\s+(\d+)/i.exec(txt(x?.name))).filter(Boolean).map((m) => Number(m[1])));
      let index = 0;
      for (const g of picGroups(txt(sub.description))) {
        for (let i = 0; i < g.count; i += 1, index += 1) {
          if (!g.cage) continue;
          slots.push({
            fpc: Number(f[1]), pic: Number(p[1]), index, optic: optics.has(index),
            names: g.prefixes.map((x) => `${x}-${f[1]}/${p[1]}/${index}`), desc: txt(sub.description),
          });
        }
      }
    }
  }
  return slots;
}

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

/** Why a port is never offered for disabling, or "". */
export function excludeReason({ cli, dev, rule, usage, parent, cfgLag, cfgFabric }) {
  if (cli?.lag) return `LAG member (${cli.lag})`;
  if (/^ae\d+/i.test(parent || "")) return `LAG member (${parent})`;
  if (cfgLag) return `LAG member (${cfgLag}, switch config)`;
  if (dev?.esilag === true || rule?.esilag === true) return "EVPN fabric (ESI-LAG)";
  if (hasAe(dev) || hasAe(rule)) return "LAG member (Mist config)";
  if (isFabricUsage(usage)) return `EVPN fabric (${usage})`;
  if (cfgFabric) return "EVPN fabric (switch config)";
  if (cli?.routed) return "Routed port (EVPN fabric / L3)";
  return "";
}

const KIND_ORDER = ["fe", "ge", "mge", "xe", "te", "et"];

/**
 * Port names folded into one Mist port_config key, the way Mist writes them:
 * ["ge-0/0/3","ge-0/0/1","ge-0/0/2","xe-0/1/0"] -> "ge-0/0/1-3, xe-0/1/0".
 * expandPortKey() turns the key back into the same set of ports.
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
 *  - Every chosen port without a description of its own goes into ONE entry
 *    per switch: { "mge-0/0/3, mge-0/0/7-12, xe-0/2/1": { usage: "disabled" } }.
 *  - A chosen port whose current device entry has a description keeps its own
 *    entry, { usage: "disabled", description }, so the description isn't lost.
 *  - A range or list key that covers a chosen port loses that port; the ports
 *    left over keep the entry's settings under one compressed key.
 *  - Every other entry, including existing "disabled" ones, is kept as it is.
 *  - A target whose current entry is a LAG member or EVPN fabric link is
 *    refused and left untouched.
 * Every target is taken out of every existing key first, so the new keys
 * can never overlap an existing one.
 * @param {object} current   the device's port_config now
 * @param {{port:string, names?:string[]}[]} targets
 * @returns {{portConfig:object, splits:object[], before:object, skipped:string[], entryKey:object}}
 */
export function planPortConfig(current, targets) {
  const namesOf = (t) => (t.names?.length ? t.names : [t.port]).map(norm_port);
  const want = new Map();
  for (const t of targets) for (const n of namesOf(t)) want.set(n, t);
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
  const combined = [];
  const combinedTargets = [];
  for (const t of new Set(want.values())) {
    if (blocked.has(t)) continue;
    const names = namesOf(t);
    const description = names.map((n) => before[n]?.description).find(Boolean) || "";
    if (description) {
      const k = compressPortKey(names);
      out[k] = { usage: "disabled", description };
      entryKey[t.port] = k;
    } else {
      combined.push(...names);
      combinedTargets.push(t);
    }
  }
  if (combined.length) {
    const k = compressPortKey(combined);
    out[k] = { usage: "disabled" };
    for (const t of combinedTargets) entryKey[t.port] = k;
  }
  return { portConfig: out, splits, before, skipped: [...blocked].map((t) => t.port), entryKey };
}

/**
 * Pre vs post, port by port.
 * @param {object[]} pre    inventory rows (with .key)
 * @param {object[]} post
 * @param {Map<string, {result:string}>} applied   key -> what happened to a chosen port
 */
export function diffInventories(pre, post, applied = new Map(), cli = {}) {
  // Switches whose live port list / chassis layout failed in either inventory.
  const bad = (list) => new Set((list || []).filter((p) => p.severe).map((p) => p.mac));
  const badPre = bad(cli.pre);
  const badPost = bad(cli.post);
  const unverified = (key) => {
    const mac = String(key).split("|")[0];
    const when = [badPre.has(mac) && "pre", badPost.has(mac) && "post"].filter(Boolean).join(" and ");
    return when ? `Unverified: switch CLI / chassis read failed (${when})` : "";
  };
  const preBy = new Map(pre.map((r) => [r.key, r]));
  const postBy = new Map(post.map((r) => [r.key, r]));
  const keys = [...new Set([...preBy.keys(), ...postBy.keys()])];
  const differences = [];
  const base = (r) => ({ Site: r.Site, Switch: r.Switch, Port: r.Port });
  for (const key of keys) {
    const a = preBy.get(key);
    const b = postBy.get(key);
    const targeted = applied.has(key);
    const cliFail = unverified(key);
    if (!a || !b) {
      differences.push({
        ...base(a || b), Field: "(port)", Before: a ? "present" : "", After: b ? "present" : "",
        Change: a ? "Port no longer reported" : "Port newly reported",
        Targeted: targeted ? "yes" : "",
        Outcome: cliFail || (targeted ? "Targeted port" : "Not targeted"), __style: cliFail ? "red" : "yellow",
      });
      continue;
    }
    for (const f of DIFF_FIELDS) {
      const before = String(a[f] ?? "");
      const after = String(b[f] ?? "");
      if (before === after) continue;
      let outcome;
      let style;
      if (targeted) {
        const good = (f === "Port Profile" || f === "Status") && after === "disabled";
        outcome = good ? "Disabled as planned" : "Targeted port";
        style = good ? "green" : "yellow";
      } else if (f === "Learned MACs") {
        outcome = "Client churn";
        style = undefined;
      } else {
        outcome = "Unexpected change";
        style = "red";
      }
      if (cliFail) {
        outcome = cliFail;
        style = "red";
      }
      differences.push({ ...base(b), Field: f, Before: before, After: after, Change: "Changed",
        Targeted: targeted ? "yes" : "", Outcome: outcome, __style: style });
    }
  }
  differences.sort((x, y) => String(x.Site).localeCompare(String(y.Site))
    || String(x.Switch).localeCompare(String(y.Switch)) || comparePorts(x.Port, y.Port));

  const targeted = [...applied.entries()].map(([key, a]) => {
    const p = preBy.get(key) || {};
    const q = postBy.get(key) || {};
    let verdict;
    let style;
    const profileOff = q["Port Profile"] === "disabled";
    if (/^Failed/.test(a.result)) { verdict = a.result; style = "red"; }
    else if (/^Skipped/.test(a.result)) { verdict = a.result; style = "yellow"; }
    else if (q["Admin (CLI)"] === "down") { verdict = "Disabled and confirmed on the switch"; style = "green"; }
    else if (profileOff && q.Status === "empty cage") { verdict = "Disabled (config applied; no optic in the cage)"; style = "green"; }
    else if (profileOff && q["Admin (CLI)"]) { verdict = "Config set; the switch doesn't show it disabled yet"; style = "yellow"; }
    else if (profileOff || q.Status === "disabled") { verdict = "Disabled as planned (Mist config)"; style = "green"; }
    else { verdict = "Not reflected yet: run the post-change check again later"; style = "yellow"; }
    const cliFail = !/^(Failed|Skipped)/.test(a.result) && unverified(key);
    if (cliFail) { verdict = cliFail; style = "red"; }
    return {
      Site: p.Site || q.Site || a.Site, Switch: p.Switch || q.Switch || a.Switch, Port: p.Port || q.Port || a.Port,
      "Status Before": p.Status || "", "Status After": q.Status || "", "Admin After (CLI)": q["Admin (CLI)"] || "",
      "Profile Before": p["Port Profile"] || "", "Profile After": q["Port Profile"] || "",
      Result: a.result, Verdict: verdict, __style: style, __ok: style === "green", __unverified: Boolean(cliFail),
    };
  }).sort((x, y) => String(x.Site).localeCompare(String(y.Site))
    || String(x.Switch).localeCompare(String(y.Switch)) || comparePorts(x.Port, y.Port));

  return { differences, targeted };
}

// ---- Mist calls (take ctx) ---------------------------------------------------------------

/**
 * Switches and VCs at these sites, one record each. Only connected ones are
 * returned; `hidden` counts the rest.
 */
export async function loadSwitches(ctx, siteIds, sitesById) {
  const want = new Set(siteIds);
  const rows = [];
  await ctx.pool(ctx.POOL_LIMIT, siteIds.map((siteId) => async () => {
    const got = await ctx.getAll(`/orgs/${ctx.orgId}/inventory`, { type: "switch", vc: true, site_id: siteId });
    for (const r of got) if (r && want.has(r.site_id)) rows.push(r);
  }));
  const all = buildSwitchList(rows, sitesById);
  for (const sw of all) {
    sw.__rows = rows.filter((r) => norm_mac(r.vc_mac || r.mac) === sw.mac);
    sw.memberMacs = [...new Set([sw.mac, ...sw.__rows.map((r) => norm_mac(r.mac))].filter(Boolean))];
  }
  const switches = all.filter((s) => s.connected && s.site_id && want.has(s.site_id));
  return { switches, hidden: all.length - switches.length };
}

/**
 * One inventory of every port on these switches. Returns { rows, switchRows }.
 * hooks: { progress(done, total, label), cancelled() }
 */
export async function collectInventory(ctx, switches, sitesById, hooks = {}) {
  const cancelled = hooks.cancelled || (() => false);
  const tick = (() => {
    let done = 0;
    const total = switches.length * 3 + new Set(switches.map((s) => s.site_id)).size * 3;
    return (label) => hooks.progress?.(++done, total, label);
  })();
  const stop = () => { if (cancelled()) throw new Error("Cancelled."); };
  const siteIds = [...new Set(switches.map((s) => s.site_id))];
  const byMac = new Map();
  for (const sw of switches) for (const m of sw.memberMacs) byMac.set(m, sw);

  // Per switch / VC: config and stats.
  const devCfg = new Map();
  const devStats = [];
  await ctx.pool(ctx.POOL_LIMIT, switches.flatMap((sw) => [
    async () => {
      stop();
      try {
        devCfg.set(sw.mac, await ctx.mistGet(`/sites/${sw.site_id}/devices/${sw.device_id}`) || {});
      } catch (e) {
        ctx.log(`${sw.name}: device config unavailable (${e.message})`, "err");
        devCfg.set(sw.mac, {});
      }
      tick(sw.name);
    },
    async () => {
      stop();
      try {
        const st = await ctx.mistGet(`/sites/${sw.site_id}/stats/devices/${sw.device_id}`);
        if (st && typeof st === "object") {
          st.mac = st.mac || sw.mac;
          st.site_id = st.site_id || sw.site_id;
          devStats.push(st);
        }
      } catch (e) {
        ctx.log(`${sw.name}: device stats unavailable (${e.message})`, "err");
      }
      tick(sw.name);
    },
  ]));

  // A VC can come back from the inventory as one row (seen on a 4-member
  // EX4400 VC). Its members are then taken from device stats module_stat
  // (fpc_idx / _idx) and the device config's virtual_chassis.members.
  for (const sw of switches) {
    const st = devStats.find((s) => norm_mac(s.mac) === sw.mac);
    const mods = (st?.module_stat || []).filter((m) => m && (m.fpc_idx ?? m._idx ?? m.idx ?? m.fpc) != null);
    const vcm = devCfg.get(sw.mac)?.virtual_chassis?.members;
    const listed = Array.isArray(vcm) ? vcm : [];
    sw.members = Math.max(sw.members || 1, mods.length, listed.length);
    sw.memberMacs = [...new Set([...(sw.memberMacs || [sw.mac]), ...mods.map((m) => norm_mac(m.mac)),
      ...listed.map((m) => norm_mac(m.mac))].filter(Boolean))];
    for (const m of sw.memberMacs) if (!byMac.has(m)) byMac.set(m, sw);
  }

  // Per site: port stats, switch rules, learned MACs.
  const ports = [];
  const derived = new Map();
  const clients = [];
  await ctx.pool(ctx.POOL_LIMIT, siteIds.flatMap((siteId) => {
    const name = sitesById[siteId]?.name || siteId;
    return [
      async () => {
        stop();
        try {
          const got = await ctx.searchAll(`/sites/${siteId}/stats/ports/search`, { device_type: "switch", limit: 1000 });
          for (const p of got) {
            if (p && byMac.has(norm_mac(p.mac || p.device_mac))) ports.push({ site_id: siteId, ...p });
          }
        } catch (e) {
          ctx.log(`${name}: port stats unavailable (${e.message})`, "err");
        }
        tick(name);
      },
      async () => {
        stop();
        try {
          derived.set(siteId, await ctx.mistGet(`/sites/${siteId}/setting/derived`) || {});
        } catch (e) {
          ctx.log(`${name}: site switch rules unavailable (${e.message}); inherited profiles left blank`, "info");
        }
        tick(name);
      },
      async () => {
        stop();
        try {
          clients.push(...await ctx.searchAll(`/sites/${siteId}/wired_clients/search`, { duration: "1h", limit: 1000 }));
        } catch (e) {
          ctx.log(`${name}: learned MACs unavailable (${e.message})`, "err");
        }
        tick(name);
      },
    ];
  }));
  stop();

  // Per switch / VC: the live port list from the switch itself (read-only show commands).
  // One switch at a time; each command is tried up to 3 times, and a reply
  // that parses to nothing counts as a failure. What still fails is recorded
  // in `problems` and reported in every workbook.
  const cli = new Map();
  const problems = [];
  const pauses = hooks.cliRetryMs || CLI_RETRY_MS;
  const show = async (sw, cmd, parse) => {
    let last;
    for (let i = 0; i <= pauses.length; i += 1) {
      if (i) {
        ctx.log(`${sw.name}: "${cmd}" failed (${last.message}); trying again (${i + 1}/${pauses.length + 1})`, "info");
        await new Promise((r) => setTimeout(r, pauses[i - 1]));
        stop();
      }
      try {
        return parse(await ctx.junosShow(sw.site_id, sw.device_id, cmd));
      } catch (e) {
        last = e;
      }
    }
    throw last;
  };
  const problem = (sw, what, e, effect, severe = true) => {
    problems.push({ mac: sw.mac, severe, Site: sitesById[sw.site_id]?.name || "", Switch: sw.name,
      "What Failed": what, Error: e.message, Effect: effect });
  };
  await ctx.pool(1, switches.map((sw) => async () => {
    stop();
    try {
      const terse = await show(sw, "show interfaces terse", (raw) => {
        const t = parseTerse(raw);
        if (![...t.keys()].some((n) => PHYSICAL.test(n))) throw new Error("the reply listed no physical ports");
        return t;
      });
      let slots = null;
      let fpcs = [];
      try {
        slots = await show(sw, "show chassis hardware", (raw) => {
          const found = collect(unwrap(raw), "chassis-module")
            .map((m) => /^FPC\s+(\d+)/i.exec(txt(m?.name))).filter(Boolean).map((m) => Number(m[1]));
          if (!found.length) throw new Error("the reply listed no FPC");
          fpcs = found;
          return chassisSlots(raw);
        });
      } catch (e) {
        if (e.message === "Cancelled.") throw e;
        ctx.log(`${sw.name}: chassis hardware unavailable (${e.message}); empty SFP cages can't be listed`, "err");
        problem(sw, "show chassis hardware", e, CHASSIS_EFFECT);
      }
      let config = { lag: new Map(), fabric: new Set() };
      try {
        config = await show(sw, "show configuration interfaces", parseConfigInterfaces);
      } catch (e) {
        if (e.message === "Cancelled.") throw e;
        ctx.log(`${sw.name}: interface config unavailable (${e.message}); LAGs found from Mist and live state only`, "info");
        problem(sw, "show configuration interfaces", e, "LAG members found from Mist config and live state only", false);
      }
      cli.set(sw.mac, { terse, slots, config, fpcs });
    } catch (e) {
      if (e.message === "Cancelled.") throw e;
      ctx.log(`${sw.name}: switch CLI unavailable (${e.message}). Unconfigured ports and empty SFP cages can't be `
        + "listed, and LAG / fabric ports are recognised from Mist config only.", "err");
      problem(sw, "show interfaces terse", e, TERSE_EFFECT);
    }
    tick(`${sw.name} (CLI)`);
  }));
  stop();

  // The switch itself knows its members: every FPC with ports in terse, or an
  // FPC in chassis hardware. This is used when Mist (inventory, module_stat,
  // virtual_chassis) undercounts a VC.
  for (const sw of switches) {
    const live = cli.get(sw.mac);
    if (!live) continue;
    const fpcs = new Set([...live.terse.keys()].filter((n) => PHYSICAL.test(n)).map(fpcFromPort));
    for (const s of live.slots || []) fpcs.add(s.fpc);
    for (const f of live.fpcs || []) fpcs.add(f);
    fpcs.delete(null);
    sw.members = Math.max(sw.members || 1, fpcs.size);
  }

  // Config maps: device level, and the matching site/template rule.
  const portConfigs = new Map();
  const ruleConfigs = new Map();
  const devRaw = new Map();
  const ruleRaw = new Map();
  for (const sw of switches) {
    const cfg = devCfg.get(sw.mac) || {};
    harvestPortConfig(cfg, sw.mac, portConfigs);
    devRaw.set(sw.mac, rawEntries(cfg.port_config));
    const d = derived.get(sw.site_id);
    const rule = d && matchingRule(d, { name: cfg.name || sw.name, model: cfg.model || sw.model, role: cfg.role });
    if (rule?.port_config) {
      harvestPortConfig({ port_config: rule.port_config, port_usages: d.port_usages }, sw.mac, ruleConfigs);
    }
    ruleRaw.set(sw.mac, rawEntries(rule?.port_config));
  }

  const records = switches.flatMap((sw) => (sw.__rows.length ? sw.__rows : [{ mac: sw.mac, site_id: sw.site_id }])
    .map((r) => asSwitchRecord(r, sw.site_id)));
  const sites = siteIds.map((id) => ({ id, name: sitesById[id]?.name || id }));
  const merged = buildPortRows(sites, records, ports, devStats, portConfigs);
  const macs = learnedMacMap(clients);

  const statByKey = new Map();
  for (const p of ports) statByKey.set(`${norm_mac(p.mac || p.device_mac)}|${norm_port(p.port_id)}`, p);
  const byKey = new Map();
  const makeRow = (sw, port, r = {}, names = [port]) => {
    const np = norm_port(port);
    const nn = names.map(norm_port);
    const live = cli.get(sw.mac);
    const c = live?.terse.get(np);
    // An empty cage has several names (ge/xe/et-0/0/32); each can carry its own
    // Mist entry, so every name is read, the primary (`port`) first.
    const order = [np, ...nn.filter((n) => n !== np)];
    const pick = (map) => order.map((n) => map.get(`${sw.mac}|${n}`)).find(Boolean);
    const dev = pick(portConfigs);
    const rule = pick(ruleConfigs);
    // Any protected entry (LAG / fabric) on any name wins, so the cage is excluded.
    const pickRaw = (raw) => {
      const all = order.map((n) => raw.get(sw.mac)?.get(n)).filter(Boolean);
      return all.find(protectedEntry) || all[0];
    };
    const devE = pickRaw(devRaw);
    const ruleE = pickRaw(ruleRaw);
    const usageOf = (n) => portConfigs.get(`${sw.mac}|${n}`)?.usage || ruleConfigs.get(`${sw.mac}|${n}`)?.usage || "";
    let profile = dev?.usage || rule?.usage || r["Port Usage / Profile"] || "";
    const source = dev?.usage ? "Device" : rule?.usage ? "Site / template rule" : profile ? "Port stats" : "Not configured";
    if (!profile) profile = "(none)";
    // Names not yet disabled. A cage counts as disabled only when ALL its names are.
    const pending = nn.filter((n) => usageOf(n) !== "disabled");
    if (nn.length > 1) {
      const byUsage = new Map();
      for (const n of order) {
        const u = usageOf(n) || "(none)";
        if (!byUsage.has(u)) byUsage.set(u, []);
        byUsage.get(u).push(n);
      }
      if (byUsage.size === 1) profile = [...byUsage.keys()][0];
      else profile = [...byUsage.entries()].map(([u, ns]) => `${ns.join(", ")}: ${u}`).join("; ");
    }
    let status = r["Port Status"] || "";
    if (c) {
      if (c.admin === "down") status = "disabled";
      else if (!status) status = c.oper === "up" ? "up" : "down";
    }
    if (!status) status = live ? "not on switch" : "not reported";
    const learned = new Set();
    for (const m of sw.memberMacs) for (const n of nn) for (const x of macs.get(`${m}|${n}`) || []) learned.add(x);
    const vc = sw.members > 1;
    return {
      key: `${sw.mac}|${np}`,
      Site: r.Site || sitesById[sw.site_id]?.name || "",
      Switch: sw.name,
      Type: vc ? `Virtual chassis (${sw.members})` : "Standalone",
      "Member (FPC)": vc ? (fpcFromPort(port) ?? "") : "",
      Port: port,
      "Config Names": names.join(", "),
      Status: status,
      "Admin (CLI)": c?.admin || "",
      "Link (CLI)": c?.oper || "",
      Present: c ? "yes" : live ? "no" : "",
      "Port Profile": profile,
      "Profile Source": source,
      "Speed/Duplex": r["Speed/Duplex"] || "",
      Description: r["Port Description"] || "",
      "Learned MACs": [...learned].sort().map(fmtMac).join(", "),
      "MAC Count": learned.size,
      Uplink: r.Uplink === "true" ? "yes" : "",
      "LLDP Neighbor": [r["Neighbor System Name"], r["Neighbor Port"]].filter(Boolean).join(" / "),
      Excluded: !names.every((n) => PHYSICAL.test(n)) ? "" : excludeReason({
        cli: nn.map((n) => live?.terse.get(n)).find((x) => x?.lag || x?.routed) || c,
        dev: devE, rule: ruleE, usage: profile,
        parent: nn.flatMap((n) => sw.memberMacs.map((m) => statByKey.get(`${m}|${n}`)?.port_parent)).find(Boolean) || "",
        cfgLag: nn.map((n) => live?.config?.lag.get(n)).find(Boolean) || "",
        cfgFabric: nn.some((n) => live?.config?.fabric.has(n)),
      }),
      "Switch MAC": fmtMac(sw.mac),
      __siteId: sw.site_id,
      __deviceId: sw.device_id,
      __switchMac: sw.mac,
      __names: names,
      __pending: pending,
      __r: r,
    };
  };

  // 1. Ports Mist reports (stats or config).
  for (const r of merged) {
    const sw = byMac.get(norm_mac(r["VC MAC"])) || byMac.get(norm_mac(r["Switch MAC"]));
    if (!sw) continue;
    const row = makeRow(sw, r.Port, r);
    byKey.set(row.key, row);
  }
  for (const sw of switches) {
    const live = cli.get(sw.mac);
    if (!live) continue;
    // 2. Physical ports the switch has that Mist doesn't report (unconfigured).
    for (const name of live.terse.keys()) {
      if (!PHYSICAL.test(name) || byKey.has(`${sw.mac}|${name}`)) continue;
      const row = makeRow(sw, name);
      byKey.set(row.key, row);
    }
    // 3. SFP cages with no interface: empty (no optic), from the chassis layout.
    //    SFP cages go in as xe- only; on a QFX, ge- if the 4-port group is 1G (see cageNames).
    const qfx = /^QFX/i.test(sw.model || devCfg.get(sw.mac)?.model || "");
    // VC ports: terse lists them as vcp-255/<pic>/<port> (once, for every
    // member). Such a cage is never a network port unless it has an interface
    // of its own (converted). EX4400 VCs describe the PIC as plain
    // "2x100G QSFP28", without "VCP", so the PIC text can't be relied on.
    const vcpSlots = new Set([...live.terse.keys()].map((k) => /^vcp-\d+\/(\d+)\/(\d+)$/i.exec(k))
      .filter(Boolean).map((m) => `${Number(m[1])}/${Number(m[2])}`));
    for (const slot of live.slots || []) {
      const present = slot.names.some((n) => live.terse.has(norm_port(n))
        || [...live.terse.keys()].some((k) => k.startsWith(`${norm_port(n)}:`)));
      if (present) continue;
      if (vcpSlots.has(`${slot.pic}/${slot.index}`)) continue;
      const names = cageNames(slot.names, slot.index, live.terse, qfx);
      const primary = names.find((n) => n.startsWith("xe-")) || names[names.length - 1];
      const prior = slot.names.map((n) => byKey.get(`${sw.mac}|${norm_port(n)}`)).filter(Boolean);
      for (const old of prior) byKey.delete(old.key);
      const row = makeRow(sw, primary, prior[0]?.__r || {}, names);
      row.Status = slot.optic ? "optic, no interface" : "empty cage";
      row.Present = slot.optic ? "optic, no interface" : "no optic";
      byKey.set(row.key, row);
    }
  }
  const rows = [...byKey.values()];
  for (const r of rows) {
    delete r.__r;
    r["CLI Note"] = cliNote(problems, r.__switchMac);
  }
  rows.sort((a, b) => a.Site.localeCompare(b.Site) || a.Switch.localeCompare(b.Switch) || comparePorts(a.Port, b.Port));

  const switchRows = switches.map((sw) => {
    const mine = rows.filter((r) => r.__switchMac === sw.mac);
    return {
      Site: sitesById[sw.site_id]?.name || "", Switch: sw.name,
      Type: sw.members > 1 ? "Virtual chassis" : "Standalone", Members: sw.members,
      Model: sw.model, MAC: fmtMac(sw.mac), "Device ID": sw.device_id,
      Ports: mine.length, Up: mine.filter((r) => r.Status === "up").length,
      Down: mine.filter((r) => r.Status === "down").length,
      "Empty Cages": mine.filter((r) => r.Status === "empty cage").length,
      Disabled: mine.filter((r) => r.Status === "disabled" || r["Port Profile"] === "disabled").length,
      "LAG / Fabric (never changed)": mine.filter((r) => r.Excluded).length,
      "Switch CLI": [
        cli.has(sw.mac) ? (cli.get(sw.mac).slots ? "read" : "terse only (no chassis layout)") : "unavailable",
        ...problems.filter((p) => p.mac === sw.mac).map((p) => `${p["What Failed"]} failed: ${p.Error}`),
      ].join("; "),
    };
  });
  return { rows, switchRows, problems, taken: new Date() };
}

/** Rows on a switch whose live port list or chassis layout couldn't be read. */
export function cliNote(problems, mac) {
  const mine = (problems || []).filter((p) => p.mac === mac && p.severe);
  if (mine.some((p) => p["What Failed"] === "show interfaces terse")) return "Switch CLI failed: no live port list";
  if (mine.length) return "No chassis layout: empty cages unknown";
  return "";
}

/** Ports to offer: down or empty-cage physical ports, not already disabled, never LAG / fabric. */
export const downPorts = (rows) => rows.filter((r) => !r.Excluded && r["Port Profile"] !== "disabled"
  && (r.Status === "down" || r.Status === "empty cage")
  && (r.__names?.length ? r.__names : [r.Port]).every((n) => PHYSICAL.test(n)));

/** Ports this tool never changes, with the reason. */
export const neverChanged = (rows) => rows.filter((r) => r.Excluded);

/**
 * Set usage "disabled" on the chosen ports: one GET + one PUT per switch/VC,
 * one at a time, never retried. Returns { applied: Map(key -> result row), log: [] }.
 */
export async function applyDisable(ctx, chosen, hooks = {}) {
  if (!ctx.access?.canWrite) {
    throw new Error(`Your token cannot make changes in this org (${ctx.access?.label || "permission unknown"}). `
      + "Nothing was sent.");
  }
  const groups = new Map();
  for (const r of chosen) {
    if (!groups.has(r.__switchMac)) groups.set(r.__switchMac, []);
    groups.get(r.__switchMac).push(r);
  }
  const applied = new Map();
  let n = 0;
  for (const rows of groups.values()) {
    const first = rows[0];
    const path = `/sites/${first.__siteId}/devices/${first.__deviceId}`;
    const mark = (result, split = "", prior = {}, only = rows, keys = {}) => only.forEach((r) => applied.set(r.key, {
      Site: r.Site, Switch: r.Switch, Port: r.Port, "Config Names": (r.__names || [r.Port]).join(", "),
      "Profile Before": r["Port Profile"],
      "Device Entry Before": prior[norm_port(r.Port)] ? JSON.stringify(prior[norm_port(r.Port)]) : "",
      Requested: "disabled", result, "Config Entry": keys[r.Port] || "", "Range Split": split,
    }));
    const safe = rows.filter((r) => !r.Excluded);
    mark("Skipped: LAG / fabric port", "", {}, rows.filter((r) => r.Excluded));
    if (!safe.length) { hooks.progress?.(++n, groups.size, first.Switch); continue; }
    if (hooks.cancelled?.()) { mark("Skipped: cancelled", "", {}, safe); continue; }
    try {
      const cfg = await ctx.mistGet(path) || {};
      const plan = planPortConfig(cfg.port_config,
        // Only the names not yet disabled; existing disabled entries are left as they are.
        safe.map((r) => ({ port: r.Port, names: r.__pending?.length ? r.__pending : r.__names })));
      const refused = new Set(plan.skipped.map(norm_port));
      const go = safe.filter((r) => !refused.has(norm_port(r.Port)));
      mark("Skipped: LAG / fabric in Mist config", "", plan.before, safe.filter((r) => refused.has(norm_port(r.Port))));
      if (!go.length) { hooks.progress?.(++n, groups.size, first.Switch); continue; }
      const split = plan.splits.map((s) => `${s.key} -> ${s.kept}`).join("; ");
      await ctx.mistWrite("PUT", path, { port_config: plan.portConfig });
      mark("Applied", split, plan.before, go, plan.entryKey);
      const entries = [...new Set(go.map((r) => plan.entryKey[r.Port]).filter(Boolean))];
      ctx.log(`${first.Switch}: disabled ${go.length} port(s) in ${entries.length} entr${entries.length === 1 ? "y" : "ies"}: `
        + `${entries.map((k) => `"${k}"`).join("; ")}${split ? ` (kept: ${split})` : ""}`, "ok");
    } catch (e) {
      mark(`Failed: ${e.message}`, "", {}, safe);
      ctx.log(`${first.Switch}: ${e.message}`, "err");
    }
    hooks.progress?.(++n, groups.size, first.Switch);
  }
  return applied;
}

// ---- Workbook columns ----------------------------------------------------------------------

const cols = (names) => names.map((n) => ({ header: n, key: n }));
const PORT_COLS = cols(["Site", "Switch", "Type", "Member (FPC)", "Port", "Config Names", "Status", "Admin (CLI)",
  "Link (CLI)", "Present", "Port Profile", "Profile Source", "Speed/Duplex", "Description", "Learned MACs", "MAC Count",
  "Uplink", "LLDP Neighbor", "Excluded", "CLI Note", "Switch MAC"]);
const PROBLEM_COLS = cols(["Inventory", "Site", "Switch", "What Failed", "Error", "Effect"]);
const SWITCH_COLS = cols(["Site", "Switch", "Type", "Members", "Model", "MAC", "Device ID", "Ports", "Up", "Down",
  "Empty Cages", "Disabled", "LAG / Fabric (never changed)", "Switch CLI"]);
const CHANGE_COLS = cols(["Site", "Switch", "Port", "Config Names", "Profile Before", "Device Entry Before", "Requested",
  "Result", "Config Entry", "Range Split"]);
const TARGET_COLS = cols(["Site", "Switch", "Port", "Status Before", "Status After", "Admin After (CLI)",
  "Profile Before", "Profile After", "Result", "Verdict"]);
const DIFF_COLS = cols(["Site", "Switch", "Port", "Field", "Before", "After", "Change", "Targeted", "Outcome"]);

const statusStyle = (r) => (r["CLI Note"] ? "red" : r.Excluded ? undefined : r.Status === "down" || r.Status === "empty cage" ? "yellow"
  : r.Status === "disabled" || r["Port Profile"] === "disabled" ? "blue" : undefined);

// ---- The tool --------------------------------------------------------------------------------

export default {
  id: "switch-disable-down-ports",
  name: "Disable Down Switch Ports",
  description: "Finds the switch ports that are down, unconfigured or empty SFP cages at the sites you pick "
    + "and sets them to the disabled port profile, on connected switches and virtual chassis. LAG members "
    + "and EVPN fabric links are never touched. Saves a pre-change inventory, a post-change inventory "
    + "and a diff of the two as .xlsx files.",
  tag: "Mist API",
  level: "Site",
  needs: { mistToken: true, org: true },
  writes: true,

  async mount(ctx) {
    const E = ctx.esc;
    const root = ctx.mount;
    const $ = (sel) => root.querySelector(sel);
    const $$ = (sel) => [...root.querySelectorAll(sel)];
    const STEPS = ["Sites", "Switches", "Pre-change", "Disable", "Post-change", "Diff"];
    const S = {
      step: 1, sites: [], sitesById: {}, picked: new Set(), siteFilter: "",
      switches: null, hidden: 0, chosen: new Set(),
      pre: null, ticked: new Set(), portFilter: "", applied: null, post: null, diff: null,
      files: {}, busy: false, cancel: false, timer: 0, waitSec: 90,
    };

    root.innerHTML = `
<style>
  .ddp h2{font-size:1rem;margin:0}
  .ddp h3{font-size:.8rem;margin:.2rem 0 .5rem;color:var(--subtle);text-transform:uppercase;letter-spacing:.04em;font-weight:600}
  .ddp .ddp-steps{display:flex;flex-wrap:wrap;gap:.35rem;align-items:center;margin:0;padding:0;list-style:none}
  .ddp .ddp-steps li{display:flex;align-items:center;gap:.4rem;font-size:12px;font-weight:600;color:var(--subtle);padding:.3rem .6rem;border-radius:999px;border:1px solid var(--border)}
  .ddp .ddp-steps li b{display:inline-grid;place-items:center;width:20px;height:20px;border-radius:99px;background:var(--surface-2);font-size:11px}
  .ddp .ddp-steps li.cur{color:var(--fg);border-color:color-mix(in oklab,var(--accent) 55%,var(--border));background:color-mix(in oklab,var(--accent) 14%,var(--surface))}
  .ddp .ddp-steps li.cur b,.ddp .ddp-steps li.done b{background:var(--accent);color:var(--accent-fg)}
  .ddp .ddp-steps li.done{color:var(--muted)}
  .ddp .ddp-steps .sep{color:var(--subtle);border:0;padding:0}
  .ddp .ddp-top{display:flex;flex-wrap:wrap;gap:.75rem;justify-content:space-between;align-items:center}
  .ddp .ddp-files{display:flex;flex-wrap:wrap;gap:.35rem;align-items:center;margin-top:.75rem;font-size:12px}
  .ddp .ddp-files .chip:disabled{opacity:.45}
  .ddp .ddp-step{transition:opacity .15s}
  .ddp .ddp-step.locked{opacity:.45}
  .ddp .ddp-sh{display:flex;align-items:center;gap:.75rem}
  .ddp .ddp-sh .ddp-num{display:grid;place-items:center;flex:none;width:28px;height:28px;border-radius:99px;background:var(--surface-2);border:1px solid var(--border);font-weight:700;font-size:13px}
  .ddp .ddp-step.cur .ddp-num,.ddp .ddp-step.done .ddp-num{background:var(--accent);color:var(--accent-fg);border-color:transparent}
  .ddp .ddp-sh .ddp-t{flex:1;min-width:0}
  .ddp .ddp-sum{font-size:13px;margin-top:.1rem}
  .ddp .ddp-body{margin-top:1rem;display:grid;gap:.85rem}
  .ddp .ddp-body>*{min-width:0}
  .ddp .ddp-bar{display:flex;gap:.5rem;align-items:center;flex-wrap:wrap}
  .ddp .ddp-bar input[type=search]{flex:1;min-width:180px}
  .ddp .ddp-grid{max-height:280px;overflow:auto;border:1px solid var(--border);border-radius:10px;padding:.4rem .7rem;display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:0 .8rem}
  .ddp label.ddp-check{display:flex;align-items:center;gap:.55rem;font-size:13px;min-height:32px;cursor:pointer}
  .ddp input[type=checkbox]{width:auto;min-height:0;margin:0;accent-color:var(--accent)}
  .ddp .ddp-foot{display:flex;flex-wrap:wrap;gap:.5rem;align-items:center;justify-content:flex-end}
  .ddp .ddp-foot .muted{margin-right:auto;font-size:13px}
  .ddp .ddp-note{font-size:12px;color:var(--subtle);margin:0}
  .ddp .ddp-metric{border:1px solid var(--border);border-radius:12px;padding:.7rem .85rem;background:var(--surface-2)}
  .ddp .ddp-metric div{font-size:11px;text-transform:uppercase;letter-spacing:.04em;color:var(--subtle)}
  .ddp .ddp-metric strong{font-size:1.5rem;font-weight:700}
  .ddp .ddp-metric.good strong{color:var(--good)} .ddp .ddp-metric.warn strong{color:var(--warn)} .ddp .ddp-metric.crit strong{color:var(--crit)}
  .ddp .p-up{color:var(--good);background:color-mix(in oklab,var(--good) 16%,var(--surface-2))}
  .ddp .p-down{color:var(--warn);background:color-mix(in oklab,var(--warn) 16%,var(--surface-2))}
  .ddp .p-dis{color:var(--muted)}
  .ddp .p-crit{color:var(--crit);background:color-mix(in oklab,var(--crit) 14%,var(--surface-2))}
  .ddp .ap-table td{vertical-align:middle}
  .ddp .ap-table td.c{width:28px}
  .ddp .btn-d{background:var(--crit);color:#fff}
  .ddp .ddp-busy{display:grid;gap:.45rem}
  .ddp .ddp-busy .row{display:flex;gap:.6rem;align-items:center;justify-content:space-between;font-size:13px}
  .ddp .ddp-count{font-size:2.2rem;font-weight:700;font-variant-numeric:tabular-nums;color:var(--accent)}
  .ddp .ddp-wait{display:flex;flex-wrap:wrap;gap:1rem;align-items:center}
  .ddp .ddp-wait input{width:6rem}
</style>
<div class="ddp stack">
  <div class="card">
    <div class="ddp-top">
      <ol class="ddp-steps" id="ddpSteps"></ol>
      <button class="btn btn-g" type="button" id="ddpReset">Start over</button>
    </div>
    <div class="ddp-files"><span class="muted">Files:</span>
      <button class="chip" type="button" data-file="pre" disabled>⤓ Pre-change</button>
      <button class="chip" type="button" data-file="post" disabled>⤓ Post-change</button>
      <button class="chip" type="button" data-file="diff" disabled>⤓ Diff</button>
    </div>
  </div>
  ${STEPS.map((t, i) => `
  <section class="card ddp-step" data-step="${i + 1}">
    <div class="ddp-sh">
      <span class="ddp-num">${i + 1}</span>
      <div class="ddp-t"><h2>${E(t)}</h2><div class="ddp-sum muted"></div></div>
      <button class="btn btn-g ddp-edit hidden" type="button">Change</button>
    </div>
    <div class="ddp-body hidden"></div>
  </section>`).join("")}
</div>`;

    // ---- helpers ------------------------------------------------------------------------
    const sec = (n) => $(`.ddp-step[data-step="${n}"]`);
    const body = (n) => sec(n).querySelector(".ddp-body");
    const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
    const pill = (status) => {
      const cls = status === "up" ? "p-up" : status === "down" || status === "empty cage" ? "p-down"
        : status === "disabled" ? "p-dis" : "";
      return `<span class="pill ${cls}">${E(status || "-")}</span>`;
    };
    const metric = (label, value, tone = "") =>
      `<div class="ddp-metric ${tone}"><div>${E(label)}</div><strong>${E(value)}</strong></div>`;
    const siteLabel = () => {
      const names = [...S.picked].map((id) => S.sitesById[id]?.name || id);
      return `${ctx.orgName}_${names.length === 1 ? names[0] : `${names.length}_sites`}`;
    };
    const chosenSwitches = () => (S.switches || []).filter((s) => S.chosen.has(s.mac));
    const cancelled = () => S.cancel;

    const summary = (n) => {
      if (n === 1) return S.picked.size ? [...S.picked].map((id) => S.sitesById[id]?.name || id).join(", ") : "";
      if (n === 2) return S.switches ? `${S.chosen.size} switch${S.chosen.size === 1 ? "" : "es"}` : "";
      if (n === 3 && S.pre) return `${plural(S.pre.rows.length, "port")} · ${downPorts(S.pre.rows).length} down`;
      if (n === 4 && S.applied) {
        const ok = [...S.applied.values()].filter((a) => a.result === "Applied").length;
        return S.applied.size ? `${ok} of ${plural(S.applied.size, "port")} disabled` : "No changes made";
      }
      if (n === 5 && S.post) return `${plural(S.post.rows.length, "port")} re-checked`;
      if (n === 6 && S.diff) return `${S.diff.differences.length} difference(s)`;
      return "";
    };

    const refresh = () => {
      $("#ddpSteps").innerHTML = STEPS.map((t, i) => {
        const n = i + 1;
        const cls = n === S.step ? "cur" : n < S.step ? "done" : "";
        return `${i ? '<li class="sep" aria-hidden="true">›</li>' : ""}<li class="${cls}"><b>${n < S.step ? "✓" : n}</b>${E(t)}</li>`;
      }).join("");
      for (let n = 1; n <= STEPS.length; n += 1) {
        const s = sec(n);
        s.classList.toggle("cur", n === S.step);
        s.classList.toggle("done", n < S.step);
        s.classList.toggle("locked", n > S.step);
        s.querySelector(".ddp-body").classList.toggle("hidden", n !== S.step);
        s.querySelector(".ddp-sum").textContent = n === S.step ? "" : summary(n);
        const editable = n < S.step && n <= 2 && !S.applied && !S.busy;
        s.querySelector(".ddp-edit").classList.toggle("hidden", !editable);
      }
      $$("[data-file]").forEach((b) => { b.disabled = !S.files[b.dataset.file]; b.classList.toggle("on", !!S.files[b.dataset.file]); });
      $("#ddpReset").disabled = S.busy;
    };

    const busy = (n, text) => {
      S.busy = true;
      S.cancel = false;
      refresh();
      const el = document.createElement("div");
      el.className = "ddp-busy";
      el.innerHTML = `<div class="row"><span class="muted" data-t>${E(text)}</span>
        <button class="btn btn-g" type="button" data-x>Cancel</button></div><div class="bar"><i></i></div>`;
      body(n).prepend(el);
      el.querySelector("[data-x]").onclick = () => { S.cancel = true; el.querySelector("[data-t]").textContent = "Cancelling…"; };
      $$(".ddp-body button:not([data-x])").forEach((b) => { b.dataset.wasDisabled = b.disabled ? "1" : ""; b.disabled = true; });
      return {
        progress: (done, total, label) => {
          el.querySelector("i").style.width = `${Math.round((100 * done) / Math.max(total, 1))}%`;
          if (label && !S.cancel) el.querySelector("[data-t]").textContent = `${text} ${label}`;
        },
        end: () => {
          el.remove();
          S.busy = false;
          $$(".ddp-body button").forEach((b) => { b.disabled = b.dataset.wasDisabled === "1"; });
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
      const name = ctx.stampedName(prefix, siteLabel(), "xlsx");
      S.files[which] = { blob, name };
      ctx.download(blob, name);
      ctx.log(`Saved ${name}`, "ok");
      refresh();
    };
    $$("[data-file]").forEach((b) => { b.onclick = () => {
      const f = S.files[b.dataset.file];
      if (f) ctx.download(f.blob, f.name);
    }; });

    const portTable = (rows, { pick = false, limit = 400 } = {}) => {
      const shown = rows.slice(0, limit);
      return `<div class="res-scroll"><table class="ap-table"><thead><tr>
        ${pick ? '<th class="c"></th>' : ""}<th>Site</th><th>Switch</th><th>Port</th><th>Status</th><th>Profile</th>
        <th>Speed</th><th>Description</th><th>Learned MAC</th></tr></thead><tbody>
        ${shown.map((r) => `<tr>${pick ? `<td class="c"><input type="checkbox" data-port="${E(r.key)}"${S.ticked.has(r.key) ? " checked" : ""}
          aria-label="Disable ${E(r.Switch)} ${E(r.Port)}"/></td>` : ""}
          <td>${E(r.Site)}</td><td>${E(r.Switch)}${r["Member (FPC)"] !== "" ? ` <span class="muted">· fpc ${E(r["Member (FPC)"])}</span>` : ""}</td>
          <td class="mono">${E(r.Port)}${(r.__names || []).length > 1 ? ` <span class="muted">+ ${E(r.__names.filter((n) => n !== r.Port).join(", "))}</span>` : ""}${r.Uplink ? ' <span class="pill">uplink</span>' : ""}${r.Excluded ? ` <span class="pill" title="${E(r.Excluded)}">never changed</span>` : ""}</td>
          <td>${pill(r.Status)}</td><td>${E(r["Port Profile"] || "-")}</td><td>${E(r["Speed/Duplex"] || "-")}</td>
          <td>${E(r.Description)}</td><td class="mono">${E(r["Learned MACs"])}</td></tr>`).join("")
        || `<tr><td colspan="${pick ? 9 : 8}" class="muted">No ports.</td></tr>`}
        </tbody></table></div>${rows.length > limit ? `<p class="ddp-note">Showing ${limit} of ${rows.length}; the .xlsx has them all.</p>` : ""}`;
    };

    const counts = (rows) => {
      const disabled = rows.filter((r) => r.Status === "disabled" || r["Port Profile"] === "disabled").length;
      return `<div class="metrics">${metric("Ports", rows.length)}${metric("Up", rows.filter((r) => r.Status === "up").length, "good")}
        ${metric("Down or empty", rows.filter((r) => r.Status === "down" || r.Status === "empty cage").length, "warn")}${metric("Disabled", disabled)}</div>`;
    };

    const go = (n) => {
      S.step = n;
      refresh();
      const b = body(n);
      b.innerHTML = "";
      ({ 1: step1, 2: step2, 3: step3, 4: step4, 5: step5, 6: step6 })[n]();
      sec(n).scrollIntoView({ block: "nearest", behavior: "smooth" });
    };

    const resetFrom = (n) => {
      clearInterval(S.timer);
      if (n <= 2) { S.switches = n === 1 ? null : S.switches; }
      if (n <= 3) { S.pre = null; S.ticked = new Set(); S.portFilter = ""; }
      S.applied = null; S.post = null; S.diff = null;
      S.files = {};
    };

    $$(".ddp-edit").forEach((btn) => { btn.onclick = () => {
      const n = Number(btn.closest(".ddp-step").dataset.step);
      resetFrom(n);
      go(n);
    }; });
    $("#ddpReset").onclick = () => {
      if (S.applied && !window.confirm("Start over? The changes already sent stay in place; the files you saved stay in your downloads.")) return;
      resetFrom(1);
      S.picked = new Set();
      S.chosen = new Set();
      go(1);
    };

    // ---- 1. Sites ----------------------------------------------------------------------
    function step1() {
      const b = body(1);
      b.innerHTML = `
        <div class="ddp-bar"><input type="search" data-f placeholder="Filter sites…" aria-label="Filter sites" value="${E(S.siteFilter)}"/>
          <button class="btn btn-g" type="button" data-clear>Clear</button></div>
        <div class="ddp-grid" data-list></div>
        <p class="ddp-note">Pick one site or several. The whole org can't be picked at once.</p>
        <div class="ddp-foot"><span class="muted" data-n></span>
          <button class="btn btn-p" type="button" data-next>Find connected switches →</button></div>`;
      const draw = () => {
        const q = S.siteFilter.toLowerCase();
        b.querySelector("[data-list]").innerHTML = S.sites.filter((s) => !q || s.name.toLowerCase().includes(q)).map((s) =>
          `<label class="ddp-check"><input type="checkbox" data-site="${E(s.id)}"${S.picked.has(s.id) ? " checked" : ""}/>${E(s.name)}</label>`).join("")
          || '<span class="muted ddp-note">No site matches.</span>';
        const whole = S.sites.length > 1 && S.picked.size === S.sites.length;
        b.querySelector("[data-n]").innerHTML = whole
          ? '<span class="crit">That is every site in the org. Pick fewer.</span>'
          : `${S.picked.size} of ${S.sites.length} site(s) selected`;
        b.querySelector("[data-next]").disabled = !S.picked.size || whole;
      };
      b.querySelector("[data-f]").oninput = (e) => { S.siteFilter = e.target.value.trim(); draw(); };
      b.querySelector("[data-clear]").onclick = () => { S.picked.clear(); draw(); };
      b.querySelector("[data-list]").onchange = (e) => {
        const id = e.target?.dataset?.site;
        if (!id) return;
        if (e.target.checked) S.picked.add(id); else S.picked.delete(id);
        draw();
      };
      b.querySelector("[data-next]").onclick = () => { S.switches = null; go(2); };
      draw();
    }

    // ---- 2. Switches --------------------------------------------------------------------
    async function step2() {
      const b = body(2);
      if (!S.switches) {
        const w = busy(2, "Loading switches…");
        try {
          const { switches, hidden } = await loadSwitches(ctx, [...S.picked], S.sitesById);
          S.switches = switches;
          S.hidden = hidden;
          S.chosen = new Set(switches.map((s) => s.mac));
          ctx.log(`${switches.length} connected switch(es) at ${S.picked.size} site(s); ${hidden} not connected.`, "info");
        } catch (e) {
          w.end();
          fail(2, e);
          return;
        }
        w.end();
      }
      b.innerHTML = `
        ${S.switches.length ? `<div class="res-scroll"><table class="ap-table"><thead><tr><th class="c"></th><th>Switch</th><th>Site</th>
          <th>Type</th><th>Model</th><th>MAC</th></tr></thead><tbody>
          ${S.switches.map((s) => `<tr><td class="c"><input type="checkbox" data-sw="${E(s.mac)}"${S.chosen.has(s.mac) ? " checked" : ""}
            aria-label="${E(s.name)}"/></td><td>${E(s.name)}</td><td>${E(s.site_name)}</td>
            <td>${s.members > 1 ? `<span class="pill">Virtual chassis · ${s.members}</span>` : "Standalone"}</td>
            <td>${E(s.model)}</td><td class="mono">${E(fmtMac(s.mac))}</td></tr>`).join("")}
          </tbody></table></div>`
          : '<div class="alert" style="margin:0">No connected switches at the chosen site(s).</div>'}
        ${S.hidden ? `<p class="ddp-note">${S.hidden} switch${S.hidden === 1 ? " is" : "es are"} not connected and hidden: Mist can't push a change to ${S.hidden === 1 ? "it" : "them"}.</p>` : ""}
        <div class="ddp-foot"><span class="muted" data-n></span>
          <button class="btn btn-g" type="button" data-all>Select all</button>
          <button class="btn btn-g" type="button" data-none>Select none</button>
          <button class="btn btn-p" type="button" data-next>Run pre-change inventory →</button></div>`;
      const draw = () => {
        b.querySelector("[data-n]").textContent = `${S.chosen.size} of ${S.switches.length} selected`;
        b.querySelector("[data-next]").disabled = !S.chosen.size;
      };
      b.onchange = (e) => {
        const m = e.target?.dataset?.sw;
        if (!m) return;
        if (e.target.checked) S.chosen.add(m); else S.chosen.delete(m);
        draw();
      };
      const setAll = (on) => { S.chosen = new Set(on ? S.switches.map((s) => s.mac) : []); $$("[data-sw]").forEach((i) => { i.checked = on; }); draw(); };
      b.querySelector("[data-all]").onclick = () => setAll(true);
      b.querySelector("[data-none]").onclick = () => setAll(false);
      b.querySelector("[data-next]").onclick = () => go(3);
      draw();
    }

    const inventoryInfo = (title, inv) => [
      ["Org", ctx.orgName], ["Sites", [...S.picked].map((id) => S.sitesById[id]?.name || id).join(", ")],
      ["Switches / VCs", chosenSwitches().map((s) => s.name).join(", ")], ["File", title],
      ["Taken", inv.taken.toLocaleString()], ["Mist API host", ctx.host], ["Ports", inv.rows.length],
      ["Up", inv.rows.filter((r) => r.Status === "up").length], ["Down", inv.rows.filter((r) => r.Status === "down").length],
      ["Disabled", inv.rows.filter((r) => r.Status === "disabled" || r["Port Profile"] === "disabled").length],
      ["Empty SFP cages", inv.rows.filter((r) => r.Status === "empty cage").length],
      ["Unconfigured ports", inv.rows.filter((r) => r["Profile Source"] === "Not configured").length],
      ["LAG / fabric ports (never changed)", inv.rows.filter((r) => r.Excluded).length],
      ...cliSummary(inv.problems),
    ];
    // Switches whose CLI reads failed: a Summary line, and a red "CLI Problems" sheet when there are any.
    const cliSummary = (list = []) => (list.length
      ? [["Switches with CLI problems", `${new Set(list.map((p) => p.mac)).size} (see CLI Problems)`]] : []);
    const problemRows = (list = [], inventory) => list.map((p) => ({ Inventory: inventory, ...p, __style: p.severe ? "red" : "yellow" }));
    const problemsSheet = (rows) => (rows.length ? [ctx.xlsx.sheet("CLI Problems", PROBLEM_COLS, rows, { tabColor: "C00000" })] : []);
    const cliBanner = (list = [], when) => {
      if (!list.length) return "";
      const items = list.map((p) => `<li><strong>${E(p.Switch)}</strong>: ${E(p["What Failed"])} failed (${E(p.Error)}). ${E(p.Effect)}.</li>`).join("");
      return `<div class="alert" style="margin:0">The switch CLI could not be read on every switch${when ? ` (${E(when)})` : ""}, after 3 tries:
        <ul style="margin:.4rem 0 0 1.1rem;padding:0">${items}</ul>This is also listed in the CLI Problems sheet.</div>`;
    };
    const infoSheet = (pairs) => ctx.xlsx.sheet("Summary", cols(["Item", "Value"]),
      pairs.map(([Item, Value]) => ({ Item, Value })), { autofilter: false, freeze: null, tabColor: "1F4E79" });
    const portsSheet = (rows) => ctx.xlsx.sheet("Ports", PORT_COLS, rows.map((r) => ({ ...r, __style: statusStyle(r) })));

    // ---- 3. Pre-change inventory ----------------------------------------------------------
    async function step3() {
      const b = body(3);
      if (!S.pre) {
        const w = busy(3, "Reading ports…");
        try {
          S.pre = await collectInventory(ctx, chosenSwitches(), S.sitesById, { progress: w.progress, cancelled });
          S.ticked = new Set(downPorts(S.pre.rows).map((r) => r.key));
          await saveFile("pre", "mist_ports_PRE_CHANGE", [
            infoSheet(inventoryInfo("Pre-change inventory", S.pre)), portsSheet(S.pre.rows),
            ctx.xlsx.sheet("Switches", SWITCH_COLS, S.pre.switchRows),
            ...problemsSheet(problemRows(S.pre.problems, "Pre-change")),
          ]);
        } catch (e) {
          w.end();
          S.pre = null;
          fail(3, e);
          b.insertAdjacentHTML("beforeend", '<div class="ddp-foot"><button class="btn btn-s" type="button" data-retry>Try again</button></div>');
          b.querySelector("[data-retry]").onclick = () => go(3);
          return;
        }
        w.end();
      }
      const down = downPorts(S.pre.rows).length;
      const probs = S.pre.problems || [];
      b.innerHTML = `${cliBanner(probs)}${probs.length ? `<div class="ddp-foot" style="margin-top:0"><button class="btn btn-s" type="button" data-reread>Read the switches again</button></div>` : ""}
        ${counts(S.pre.rows)}
        <p class="ddp-note">Pre-change file saved. ${plural(S.pre.rows.filter((r) => r.Status === "empty cage").length, "empty SFP cage")},
          ${plural(S.pre.rows.filter((r) => r["Profile Source"] === "Not configured").length, "unconfigured port")} and
          ${plural(neverChanged(S.pre.rows).length, "LAG / fabric port")} found. Learned MACs are the wired clients Mist saw in the last hour.</p>
        ${portTable(S.pre.rows)}
        <div class="ddp-foot"><span class="muted">${plural(down, "port")} can be disabled</span>
          <button class="btn btn-p" type="button" data-next>Review down ports →</button></div>`;
      b.querySelector("[data-next]").onclick = () => go(4);
      const re = b.querySelector("[data-reread]");
      if (re) re.onclick = () => { S.pre = null; delete S.files?.pre; go(3); };
    }

    // ---- 4. Disable ----------------------------------------------------------------------
    function step4() {
      const b = body(4);
      const cands = downPorts(S.pre.rows);
      const kept = neverChanged(S.pre.rows);
      const keptList = kept.length ? `<details><summary class="muted" style="cursor:pointer;font-size:13px">Never changed: ${plural(kept.length, "LAG / fabric port")}</summary>
        <div class="res-scroll" style="margin-top:.5rem"><table class="ap-table"><thead><tr><th>Site</th><th>Switch</th><th>Port</th><th>Status</th><th>Why</th></tr></thead><tbody>
        ${kept.map((r) => `<tr><td>${E(r.Site)}</td><td>${E(r.Switch)}</td><td class="mono">${E(r.Port)}</td><td>${pill(r.Status)}</td><td>${E(r.Excluded)}</td></tr>`).join("")}
        </tbody></table></div></details>` : "";
      if (!cands.length) {
        b.innerHTML = `<p class="muted" style="margin:0">No down, unconfigured or empty ports on the chosen switches, so there is nothing to disable.</p>
          ${keptList}
          <div class="ddp-foot"><button class="btn btn-s" type="button" data-skip>Run the post-change check anyway</button></div>`;
        b.querySelector("[data-skip]").onclick = () => { S.applied = new Map(); go(5); };
        return;
      }
      b.innerHTML = `
        <p class="ddp-note" style="font-size:13px">Every down port and empty SFP cage is ticked. Untick any you want to keep as
          they are. Ticked ports go into one <strong>disabled</strong> port entry per switch; a port with its own description
          keeps a separate entry so the description isn't lost. An empty SFP/SFP+/SFP28 cage is added as xe- only;
          on a QFX, as ge- if its 4-port group holds a 1G optic. Only physical ports are listed: management, internal, VC, LAG member and EVPN fabric
          ports are never changed.</p>
        <div class="ddp-bar"><input type="search" data-f placeholder="Filter by switch, port, profile or description…" aria-label="Filter ports" value="${E(S.portFilter)}"/>
          <button class="btn btn-g" type="button" data-all>Select all</button>
          <button class="btn btn-g" type="button" data-none>Select none</button></div>
        <div data-table></div>
        ${keptList}
        <div class="ddp-foot"><span class="muted" data-n></span>
          <button class="btn btn-d" type="button" data-go>Disable ports</button></div>`;
      const visible = () => {
        const q = S.portFilter.toLowerCase();
        return cands.filter((r) => !q || [r.Site, r.Switch, r.Port, r["Port Profile"], r.Description].join(" ").toLowerCase().includes(q));
      };
      const drawCount = () => {
        const sw = new Set(cands.filter((r) => S.ticked.has(r.key)).map((r) => r.__switchMac)).size;
        b.querySelector("[data-n]").textContent = `${S.ticked.size} of ${cands.length} port(s) ticked, on ${sw} switch(es)`;
        const go4 = b.querySelector("[data-go]");
        go4.disabled = !S.ticked.size || S.busy;
        go4.textContent = S.ticked.size ? `Disable ${plural(S.ticked.size, "port")}` : "Disable ports";
      };
      const draw = () => { b.querySelector("[data-table]").innerHTML = portTable(visible(), { pick: true, limit: 2000 }); drawCount(); };
      b.querySelector("[data-f]").oninput = (e) => { S.portFilter = e.target.value.trim(); draw(); };
      b.querySelector("[data-table]").onchange = (e) => {
        const k = e.target?.dataset?.port;
        if (!k) return;
        if (e.target.checked) S.ticked.add(k); else S.ticked.delete(k);
        drawCount();
      };
      b.querySelector("[data-all]").onclick = () => { visible().forEach((r) => S.ticked.add(r.key)); draw(); };
      b.querySelector("[data-none]").onclick = () => { visible().forEach((r) => S.ticked.delete(r.key)); draw(); };
      b.querySelector("[data-go]").onclick = async () => {
        const chosen = cands.filter((r) => S.ticked.has(r.key));
        const sw = new Set(chosen.map((r) => r.__switchMac)).size;
        const sites = new Set(chosen.map((r) => r.Site));
        if (!ctx.access?.canWrite) {
          fail(4, new Error(`Your token cannot make changes in this org (${ctx.access?.label || "permission unknown"}). Nothing was sent.`));
          return;
        }
        if (!window.confirm(`Set ${plural(chosen.length, "port")} on ${sw} switch(es) at ${[...sites].join(", ")} `
          + `to the "disabled" port profile?\n\nOrg: ${ctx.orgName}\nYour token: ${ctx.access?.label || "permission unknown"}`
          + "\n\nThis changes the switch configuration in Mist.")) return;
        const w = busy(4, "Sending changes…");
        try {
          S.applied = await applyDisable(ctx, chosen, { progress: w.progress, cancelled });
        } catch (e) {
          w.end();
          fail(4, e);
          return;
        }
        w.end();
        go(5);
      };
      draw();
    }

    // ---- 5. Post-change inventory ---------------------------------------------------------
    function step5() {
      const b = body(5);
      const applied = [...(S.applied || new Map()).values()];
      const ok = applied.filter((a) => a.result === "Applied").length;
      const failed = applied.filter((a) => /^Failed/.test(a.result)).length;
      const changed = ok > 0;
      b.innerHTML = `
        ${applied.length ? `<div class="metrics">${metric("Ports sent", applied.length)}${metric("Applied", ok, "good")}
          ${metric("Failed", failed, failed ? "crit" : "")}${metric("Switches", new Set(applied.map((a) => a.Switch)).size)}</div>` : ""}
        <div class="ddp-wait" data-wait>
          <div><div class="ddp-count" data-c>${changed ? S.waitSec : 0}s</div><div class="ddp-note">until the post-change inventory</div></div>
          <p class="ddp-note" style="flex:1;min-width:220px">Mist pushes the change to the switch, and port stats refresh about once a minute.
            Waiting a little gives a truer post-change picture.</p>
          <label><span>Wait (seconds)</span><input type="number" min="0" max="900" data-s value="${S.waitSec}"/></label>
          <button class="btn btn-p" type="button" data-now>Run now</button>
        </div>`;
      let left = changed ? S.waitSec : 0;
      const run = async () => {
        clearInterval(S.timer);
        b.querySelector("[data-wait]")?.remove();
        const w = busy(5, "Reading ports again…");
        try {
          S.post = await collectInventory(ctx, chosenSwitches(), S.sitesById, { progress: w.progress, cancelled });
          const changes = applied.map((a) => ({ ...a, Result: a.result,
            __style: a.result === "Applied" ? "green" : /^Failed/.test(a.result) ? "red" : "yellow" }));
          await saveFile("post", "mist_ports_POST_CHANGE", [
            infoSheet([...inventoryInfo("Post-change inventory", S.post), ["Ports sent", applied.length], ["Applied", ok], ["Failed", failed]]),
            portsSheet(S.post.rows),
            ctx.xlsx.sheet("Changes Applied", CHANGE_COLS, changes),
            ...problemsSheet(problemRows(S.post.problems, "Post-change")),
          ]);
          S.diff = diffInventories(S.pre.rows, S.post.rows, S.applied || new Map(),
            { pre: S.pre.problems, post: S.post.problems });
          const d = S.diff;
          const t = d.targeted;
          await saveFile("diff", "mist_ports_DIFF", [
            infoSheet([["Org", ctx.orgName], ["Pre-change taken", S.pre.taken.toLocaleString()],
              ["Post-change taken", S.post.taken.toLocaleString()], ["Ports targeted", t.length],
              ["Disabled as planned", t.filter((r) => r.__ok).length],
              ["Not reflected yet", t.filter((r) => r.__style === "yellow").length],
              ["Failed", t.filter((r) => r.__style === "red" && !r.__unverified).length],
              ["Unverified (switch CLI read failed)", t.filter((r) => r.__unverified).length],
              ["Differences", d.differences.length],
              ["Unexpected changes", d.differences.filter((r) => r.Outcome === "Unexpected change").length],
              ...cliSummary([...(S.pre.problems || []), ...(S.post.problems || [])])]),
            ctx.xlsx.sheet("Targeted Ports", TARGET_COLS, t),
            ctx.xlsx.sheet("Differences", DIFF_COLS, d.differences),
            ...problemsSheet([...problemRows(S.pre.problems, "Pre-change"), ...problemRows(S.post.problems, "Post-change")]),
          ]);
        } catch (e) {
          w.end();
          S.post = null;
          S.diff = null;
          fail(5, e);
          b.insertAdjacentHTML("beforeend", '<div class="ddp-foot"><button class="btn btn-s" type="button" data-retry>Try again</button></div>');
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

    // ---- 6. Diff ---------------------------------------------------------------------------
    function step6() {
      const b = body(6);
      const { differences, targeted } = S.diff;
      const unexpected = differences.filter((r) => r.Outcome === "Unexpected change").length;
      const tone = (s) => (s === "green" ? "p-up" : s === "red" ? "p-crit" : s === "yellow" ? "p-down" : "");
      b.innerHTML = `${cliBanner(S.pre.problems, "pre-change")}${cliBanner(S.post.problems, "post-change")}
        <div class="metrics">${metric("Disabled as planned", targeted.filter((r) => r.__ok).length, "good")}
          ${metric("Not reflected yet", targeted.filter((r) => r.__style === "yellow").length, "warn")}
          ${metric("Failed", targeted.filter((r) => r.__style === "red" && !r.__unverified).length, targeted.some((r) => r.__style === "red" && !r.__unverified) ? "crit" : "")}
          ${targeted.some((r) => r.__unverified) ? metric("Unverified (CLI read failed)", targeted.filter((r) => r.__unverified).length, "crit") : ""}
          ${metric("Unexpected changes", unexpected, unexpected ? "crit" : "")}</div>
        ${targeted.length ? `<div><h3>Ports you disabled</h3><div class="res-scroll"><table class="ap-table"><thead><tr>
          <th>Site</th><th>Switch</th><th>Port</th><th>Status</th><th>Profile</th><th>Verdict</th></tr></thead><tbody>
          ${targeted.map((r) => `<tr><td>${E(r.Site)}</td><td>${E(r.Switch)}</td><td class="mono">${E(r.Port)}</td>
            <td>${pill(r["Status Before"])} → ${pill(r["Status After"])}</td>
            <td>${E(r["Profile Before"] || "-")} → <strong>${E(r["Profile After"] || "-")}</strong></td>
            <td><span class="pill ${tone(r.__style)}">${E(r.Verdict)}</span></td></tr>`).join("")}
          </tbody></table></div></div>` : ""}
        <div><h3>Every difference, pre → post</h3>
        ${differences.length ? `<div class="res-scroll"><table class="ap-table"><thead><tr>
          <th>Site</th><th>Switch</th><th>Port</th><th>Field</th><th>Before</th><th>After</th><th>Outcome</th></tr></thead><tbody>
          ${differences.slice(0, 1000).map((r) => `<tr><td>${E(r.Site)}</td><td>${E(r.Switch)}</td><td class="mono">${E(r.Port)}</td>
            <td>${E(r.Field)}</td><td>${E(r.Before)}</td><td>${E(r.After)}</td>
            <td><span class="pill ${tone(r.__style)}">${E(r.Outcome)}</span></td></tr>`).join("")}
          </tbody></table></div>` : '<p class="muted" style="margin:0">No differences between the two inventories.</p>'}</div>
        <p class="ddp-note">Ports that show "Not reflected yet" usually catch up within a minute or two. Run the
          post-change check again to refresh the post-change and diff files.</p>
        <div class="ddp-foot">
          <button class="btn btn-s" type="button" data-again>Run the post-change check again</button>
          <button class="btn btn-p" type="button" data-new>Start over</button></div>`;
      b.querySelector("[data-again]").onclick = () => { S.post = null; S.diff = null; delete S.files.post; delete S.files.diff; go(5); };
      b.querySelector("[data-new]").onclick = () => $("#ddpReset").click();
    }

    // ---- start -------------------------------------------------------------------------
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
