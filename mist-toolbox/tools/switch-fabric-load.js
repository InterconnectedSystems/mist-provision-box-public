// Switch Fabric Load - a built-in Mist Provision Box tool (read-only).
//
// TOKEN: it never changes anything, but its switch CLI readings need an ADMIN-level
// (write-capable) API token, because Mist opens the switch shell for admin tokens
// only. With a read-only token it measures from Mist's REST stats alone.
//
// It answers two questions about the
// switching fabric at the sites you pick: HOW BUSY is it, and WHAT KIND of load
// is it under (L2 scale, MAC churn / moves, STP instability, wireless mobility,
// routing scale and churn, broadcast / multicast, throughput, control plane,
// port / event churn).
//
//   1. Sites      one site or several
//   2. Switches   the connected switches and virtual chassis there, all ticked;
//                 observation window, history lookback, CLI on/off
//   3. Measure    snapshot A, wait for the observation window, snapshot B.
//                 Rates come from B - A; Mist's event history adds context
//   4. Results    a busyness category and load profile per site and per switch,
//                 every rating with the numbers behind it, plain-language findings
//                 with recommended actions -> PDF report + .xlsx
//                 (+ an optional raw JSON of everything read, to check fields)
//
// Mist REST (GET only; an Observer token is enough):
//   /orgs/{org}/inventory?type=switch&vc=true&site_id=     switches + VC members
//   /sites/{s}/stats/devices?type=switch                    mac/arp/route table stats + capacity, CPU, memory, uptime
//   /sites/{s}/stats/ports/search?device_type=switch        per-port bps, pkts, bcast/mcast pkts, mac_count, last_flapped
//   /sites/{s}/stats                                        wireless client count
//   /sites/{s}/clients/events/count?distinct=type           wireless events by type (roams), lookback and window
//   /sites/{s}/devices/events/count?distinct=type           switch events by type (port, STP, routing...), lookback and window
//   /sites/{s}/wired_clients/count?distinct=device_mac      wired clients per switch
// Switch CLI (ctx.junosShow, read-only `show` commands; Mist opens the shell for
// admin tokens only, otherwise the tool falls back to REST):
//   show chassis routing-engine                 CPU, memory, load average
//   show ethernet-switching table               every MAC: A vs B gives learned / aged / MOVED
//     (… table summary when the table is too big to pull twice)
//   show ethernet-switching mac-learning-log    learn / delete events: a MAC learned on a new port = a move
//   show spanning-tree bridge                   topology-change count + time since last TC
//   show route summary                          per table / protocol route counts: B - A = churn
//   show arp no-resolve, show ipv6 neighbors    ARP / ND scale and churn
//   show bgp summary                            peer flaps (when BGP is running)
//   show ospf statistics                        SPF runs (when OSPF is running)
//   show evpn database                          EVPN MAC mobility (when EVPN is running)
//   show pfe route summary hw                   hardware route table use, where supported (snapshot A)
//
// Nothing is changed in Mist or on the switches. The workbook and the raw JSON
// list client MAC addresses (MAC moves): share them with care.

import { buildSwitchList } from "../lib/switchlist.js";
import { asList, junosJson } from "../lib/junos-shell.js";

// ---- Ratings ----------------------------------------------------------------------------

/**
 * Each metric is rated 0-4 against four ascending cut-offs:
 * below the first = Idle (0), then Low (1), Moderate (2), High (3), at or over the last = Severe (4).
 */
export const THRESHOLDS = {
  macPct: [5, 25, 50, 80],                 // MAC table, % of what the switch supports
  macCount: [250, 2000, 8000, 20000],      // MAC table size when no capacity is reported
  movesPerMin: [0.05, 0.5, 2, 10],         // MAC moves per minute (port to port)
  churnPctPerMin: [0.5, 2, 5, 15],         // MACs learned + aged per minute, % of the table
  stpTcPerHour: [0.5, 2, 6, 30],           // STP topology changes per hour
  roamsPerHour: [20, 200, 1000, 5000],     // wireless roams per hour at the site
  roamsPerClientHour: [0.1, 0.5, 1.5, 4],  // wireless roams per client per hour
  routePct: [5, 25, 50, 80],               // routes, % of what the switch supports
  routeCount: [200, 2000, 20000, 100000],  // unicast routes when no capacity is reported
  arpPct: [5, 25, 50, 80],
  arpCount: [200, 1000, 4000, 12000],
  routeChangesPerMin: [0.5, 5, 50, 500],   // route adds + removes per minute
  bgpFlapsPerHour: [0.1, 1, 4, 12],
  spfPerHour: [0.5, 2, 10, 60],
  arpChurnPerMin: [2, 10, 50, 200],        // ARP entries added + removed per minute
  bumPct: [2, 10, 25, 50],                 // broadcast + multicast share of received packets
  bumPps: [200, 1000, 5000, 20000],        // broadcast + multicast pps received, whole switch
  bcastPps: [50, 300, 1500, 5000],         // highest broadcast pps on one port
  uplinkUtil: [10, 40, 70, 90],            // busiest uplink, % of its speed
  portUtil: [25, 60, 85, 97],              // busiest port of any kind (capped at High)
  cpu: [15, 35, 65, 85],
  mem: [50, 70, 85, 95],
  portFlapsPerHour: [0.25, 1, 5, 20],      // ports that flapped in the lookback, per hour
  siteEventsPerHour: [2, 10, 50, 200],     // switch churn events (port, STP, MAC, routing, VC, storm)
};

export const THRESHOLD_LABELS = {
  macPct: "MAC table use (%)", macCount: "MAC table entries (no capacity reported)",
  movesPerMin: "MAC moves per minute", churnPctPerMin: "MAC learn + age per minute (% of table)",
  stpTcPerHour: "STP topology changes per hour", roamsPerHour: "Wireless roams per hour (site)",
  roamsPerClientHour: "Wireless roams per client per hour", routePct: "Route table use (%)",
  routeCount: "Unicast routes (no capacity reported)", arpPct: "ARP table use (%)", arpCount: "ARP entries (no capacity reported)",
  routeChangesPerMin: "Route changes per minute", bgpFlapsPerHour: "BGP flaps / resets per hour", spfPerHour: "OSPF SPF runs per hour",
  arpChurnPerMin: "ARP adds + removes per minute",
  bumPct: "Broadcast + multicast share of rx packets during the window (%; counts up to Low when under 100 pps; not rated under 500 unicast pps)",
  bumPps: "Broadcast + multicast pps received (whole switch)",
  bcastPps: "Peak broadcast pps on one port", uplinkUtil: "Busiest uplink (% of speed)",
  portUtil: "Busiest port of any kind (% of speed; counts up to High)", cpu: "CPU (%)", mem: "Memory (%)",
  portFlapsPerHour: "Ports flapped per hour (lookback)", siteEventsPerHour: "Switch churn events per hour (site)",
};

export const DIMENSIONS = [
  { key: "l2Scale", label: "L2 scale", weight: 1, profile: "Large L2 domain (big MAC tables)" },
  { key: "l2Churn", label: "L2 churn", weight: 1.5, profile: "MAC churn: moves and re-learning" },
  { key: "stp", label: "STP stability", weight: 1.5, profile: "STP topology changes" },
  { key: "mobility", label: "Wireless mobility", weight: 1, profile: "Mobility-heavy: many wireless roams" },
  { key: "l3Scale", label: "L3 scale", weight: 1, profile: "Routing-heavy: large route / ARP tables" },
  { key: "l3Churn", label: "L3 churn", weight: 1.5, profile: "Routing churn: route / neighbour changes" },
  { key: "bum", label: "Broadcast / multicast", weight: 1.2, profile: "Broadcast / multicast-heavy" },
  { key: "throughput", label: "Throughput", weight: 1, profile: "Throughput-heavy: busy links" },
  { key: "control", label: "Control plane", weight: 1.3, profile: "Control plane stressed (CPU / memory)" },
  { key: "events", label: "Event churn", weight: 1, profile: "Port / event churn: flapping links" },
];
export const SCORE_LABELS = ["Idle", "Low", "Moderate", "High", "Severe"];
/** Below these, a rate is too thin to rate on its own. */
export const MIN_SAMPLE = { roams: 10, clients: 20, bumPps: 100, unicastPps: 500 };
export const LEVELS = ["Quiet", "Light", "Moderate", "Busy", "Heavy", "Under stress"];
const INSTABILITY = ["l2Churn", "stp", "l3Churn", "control"];

/** Physical switch ports only: no vme, irb, ae or sub-interfaces. */
export const PHYSICAL = /^(ge|xe|et|mge|te|fe)-\d+\/\d+\/\d+$/i;
/** CLI reads that are often absent (feature off, not configured, model lacks it): no "partial" mark. */
const OPTIONAL_CLI = new Set(["maclog", "stp", "nd", "ospf", "pfe", "ping", "macsum"]);
/** The shortest window (minutes) a rate is worked out over. */
export const MIN_RATE_MIN = 1;
/** Pauses between CLI attempts for the core commands: 3 tries. */
export const CLI_RETRY_MS = [1000, 3000];
/**
 * After a command times out (the shell's 30 s limit), wait this long before the next command on that
 * switch: the switch is still sending the dropped reply, and a new session opens slowly until it is done.
 */
export const CLI_SETTLE_MS = 8000;
/**
 * Above this many MACs (from the table summary, else Mist's stats) only the summary is read: the whole
 * table, and the EVPN database, as JSON take longer than the shell's 30 s limit on big or VC switches.
 */
export const FULL_TABLE_MAX = 3000;
/** After this many commands in a row time out (or fail to open a session), the rest of that switch is skipped. */
export const CLI_GIVE_UP = 3;
/** The shell's own per-command limit gave up. */
const TIMED_OUT = /did not answer within/i;
/** The session itself failed to open (prompt, screen settings), not the command. */
const SESSION_START = /set cli screen|waiting for the prompt|starting the CLI|did not open|closed the CLI session|network error/i;

// ---- Small helpers ----------------------------------------------------------------------

export const num = (v) => {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v.trim())) return Number(v.trim());
  return null;
};
const str = (v) => (v === undefined || v === null || typeof v === "object" ? "" : String(v).trim());
export const hex = (m) => String(m ?? "").toLowerCase().replace(/[^0-9a-f]/g, "");
const MAC_TEXT = /\b(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}\b|\b[0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4}\b/i;
export const isMac = (v) => typeof v === "string"
  && (/^(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i.test(v.trim()) || /^[0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4}$/i.test(v.trim())
    || /^[0-9a-f]{12}$/i.test(v.trim()));
export const fmtMac = (m) => (m && m.length === 12 ? m.match(/../g).join(":") : m || "");
const pct = (count, limit) => (num(count) !== null && num(limit) !== null && limit > 0 ? (count / limit) * 100 : null);
const sum = (xs) => xs.reduce((a, b) => a + (b || 0), 0);
const toSec = (v) => { const n = num(v); return n === null ? null : n > 1e12 ? n / 1000 : n; };
export const fmtN = (n) => (n === null || n === undefined || !Number.isFinite(n) ? "-" : Math.round(n).toLocaleString("en-US"));
export const fmt1 = (n) => (n === null || n === undefined || !Number.isFinite(n) ? "-"
  : (Math.round(n * 10) / 10).toLocaleString("en-US", { maximumFractionDigits: 1 }));
export const fmtDur = (s) => (s === null || s === undefined ? "-" : s < 90 ? `${Math.round(s)} s` : s < 5400 ? `${Math.round(s / 60)} min`
  : s < 172800 ? `${fmt1(s / 3600)} h` : `${fmt1(s / 86400)} d`);

/** Junos JSON straight from the shell is wrapped ([{"data": …}]); unwrap it once. */
export const unwrap = (raw) => (raw && typeof raw === "object" && Object.values(raw).some(Array.isArray) ? junosJson(raw) : raw);

/** Every plain object anywhere in a value, parents before children. */
export function objects(v, out = []) {
  if (Array.isArray(v)) for (const x of v) objects(x, out);
  else if (v && typeof v === "object") {
    out.push(v);
    for (const x of Object.values(v)) objects(x, out);
  }
  return out;
}
/** The first scalar value of `o` whose key matches. */
const pick = (o, re) => {
  for (const [k, v] of Object.entries(o)) if (re.test(k) && (typeof v === "string" || typeof v === "number")) return v;
  return undefined;
};
/** Every number anywhere in `v` stored under a key that matches. */
export function numsByKey(v, re) {
  const out = [];
  for (const o of objects(v)) for (const [k, x] of Object.entries(o)) if (re.test(k) && num(x) !== null) out.push(num(x));
  return out;
}

/** "0 days 00:12:34", "1w2d 03:04:05", "00:01:23", "45" (seconds) -> seconds. */
export function parseDur(v) {
  if (typeof v === "number") return v;
  const s = str(v).toLowerCase();
  if (!s) return null;
  if (/^\d+$/.test(s)) return Number(s);
  let t = 0;
  let hit = false;
  const w = /(\d+)\s*w/.exec(s);
  if (w) { t += Number(w[1]) * 604800; hit = true; }
  const d = /(\d+)\s*d/.exec(s);
  if (d) { t += Number(d[1]) * 86400; hit = true; }
  const hms = /(\d+):(\d{2})(?::(\d{2}))?/.exec(s);
  if (hms) {
    t += hms[3] !== undefined ? Number(hms[1]) * 3600 + Number(hms[2]) * 60 + Number(hms[3]) : Number(hms[1]) * 60 + Number(hms[2]);
    hit = true;
  } else {
    const h = /(\d+)\s*h/.exec(s);
    if (h) { t += Number(h[1]) * 3600; hit = true; }
    const m = /(\d+)\s*m(?!s)/.exec(s);
    if (m) { t += Number(m[1]) * 60; hit = true; }
    const sec = /(\d+)\s*s/.exec(s);
    if (sec) { t += Number(sec[1]); hit = true; }
  }
  return hit ? t : null;
}

/** 0-4 against four ascending cut-offs; null when there is no value. */
export function band(v, cuts) {
  if (v === null || v === undefined || !Number.isFinite(v)) return null;
  let s = 0;
  for (const c of cuts) if (v >= c) s += 1;
  return s;
}
const maxS = (...xs) => { const v = xs.filter((x) => x !== null && x !== undefined); return v.length ? Math.max(...v) : null; };

// ---- CLI parsers (pure; each takes a raw or unwrapped junosShow reply) ------------------

/** `show ethernet-switching table`: every MAC with its VLAN and port. */
export function parseMacTable(raw) {
  const j = unwrap(raw);
  const entries = new Map();
  for (const o of objects(j)) {
    const mk = Object.keys(o).find((k) => /mac-address|mac-addr|^mac$/i.test(k) && isMac(o[k]));
    if (!mk) continue;
    const mac = hex(o[mk]);
    const vlan = str(pick(o, /vlan-name|vlan-id|vlan$|l2-domain|bridge-domain|vni/i));
    const ifn = str(pick(o, /logical-interface|interface-name|^interface$|-interface$/i)).replace(/\.0$/, "");
    const flags = str(pick(o, /flags|mac-type|entry-type/i));
    entries.set(`${mac}|${vlan}`, { mac, vlan, ifn, flags });
  }
  if (!entries.size) {
    // An empty table is real on an idle switch; anything else (an error text) has no count either.
    const n = numsByKey(j, /count|total|entries/i);
    if (!n.length && !objects(j).length) throw new Error("the reply held no MAC table");
  }
  return { entries, count: entries.size, vlans: new Set([...entries.values()].map((e) => e.vlan)).size, summary: false };
}

/** `show ethernet-switching table summary`: the MAC count only. */
export function parseMacSummary(raw) {
  const j = unwrap(raw);
  const n = numsByKey(j, /(mac|entr).*(count|total)|(count|total).*(mac|entr)|^total|learned/i);
  if (!n.length) throw new Error("the reply held no MAC count");
  return { entries: null, count: Math.max(...n), vlans: null, summary: true };
}

const IFN_TEXT = /\b((?:ge|xe|et|mge|te|fe|ae|vtep|esi)[-.][\w/.:]+)/i;
const actionOf = (text) => (/delet|aged?\b|remov|flush/i.test(text) ? "delete" : /move/i.test(text) ? "move" : "learn");

/**
 * `show ethernet-switching mac-learning-log`: learn / delete events. Junos may
 * send structured entries or plain log lines; both are read. Each event keeps
 * a `key` (its full text) so the events new between two snapshots can be found.
 */
export function parseMacLog(raw) {
  const j = unwrap(raw);
  const events = [];
  for (const o of objects(j)) {
    const scalars = Object.entries(o).filter(([, v]) => typeof v === "string" || typeof v === "number" || v === true);
    const mk = scalars.find(([k, v]) => /mac/i.test(k) && isMac(String(v)));
    if (mk) {
      const text = scalars.map(([k, v]) => (v === true ? k : String(v))).join(" ");
      events.push({
        mac: hex(mk[1]),
        vlan: str(pick(o, /vlan|bridge-domain|l2-domain|vni/i)),
        ifn: str(pick(o, /interface|ifl|ifd|port/i)).replace(/\.0$/, ""),
        action: actionOf(text),
        time: str(pick(o, /time|stamp|date/i)),
        key: scalars.map(([k, v]) => `${k}=${v}`).join("|"),
      });
      continue;
    }
    for (const [, v] of scalars) {
      if (typeof v !== "string" || !MAC_TEXT.test(v)) continue;
      for (const line of v.split(/\n/)) {
        const mm = MAC_TEXT.exec(line);
        if (!mm) continue;
        const vl = /vlan(?:[_ -]?(?:name|id))?\s*[:=]?\s*(\S+)/i.exec(line);
        events.push({
          mac: hex(mm[0]), vlan: vl ? vl[1] : "", ifn: (IFN_TEXT.exec(line)?.[1] || "").replace(/\.0$/, ""),
          action: actionOf(line), time: "", key: line.trim(),
        });
      }
    }
  }
  return { events };
}

/** The log events in `b` that were not in `a` (the log is a ring buffer). */
export function newLogEvents(a, b) {
  const seen = new Map();
  for (const e of a) seen.set(e.key, (seen.get(e.key) || 0) + 1);
  const out = [];
  for (const e of b) {
    const n = seen.get(e.key) || 0;
    if (n) seen.set(e.key, n - 1); else out.push(e);
  }
  return out;
}

/** MAC + VLAN learned on a different port than before = one move. */
export function macMovesFromLog(events) {
  const by = new Map();
  for (const e of events) {
    if (e.action === "delete" || !e.ifn) continue;
    const k = `${e.mac}|${e.vlan}`;
    const r = by.get(k) || { mac: e.mac, vlan: e.vlan, ports: [], last: "", moves: 0 };
    if (r.last && r.last !== e.ifn) r.moves += 1;
    if (e.action === "move" && (!r.last || r.last === e.ifn)) r.moves += 1;
    r.last = e.ifn;
    if (!r.ports.includes(e.ifn)) r.ports.push(e.ifn);
    by.set(k, r);
  }
  return [...by.values()].filter((r) => r.moves > 0);
}

/** Two full MAC tables: what was learned, what aged out, and what moved port. */
export function tableDiff(a, b) {
  let learned = 0;
  let aged = 0;
  const moved = [];
  for (const [k, e] of b) {
    const old = a.get(k);
    if (!old) learned += 1;
    else if (old.ifn && e.ifn && old.ifn !== e.ifn) moved.push({ mac: e.mac, vlan: e.vlan, from: old.ifn, to: e.ifn });
  }
  for (const k of a.keys()) if (!b.has(k)) aged += 1;
  return { learned, aged, moved };
}

/** `show spanning-tree bridge`: topology changes since boot (all instances) and the latest one. */
export function parseStp(raw) {
  const j = unwrap(raw);
  const tc = numsByKey(j, /topology-change-count|tc-count/i);
  const since = [];
  for (const o of objects(j)) {
    for (const [k, v] of Object.entries(o)) {
      if (/time-since-last-(tc|topology)|last-topology-change/i.test(k)) {
        const s = parseDur(v);
        if (s !== null) since.push(s);
      }
    }
  }
  return {
    tcCount: tc.length ? sum(tc) : null,
    lastTcSec: since.length ? Math.min(...since) : null,
    instances: tc.length,
  };
}

/** `show route summary`: per table, destination / active / total counts and per-protocol route counts. */
export function parseRouteSummary(raw) {
  const j = unwrap(raw);
  const info = j?.["route-summary-information"] || j;
  const tables = asList(info?.["route-table"]).map((t) => ({
    table: str(t?.["table-name"]),
    dest: num(t?.["destination-count"]),
    total: num(t?.["total-route-count"]),
    active: num(t?.["active-route-count"]),
    holddown: num(t?.["holddown-route-count"]),
    hidden: num(t?.["hidden-route-count"]),
    protocols: asList(t?.protocols).map((p) => ({
      proto: str(p?.["protocol-name"]), routes: num(p?.["protocol-route-count"]), active: num(p?.["active-route-count"]),
    })).filter((p) => p.proto),
  })).filter((t) => t.table);
  if (!tables.length) throw new Error("the reply listed no route tables");
  const protocols = new Set(tables.flatMap((t) => t.protocols.map((p) => p.proto.toUpperCase())));
  const unicast = sum(tables.filter((t) => /(^|\.)inet6?\.0$/.test(t.table)).map((t) => t.dest ?? t.active));
  const evpn = sum(tables.filter((t) => /evpn/i.test(t.table)).map((t) => t.dest ?? t.active));
  return { tables, protocols, unicast, evpn };
}

/** Route churn between two summaries: per table and protocol, B - A; changes = sum of |delta|. */
export function routeChurn(a, b) {
  if (!a || !b) return null;
  const mapOf = (r) => {
    const m = new Map();
    for (const t of r.tables) {
      if (t.protocols.length) {
        for (const p of t.protocols) m.set(`${t.table}|${p.proto}`, { table: t.table, proto: p.proto, n: p.routes ?? p.active ?? 0 });
      } else {
        m.set(`${t.table}|(all)`, { table: t.table, proto: "(all)", n: t.total ?? t.dest ?? 0 });
      }
    }
    return m;
  };
  const ma = mapOf(a);
  const mb = mapOf(b);
  const rows = [];
  let changes = 0;
  for (const k of new Set([...ma.keys(), ...mb.keys()])) {
    const x = ma.get(k);
    const y = mb.get(k);
    const av = x?.n ?? 0;
    const bv = y?.n ?? 0;
    changes += Math.abs(bv - av);
    rows.push({ table: (x || y).table, proto: (x || y).proto, a: av, b: bv, delta: bv - av });
  }
  return { rows, changes };
}

/** `show bgp summary`: peers with state, flap count and time in state. */
export function parseBgp(raw) {
  const j = unwrap(raw);
  const info = j?.["bgp-information"] || j;
  const peers = asList(info?.["bgp-peer"]).map((p) => ({
    addr: str(p?.["peer-address"]), as: str(p?.["peer-as"]), state: str(p?.["peer-state"]),
    flaps: num(p?.["flap-count"]) ?? 0, elapsed: parseDur(p?.["elapsed-time"]),
  })).filter((p) => p.addr);
  return { peers, down: peers.filter((p) => p.state && !/^establ/i.test(p.state)).length };
}

/** BGP churn: flap-count increases plus sessions that came up during the window. */
export function bgpChurn(a, b, windowSec) {
  if (!b) return null;
  const byA = new Map((a?.peers || []).map((p) => [p.addr, p]));
  let flaps = 0;
  const rows = b.peers.map((p) => {
    const q = byA.get(p.addr);
    const f = q ? Math.max(0, p.flaps - q.flaps) : 0;
    const reset = !f && p.elapsed !== null && windowSec !== null && p.elapsed < windowSec;
    flaps += f + (reset ? 1 : 0);
    return { ...p, flapsInWindow: f + (reset ? 1 : 0) };
  });
  return { rows, flaps, down: b.down, peers: b.peers.length };
}

/** `show ospf statistics`: SPF runs, if the reply carries them. */
export function parseOspf(raw) {
  const j = unwrap(raw);
  const n = numsByKey(j, /spf.*(run|count|total)|(run|count|total).*spf|^spf$/i);
  return { spf: n.length ? Math.max(...n) : null };
}

/** `show evpn database`: active source per MAC; a source that changes between snapshots = a move. */
export function parseEvpnDb(raw) {
  const j = unwrap(raw);
  const entries = new Map();
  for (const o of objects(j)) {
    const mk = Object.keys(o).find((k) => /mac-address/i.test(k) && isMac(str(o[k])));
    if (!mk) continue;
    const vni = str(pick(o, /vni|vlan|domain/i));
    entries.set(`${hex(o[mk])}|${vni}`, str(pick(o, /active-source|source/i)));
  }
  return { entries, count: entries.size };
}

/** `show chassis routing-engine`: CPU, memory and load of the master routing engine. */
export function parseRe(raw) {
  const j = unwrap(raw);
  const res = objects(j).filter((o) => Object.keys(o).some((k) => /^cpu-idle/i.test(k)));
  if (!res.length) throw new Error("the reply held no CPU figures");
  const rows = res.map((o) => {
    const idle = num(o["cpu-idle"]) ?? num(o["cpu-idle1"]) ?? num(pick(o, /^cpu-idle/i));
    return {
      role: str(o["mastership-state"]),
      cpu: idle === null ? null : 100 - idle,
      mem: num(o["memory-buffer-utilization"]) ?? num(pick(o, /memory.*util/i)),
      load: num(o["load-average-one"]),
    };
  });
  const master = rows.find((r) => /master|primary/i.test(r.role)) || rows[0];
  return { cpu: master.cpu, mem: master.mem, load: master.load, engines: rows.length };
}

/** `show arp no-resolve` / `show ipv6 neighbors`: the entries, as "ip|mac" keys. */
export function parseNeighbors(raw) {
  const j = unwrap(raw);
  const entries = new Set();
  for (const o of objects(j)) {
    const ip = str(pick(o, /^ip-address$|nd-neighbor-address|^neighbor-address$/i));
    if (!ip) continue;
    entries.add(`${ip}|${hex(pick(o, /mac-address|l2-address|link-layer/i))}`);
  }
  const c = num(j?.["arp-table-information"]?.["arp-entry-count"]);
  return { entries, count: entries.size || c || 0 };
}

/** `show pfe route summary hw`: the highest use percentage it reports, if any. */
export function parsePfe(raw) {
  const j = unwrap(raw);
  const p = numsByKey(j, /percent|util/i).filter((x) => x >= 0 && x <= 100);
  return { maxPct: p.length ? Math.max(...p) : null };
}

const setDiff = (a, b) => {
  let n = 0;
  for (const k of b) if (!a.has(k)) n += 1;
  for (const k of a) if (!b.has(k)) n += 1;
  return n;
};

// ---- REST helpers -----------------------------------------------------------------------

/** Table sizes, capacity and health from one record of /stats/devices. */
export function tableStats(dev) {
  const d = dev || {};
  const mts = d.mac_table_stats || {};
  const rs = d.route_summary_stats || {};
  const arp = d.arp_table_stats || {};
  const out = {
    macCount: num(mts.mac_table_count) ?? num(mts.count),
    macMax: num(mts.max_mac_entries_supported) ?? num(mts.max),
    routes: num(rs.total_routes) ?? num(rs.fib_routes),
    routeMax: num(rs.max_unicast_routes_supported),
    arp: num(arp.arp_table_count),
    arpMax: num(arp.max_entries_supported),
    cpu: null, mem: num(d.memory_stat?.usage), uptime: num(d.uptime),
  };
  const cs = d.cpu_stat || {};
  out.cpu = num(cs.usage) ?? (num(cs.idle) !== null ? 100 - cs.idle : null);
  for (const mod of asList(d.module_stat)) {
    for (const r of asList(mod?.network_resources)) {
      const t = String(r?.type || "");
      const lim = num(r?.limit);
      if (!lim) continue;
      if (/mac/i.test(t) && out.macMax === null) { out.macMax = lim; out.macCount ??= num(r.count); }
      if (/fib|route/i.test(t) && out.routeMax === null) { out.routeMax = lim; out.routes ??= num(r.count); }
      if (/arp|host/i.test(t) && out.arpMax === null) { out.arpMax = lim; out.arp ??= num(r.count); }
    }
  }
  return out;
}

/** Rows of a /…/count reply: [{key, count}]. */
export const countRows = (resp, distinct = "type") => asList(resp?.results ?? resp)
  .filter((r) => r && typeof r === "object")
  .map((r) => ({ key: String(r[distinct] ?? r.type ?? ""), count: num(r.count) ?? 0 }));

export const ROAM = /ROAM|FBT|OKC/i;

/** Which family of churn a Mist event type belongs to. */
export function eventBucket(type) {
  const t = String(type || "").toUpperCase();
  if (ROAM.test(t)) return "Roam";
  if (/STP|SPANNING|BPDU|TOPOLOGY/.test(t)) return "STP";
  if (/MAC_(MOVE|LIMIT|FLAP|DUP)|DUPLICATE_MAC/.test(t)) return "MAC";
  if (/STORM/.test(t)) return "Storm";
  if (/BGP|OSPF|EVPN|ROUTE|NEIGHBOR|PEER|ISIS|VRRP/.test(t)) return "Routing";
  if (/(^|_)VC_|VIRTUAL_CHASSIS/.test(t)) return "Virtual chassis";
  if (/PORT|LINK|FLAP|LACP|INTERFACE/.test(t)) return "Port";
  if (/DHCP|ARP/.test(t)) return "DHCP / ARP";
  if (/POE/.test(t)) return "PoE";
  if (/RESTART|REBOOT|CONNECT|UPGRADE|CONFIG|FIRMWARE/.test(t)) return "Device / config";
  return "Other";
}
export const CHURN_BUCKETS = new Set(["STP", "MAC", "Storm", "Routing", "Virtual chassis", "Port"]);

/** Per-port load from two /stats/ports/search snapshots of one switch. */
export function portMetrics(portsA, portsB, { nowSec, lookbackSec, restSec }) {
  const byA = new Map(portsA.map((p) => [`${hex(p.mac)}|${p.port_id}`, p]));
  const rows = [];
  let dPk = 0;
  let dBum = 0;
  let cPk = 0;
  let cBum = 0;
  let bumRate = 0;
  let ucRate = 0;
  let rated = false;
  for (const p of portsB) {
    const port = str(p.port_id);
    if (!PHYSICAL.test(port)) continue;
    const a = byA.get(`${hex(p.mac)}|${p.port_id}`);
    const speed = num(p.speed);
    const up = p.up === true;
    const rxBps = num(p.rx_bps) ?? 0;
    const txBps = num(p.tx_bps) ?? 0;
    const util = up && speed ? (Math.max(rxBps, txBps) / (speed * 1e6)) * 100 : null;
    const d = (k) => (a && num(p[k]) !== null && num(a[k]) !== null && p[k] >= a[k] ? p[k] - a[k] : null);
    const sb = toSec(p.last_seen);
    const sa = toSec(a?.last_seen);
    const dRx = d("rx_pkts");
    let el = sb && sa && sb > sa ? sb - sa : null;
    if (el === null && dRx) el = restSec || null;
    const dB = d("rx_bcast_pkts");
    const dM = d("rx_mcast_pkts");
    const bcastPps = el && dB !== null ? dB / el : null;
    const mcastPps = el && dM !== null ? dM / el : null;
    if (el && dRx) {
      const bum = (dB || 0) + (dM || 0);
      dPk += dRx; dBum += bum;
      // rx_pkts normally includes broadcast + multicast; when it is smaller, it leaves them out.
      ucRate += (bum > dRx ? dRx : dRx - bum) / el;
    }
    if (el && (dB !== null || dM !== null)) { bumRate += (bcastPps || 0) + (mcastPps || 0); rated = rated || Boolean(dRx); }
    cPk += num(p.rx_pkts) || 0;
    cBum += (num(p.rx_bcast_pkts) || 0) + (num(p.rx_mcast_pkts) || 0);
    const usage = str(p.port_usage);
    const macs = num(p.mac_count);
    const uplink = /uplink|evpn|trunk|fabric|core|inter.?switch|lag/i.test(usage) || (speed >= 10000 && (macs ?? 0) >= 20);
    const flapped = toSec(p.last_flapped);
    rows.push({
      port, usage, up, speed, rxMbps: rxBps / 1e6, txMbps: txBps / 1e6, util, bcastPps, mcastPps,
      bumPct: dRx ? (((dB || 0) + (dM || 0)) / dRx) * 100 : null, macs, macLimit: num(p.mac_limit),
      stp: str(p.stp_state), uplink, lastFlapped: flapped,
      flappedRecently: Boolean(flapped && nowSec && flapped >= nowSec - lookbackSec),
      errors: (num(p.rx_errors) || 0) + (num(p.tx_errors) || 0),
    });
  }
  const ups = rows.filter((r) => r.util !== null);
  const upl = ups.filter((r) => r.uplink);
  return {
    rows,
    // Only traffic during the window is rated. Running totals (since the counters were last
    // cleared or the switch booted) are kept for reference, never scored.
    // More broadcast + multicast than packets in total means rx_pkts leaves them out: add them back in.
    bumPct: dPk > 0 ? (dBum / (dBum > dPk ? dPk + dBum : dPk)) * 100 : null,
    bumPps: rated ? bumRate : null,
    unicastPps: rated ? ucRate : null,
    bumPctLifetime: cPk > 0 ? (cBum / cPk) * 100 : null,
    bumBasis: dPk > 0 ? "window" : cPk > 0 ? "no change" : "",
    peakBcastPps: maxS(...rows.map((r) => r.bcastPps)),
    peakUtil: maxS(...ups.map((r) => r.util)),
    peakUtilPort: ups.sort((x, y) => y.util - x.util)[0]?.port || "",
    peakUplinkUtil: maxS(...upl.map((r) => r.util)),
    peakUplinkPort: upl.sort((x, y) => y.util - x.util)[0]?.port || "",
    totalMbps: sum(rows.map((r) => r.rxMbps + r.txMbps)),
    portFlaps: rows.filter((r) => r.flappedRecently).length,
    macsOnPorts: sum(rows.map((r) => r.macs)),
    portsUp: rows.filter((r) => r.up).length,
  };
}

// ---- Scoring ----------------------------------------------------------------------------

const NA = (why = "no data") => ({ score: null, why });
const cap = (s, c) => (s === null ? null : Math.min(s, c));

/** One switch's metrics -> a score (0-4) and a "why" per dimension. Mobility is site-level. */
export function scoreSwitch(m) {
  const T = THRESHOLDS;
  const d = {};
  d.l2Scale = m.macPct !== null && m.macPct !== undefined
    ? { score: band(m.macPct, T.macPct), why: `${fmtN(m.macCount)} MACs, ${fmt1(m.macPct)}% of ${fmtN(m.macMax)}${m.vlans ? ` across ${m.vlans} VLAN${m.vlans === 1 ? "" : "s"}` : ""}` }
    : m.macCount !== null && m.macCount !== undefined
      ? { score: band(m.macCount, T.macCount), why: `${fmtN(m.macCount)} MACs (no capacity reported)` }
      : NA();

  if (m.movesKnown || m.churnPerMin !== null) {
    // A move or two in a short window extrapolates to a big rate: count no higher than Moderate below 3 moves.
    const mv = m.movesKnown ? band(m.movesPerMin, T.movesPerMin) : null;
    const s = maxS(m.moves < 3 ? cap(mv, 2) : mv, band(m.churnPctPerMin, T.churnPctPerMin));
    const parts = [];
    if (m.movesKnown) parts.push(`${fmtN(m.moves)} MAC move${m.moves === 1 ? "" : "s"} (${fmt1(m.movesPerMin)}/min)`);
    if (m.learned !== null) parts.push(`${fmtN(m.learned)} learned / ${fmtN(m.aged)} aged`);
    else if (m.logEvents !== null) parts.push(`${fmtN(m.logEvents)} learning-log events`);
    parts.push(`in ${fmt1(m.minutes)} min`);
    if (m.evpnMoves) parts.push(`${m.evpnMoves} EVPN moves`);
    if (m.loopMac) parts.push(`possible loop: ${fmtMac(m.loopMac.mac)} moved ${m.loopMac.count}x`);
    // One MAC bouncing between ports is the classic loop signature.
    const loop = m.loopMac ? (m.loopMac.count >= 10 ? 4 : 3) : null;
    d.l2Churn = { score: maxS(s, loop), why: parts.join(", ") };
  } else d.l2Churn = NA("MAC table / learning log not read (switch CLI)");

  if (m.stpTcPerHour !== null) {
    d.stp = {
      score: m.stpTc < 2 ? cap(band(m.stpTcPerHour, T.stpTcPerHour), 2) : band(m.stpTcPerHour, T.stpTcPerHour),
      why: `${fmtN(m.stpTc)} topology change${m.stpTc === 1 ? "" : "s"} in window (${fmt1(m.stpTcPerHour)}/h)`
        + `${m.stpLastTcSec !== null ? `, last ${fmtDur(m.stpLastTcSec)} ago` : ""}${m.stpTotalTc !== null ? `, ${fmtN(m.stpTotalTc)} since boot` : ""}`,
    };
  } else d.stp = NA(m.stpOff ? "STP not running" : "spanning tree not read (switch CLI)");

  const rs = m.routePct !== null ? band(m.routePct, T.routePct) : band(m.routes, T.routeCount);
  const as = m.arpPct !== null ? band(m.arpPct, T.arpPct) : band(m.arp, T.arpCount);
  if (rs !== null || as !== null) {
    const parts = [];
    if (m.routes !== null) parts.push(`${fmtN(m.routes)} routes${m.routePct !== null ? ` (${fmt1(m.routePct)}% of ${fmtN(m.routeMax)})` : ""}`);
    if (m.evpnRoutes) parts.push(`${fmtN(m.evpnRoutes)} EVPN`);
    if (m.arp !== null) parts.push(`${fmtN(m.arp)} ARP${m.arpPct !== null ? ` (${fmt1(m.arpPct)}%)` : ""}`);
    if (m.nd) parts.push(`${fmtN(m.nd)} ND`);
    if (m.hwPct !== null) parts.push(`hardware tables ${fmt1(m.hwPct)}% used`);
    d.l3Scale = { score: maxS(rs, as, m.hwPct !== null ? band(m.hwPct, T.routePct) : null), why: parts.join(", ") };
  } else d.l3Scale = NA();

  {
    const s = maxS(band(m.routeChangesPerMin, T.routeChangesPerMin),
      m.bgpFlaps < 2 ? cap(band(m.bgpFlapsPerHour, T.bgpFlapsPerHour), 3) : band(m.bgpFlapsPerHour, T.bgpFlapsPerHour),
      band(m.spfPerHour, T.spfPerHour), band(m.arpChurnPerMin, T.arpChurnPerMin), m.bgpDown ? 3 : null);
    const parts = [];
    if (m.routeChanges !== null) parts.push(`${fmtN(m.routeChanges)} route changes (${fmt1(m.routeChangesPerMin)}/min)`);
    if (m.bgpPeers) parts.push(`BGP ${m.bgpPeers} peers, ${fmtN(m.bgpFlaps)} flaps${m.bgpDown ? `, ${m.bgpDown} DOWN` : ""}`);
    if (m.spf !== null) parts.push(`${fmtN(m.spf)} SPF runs`);
    if (m.arpChurn !== null) parts.push(`${fmtN(m.arpChurn)} ARP adds/removes`);
    d.l3Churn = s === null ? NA("route summary not read (switch CLI)") : { score: s, why: `${parts.join(", ")} in ${fmt1(m.minutes)} min` };
  }

  if (m.bumPct === null || m.bumPct === undefined) {
    d.bum = NA(m.bumBasis === "no change"
      ? `not rated: Mist's port counters did not change during the ${fmt1(m.minutes)} min window (Mist refreshes them every few `
        + `minutes; use a window of 10 min or more). For reference only, running totals since the counters were last cleared or `
        + `the switch booted: ${fmt1(m.bumPctLifetime)}% broadcast/multicast`
      : "no port statistics");
  } else {
    // A high share of very little traffic is control-plane chatter (BPDUs, LLDP, ARP, mDNS), not load.
    // A switch with no user traffic (an idle uplink switch) sees only control and flooded traffic, so
    // its share is near 100% by nature: then only the absolute volume is rated.
    const share = band(m.bumPct, T.bumPct);
    const thin = m.bumPps !== null && m.bumPps !== undefined && m.bumPps < MIN_SAMPLE.bumPps;
    const idle = m.unicastPps !== null && m.unicastPps !== undefined && m.unicastPps < MIN_SAMPLE.unicastPps;
    d.bum = {
      score: maxS(idle ? null : thin ? cap(share, 1) : share, band(m.bumPps, T.bumPps), band(m.peakBcastPps, T.bcastPps)) ?? 0,
      why: `${fmt1(m.bumPct)}% of rx packets broadcast/multicast during the window, ${fmtN(m.bumPps)} pps across the switch`
        + `${m.peakBcastPps !== null ? `, peak ${fmtN(m.peakBcastPps)} broadcast pps on one port` : ""}`
        + (idle
          ? `; the share is not rated: the switch carries almost no user traffic (${fmtN(m.unicastPps)} unicast pps, under `
            + `${MIN_SAMPLE.unicastPps}), so what it receives is control and flooded traffic; only the volume is rated`
          : thin && share > 1 ? `; the share counts only as Low because the volume is under ${MIN_SAMPLE.bumPps} pps` : ""),
    };
  }

  {
    const s = maxS(band(m.peakUplinkUtil, T.uplinkUtil), cap(band(m.peakUtil, T.portUtil), 3));
    d.throughput = s === null ? NA() : {
      score: s,
      why: [m.peakUplinkUtil !== null ? `uplink peak ${fmt1(m.peakUplinkUtil)}% (${m.peakUplinkPort})` : "",
        m.peakUtil !== null ? `any port peak ${fmt1(m.peakUtil)}% (${m.peakUtilPort})` : "",
        `${fmt1(m.totalMbps / 1000)} Gbps through all ports`].filter(Boolean).join(", "),
    };
  }

  {
    const s = maxS(band(m.cpu, T.cpu), band(m.mem, T.mem));
    d.control = s === null ? NA() : {
      score: s,
      why: [m.cpu !== null ? `CPU ${fmt1(m.cpu)}%` : "", m.mem !== null ? `memory ${fmt1(m.mem)}%` : "",
        m.load !== null ? `load ${fmt1(m.load)}` : ""].filter(Boolean).join(", "),
    };
  }

  d.events = m.portFlapsPerHour === null ? NA() : {
    score: band(m.portFlapsPerHour, T.portFlapsPerHour),
    why: `${fmtN(m.portFlaps)} port${m.portFlaps === 1 ? "" : "s"} flapped in the last ${fmtDur(m.lookbackSec)}`
      + `${m.recentReboot ? `; rebooted ${fmtDur(m.uptime)} ago` : ""}`,
  };
  d.mobility = NA("site-level (wireless)");
  return d;
}

/** Busyness level (0-5) and a 0-100 load index from the dimension scores. */
export function categorise(scores) {
  const vals = DIMENSIONS.map((x) => [x, scores[x.key]]).filter(([, s]) => s !== null && s !== undefined);
  if (!vals.length) return { level: null, label: "Unknown", index: null };
  const max = Math.max(...vals.map(([, s]) => s));
  const atLeast = (n) => vals.filter(([, s]) => s >= n).length;
  let level;
  if (max === 0) level = 0;
  else if (max === 1) level = 1;
  else if (max === 2) level = atLeast(2) >= 3 ? 3 : 2;
  else if (max === 3) level = atLeast(3) >= 3 ? 4 : 3;
  else level = INSTABILITY.some((k) => scores[k] === 4) || atLeast(4) >= 2 ? 5 : 4;
  const wSum = sum(vals.map(([x]) => x.weight));
  const wMean = sum(vals.map(([x, s]) => x.weight * s)) / (wSum * 4);
  const index = Math.round(100 * (0.6 * (max / 4) + 0.4 * wMean));
  return { level, label: LEVELS[level], index };
}

/** What kind of load: the top one or two dimensions, in plain words. */
export function profile(scores) {
  const s = (k) => scores[k] ?? -1;
  if (s("l2Churn") >= 3 && s("stp") >= 3) return "L2 instability: MAC moves and STP topology changes together (look for a loop)";
  const ranked = DIMENSIONS.filter((x) => s(x.key) >= 2)
    .sort((a, b) => s(b.key) * b.weight - s(a.key) * a.weight);
  if (!ranked.length) return "Steady: nothing above Low";
  if (s("mobility") >= 2 && s("l2Churn") >= 2) {
    const rest = ranked.find((x) => x.key !== "mobility" && x.key !== "l2Churn");
    return `Mobility-heavy: wireless roams drive MAC re-learning${rest ? ` + ${rest.profile}` : ""}`;
  }
  return ranked.slice(0, 2).map((x) => x.profile).join(" + ");
}

// ---- Collection -------------------------------------------------------------------------

/** Connected switches / VCs at these sites, with their member MACs. */
export async function loadSwitches(ctx, siteIds, sitesById) {
  const want = new Set(siteIds);
  const rows = [];
  await ctx.pool(ctx.POOL_LIMIT, siteIds.map((siteId) => async () => {
    const got = await ctx.getAll(`/orgs/${ctx.orgId}/inventory`, { type: "switch", vc: true, site_id: siteId });
    for (const r of got) if (r && want.has(r.site_id)) rows.push(r);
  }));
  const all = buildSwitchList(rows, sitesById);
  for (const sw of all) {
    const mine = rows.filter((r) => hex(r.vc_mac || r.mac) === sw.mac);
    sw.memberMacs = [...new Set([sw.mac, ...mine.map((r) => hex(r.mac))].filter(Boolean))];
  }
  const switches = all.filter((s) => s.connected && s.site_id && want.has(s.site_id));
  return { switches, hidden: all.length - switches.length };
}

const problemRow = (snap, { severe, site, sw, source, what, error, effect }) => {
  snap.problems.push({ severe, Snapshot: snap.label, Site: site, Switch: sw, Source: source, "What Failed": what, Error: error, Effect: effect });
};
const DENIED = /\b403\b|forbidden|not allowed|admin/i;

/**
 * One snapshot: Mist device and port stats for each site, then the switch CLI,
 * one switch at a time. `opts`: { cli, cliBlocked (set here on a 403), label }.
 * `first` is the earlier snapshot, if this is B (keeps the MAC-table mode the same).
 */
export async function takeSnapshot(ctx, switches, sitesById, opts, hooks = {}, first = null) {
  const cancelled = hooks.cancelled || (() => false);
  const stop = () => { if (cancelled()) throw new Error("Cancelled."); };
  const snap = { label: opts.label || (first ? "B" : "A"), t: Date.now(), sites: new Map(), sw: new Map(), problems: [] };
  const siteIds = [...new Set(switches.map((s) => s.site_id))];
  const useCli = Boolean(opts.cli);
  const total = siteIds.length * 2 + (useCli ? switches.length : 0);
  let done = 0;
  const tick = (label) => hooks.progress?.(++done, total, label);
  const siteName = (id) => sitesById[id]?.name || id;

  await ctx.pool(ctx.POOL_LIMIT, siteIds.flatMap((siteId) => {
    const site = { devStats: [], ports: [], tDev: null, tPorts: null };
    snap.sites.set(siteId, site);
    return [
      async () => {
        stop();
        try {
          site.devStats = await ctx.getAll(`/sites/${siteId}/stats/devices`, { type: "switch", limit: 1000 });
          site.tDev = Date.now();
        } catch (e) {
          problemRow(snap, { severe: true, site: siteName(siteId), sw: "", source: "REST", what: "device stats", error: e.message,
            effect: "No table capacity, CPU or memory from Mist" });
        }
        tick(`${siteName(siteId)}: device stats`);
      },
      async () => {
        stop();
        try {
          site.ports = await ctx.searchAll(`/sites/${siteId}/stats/ports/search`, { device_type: "switch", limit: 1000 });
          site.tPorts = Date.now();
        } catch (e) {
          problemRow(snap, { severe: true, site: siteName(siteId), sw: "", source: "REST", what: "port stats", error: e.message,
            effect: "No per-port load, broadcast/multicast or flap figures" });
        }
        tick(`${siteName(siteId)}: port stats`);
      },
    ];
  }));
  if (!useCli) return snap;

  const pauses = hooks.cliRetryMs || CLI_RETRY_MS;
  const settleMs = hooks.cliSettleMs ?? CLI_SETTLE_MS;
  const wait = (ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());
  await ctx.pool(1, switches.map((sw) => async () => {
    stop();
    if (opts.cliBlocked) { tick(`${sw.name}: CLI skipped`); return; }
    const rec = { at: {}, parsed: {}, raw: {}, errors: {} };
    snap.sw.set(sw.mac, rec);
    const site = siteName(sw.site_id);
    let settle = false;                      // the last command timed out: let the switch finish first
    let stuck = 0;                           // commands in a row that timed out or could not open a session
    const gaveUp = new Error("switch CLI not answering");
    // heavy: a reply that can be big; after a timeout it is not tried again (it would only time out again).
    const show = async (key, cmd, parse, { tries = 1, severe = false, effect = "", heavy = false, quiet = false } = {}) => {
      if (stuck >= CLI_GIVE_UP) throw gaveUp;
      let last;
      for (let i = 0; i < Math.max(tries, 2); i += 1) {
        if (i) {
          // Extra attempts beyond `tries` are only for a session that failed to open.
          if (i >= tries && !SESSION_START.test(last.message)) break;
          if (heavy && TIMED_OUT.test(last.message)) break;
          ctx.log(`${sw.name}: "${cmd}" failed (${last.message}); trying again (${i + 1}/${Math.max(tries, 2)})`, "info");
          await wait(pauses[Math.min(i - 1, pauses.length - 1)]);
          stop();
        }
        if (settle) {
          settle = false;
          ctx.log(`${sw.name}: waiting ${Math.round(settleMs / 1000)} s for the switch to finish the reply that timed out`, "info");
          await wait(settleMs);
          stop();
        }
        try {
          const raw = await ctx.junosShow(sw.site_id, sw.device_id, cmd);
          const parsed = parse(raw);
          rec.raw[key] = raw;
          rec.parsed[key] = parsed;
          rec.at[key] = Date.now();
          stuck = 0;
          return parsed;
        } catch (e) {
          last = e;
          if (TIMED_OUT.test(e.message) || SESSION_START.test(e.message)) settle = true;
          if (DENIED.test(e.message)) break;
        }
      }
      rec.errors[key] = last.message;
      if (TIMED_OUT.test(last.message) || SESSION_START.test(last.message)) stuck += 1;
      if (DENIED.test(last.message)) {
        opts.cliBlocked = last.message;
        problemRow(snap, { severe: true, site, sw: sw.name, source: "CLI", what: "switch shell", error: last.message,
          effect: "Mist refused the switch shell for this token; the CLI is skipped on every switch (REST only)" });
        throw last;
      }
      if (!quiet) {
        const why = TIMED_OUT.test(last.message) ? "Timed out (the shell's 30 s limit per command). " : "";
        problemRow(snap, { severe, site, sw: sw.name, source: "CLI", what: cmd, error: last.message, effect: why + effect });
      }
      return null;
    };
    const skip = (cmd, effect) => problemRow(snap, { severe: false, site, sw: sw.name, source: "CLI", what: cmd,
      error: "Not run", effect });
    try {
      if (first) {
        // Snapshot B: the shell opened in snapshot A sat idle through the countdown and may have gone stale.
        // A cheap read first, so a stale session fails and reopens here instead of on a real read.
        hooks.progress?.(done, total, `${sw.name}: reconnecting`);
        await show("ping", "show system uptime", (r) => r, { tries: 2, quiet: true });
      }
      hooks.progress?.(done, total, `${sw.name}: routing engine`);
      await show("re", "show chassis routing-engine", parseRe, { tries: 3, severe: true, effect: "CPU / memory from Mist's stats only" });

      hooks.progress?.(done, total, `${sw.name}: MAC table`);
      const dev = (snap.sites.get(sw.site_id)?.devStats || []).find((d) => sw.memberMacs.includes(hex(d?.mac)));
      const restMacs = tableStats(dev).macCount;
      const firstMode = first?.sw.get(sw.mac)?.parsed?.mac;
      let mac = null;
      let macCount = restMacs;
      if (firstMode && !firstMode.summary) {
        // Snapshot A read the whole table: read it again to compare.
        mac = await show("mac", "show ethernet-switching table", parseMacTable, { heavy: true,
          effect: "No MAC table compare; using the summary instead" });
      } else if (!firstMode) {
        // Snapshot A: the summary first (small and quick), and the whole table only when it is small enough.
        const sum1 = await show("macsum", "show ethernet-switching table summary", parseMacSummary, { tries: 2, quiet: true });
        if (sum1) macCount = sum1.count;
        if (macCount === null || macCount === undefined || macCount <= FULL_TABLE_MAX) {
          mac = await show("mac", "show ethernet-switching table", parseMacTable, { heavy: true,
            effect: "No MAC table compare; using the summary instead" });
        } else {
          ctx.log(`${sw.name}: ${fmtN(macCount)} MACs is more than ${fmtN(FULL_TABLE_MAX)}: only the table summary is read `
            + "(the whole table would not come back within the shell's 30 s limit); moves from the learning log only", "info");
        }
        if (!mac && sum1) { mac = sum1; rec.parsed.mac = sum1; rec.raw.mac = rec.raw.macsum; rec.at.mac = rec.at.macsum; }
      }
      if (!mac) {
        mac = await show("mac", "show ethernet-switching table summary", parseMacSummary, {
          tries: 2, severe: true, effect: "MAC table size from Mist's stats only; moves from the learning log only" });
      }
      if (mac?.count !== null && mac?.count !== undefined) macCount = mac.count;

      hooks.progress?.(done, total, `${sw.name}: MAC learning log`);
      await show("maclog", "show ethernet-switching mac-learning-log", parseMacLog, { heavy: true, effect: "MAC moves from the table compare only" });

      hooks.progress?.(done, total, `${sw.name}: spanning tree`);
      await show("stp", "show spanning-tree bridge", parseStp, { effect: "No STP topology-change figures (STP may be off)" });

      hooks.progress?.(done, total, `${sw.name}: routes`);
      const routes = await show("routes", "show route summary", parseRouteSummary, {
        tries: 3, severe: true, effect: "Route counts from Mist's stats only; no route churn" });
      await show("arp", "show arp no-resolve", parseNeighbors, { tries: 2, effect: "ARP from Mist's stats only; no ARP churn" });
      await show("nd", "show ipv6 neighbors", parseNeighbors, { effect: "No IPv6 neighbour count" });
      const protos = routes?.protocols || new Set();
      if (protos.has("BGP")) await show("bgp", "show bgp summary", parseBgp, { tries: 2, effect: "No BGP flap figures" });
      if (protos.has("OSPF") || protos.has("OSPF3")) await show("ospf", "show ospf statistics", parseOspf, { effect: "No OSPF SPF figures" });
      if (protos.has("EVPN") || (routes?.tables || []).some((t) => /evpn/i.test(t.table))) {
        const aEvpn = first?.sw.get(sw.mac);
        if (first && !aEvpn?.parsed?.evpn) {
          // Nothing to compare against: snapshot A had no EVPN database (skipped or failed).
        } else if (!first && macCount !== null && macCount !== undefined && macCount > FULL_TABLE_MAX) {
          skip("show evpn database", `EVPN MAC mobility not read: ${fmtN(macCount)} MACs is more than ${fmtN(FULL_TABLE_MAX)}, `
            + "and the database would not come back within the shell's 30 s limit");
        } else {
          await show("evpn", "show evpn database", parseEvpnDb, { heavy: true, effect: "No EVPN MAC mobility figures" });
        }
      }
      if (!first) await show("pfe", "show pfe route summary hw", parsePfe, { effect: "No hardware table use (not every model supports it)" });
    } catch (e) {
      if (cancelled()) throw e;
      if (e === gaveUp) {
        rec.errors.gaveUp = gaveUp.message;
        problemRow(snap, { severe: true, site, sw: sw.name, source: "CLI", what: "remaining show commands", error: "Not run",
          effect: `${CLI_GIVE_UP} commands in a row timed out or could not open a session, so the rest of this switch's CLI `
            + "was skipped in this snapshot (REST figures only)" });
      }
    }
    tick(`${sw.name}: CLI done`);
  }));
  return snap;
}

/** Mist event counts by type for each site, over [startSec, endSec]. */
export async function siteEvents(ctx, siteIds, startSec, endSec, sitesById, problems, label) {
  const out = new Map();
  const win = { start: Math.floor(startSec), end: Math.ceil(endSec) };
  await ctx.pool(ctx.POOL_LIMIT, siteIds.flatMap((siteId) => {
    const r = { client: null, device: null };
    out.set(siteId, r);
    const soft = (what, fn, set) => async () => {
      try { set(await fn()); } catch (e) {
        problems.push({ severe: false, Snapshot: label, Site: sitesById[siteId]?.name || siteId, Switch: "", Source: "REST",
          "What Failed": what, Error: e.message, Effect: "Left out of the rating" });
      }
    };
    return [
      soft("wireless client events", () => ctx.mistGet(`/sites/${siteId}/clients/events/count`, { distinct: "type", ...win, limit: 1000 }),
        (v) => { r.client = countRows(v); }),
      soft("switch events", () => ctx.mistGet(`/sites/${siteId}/devices/events/count`, { distinct: "type", device_type: "switch", ...win, limit: 1000 }),
        (v) => { r.device = countRows(v); }),
    ];
  }));
  return out;
}

/** Wireless client count and wired clients per switch, per site. */
export async function siteClients(ctx, siteIds, sitesById, problems) {
  const out = new Map();
  await ctx.pool(ctx.POOL_LIMIT, siteIds.flatMap((siteId) => {
    const r = { wireless: null, aps: null, wiredByMac: new Map() };
    out.set(siteId, r);
    const fail = (what) => (e) => problems.push({ severe: false, Snapshot: "A", Site: sitesById[siteId]?.name || siteId, Switch: "",
      Source: "REST", "What Failed": what, Error: e.message, Effect: "Left out of the rating" });
    return [
      async () => {
        try {
          const st = await ctx.mistGet(`/sites/${siteId}/stats`) || {};
          r.wireless = num(st.num_clients);
          r.aps = num(st.num_ap);
        } catch (e) { fail("site stats")(e); }
      },
      async () => {
        try {
          for (const x of countRows(await ctx.mistGet(`/sites/${siteId}/wired_clients/count`, { distinct: "device_mac", limit: 1000 }), "device_mac")) {
            r.wiredByMac.set(hex(x.key), x.count);
          }
        } catch (e) { fail("wired client count")(e); }
      },
    ];
  }));
  return out;
}

// ---- Analysis ---------------------------------------------------------------------------

/**
 * Everything measured -> ratings.
 * input: { switches, A, B, hist (siteEvents over the lookback), win (siteEvents over A..B),
 *          clients (siteClients), sitesById, opts: { lookbackSec } }
 */
export function analyse({ switches, A, B, hist, win, clients, sitesById, opts }) {
  const lookbackSec = opts.lookbackSec;
  const nowSec = B.t / 1000;
  const swOut = [];
  const portRows = [];
  const moveRows = [];
  const routeRows = [];
  const bgpRows = [];
  for (const sw of switches) {
    const siteA = A.sites.get(sw.site_id) || {};
    const siteB = B.sites.get(sw.site_id) || {};
    const mine = (r) => sw.memberMacs.includes(hex(r?.mac));
    const dev = (siteB.devStats || []).find(mine) || (siteA.devStats || []).find(mine) || {};
    const ts = tableStats(dev);
    const cA = A.sw.get(sw.mac);
    const cB = B.sw.get(sw.mac);
    const pa = (k) => cA?.parsed?.[k] ?? null;
    const pb = (k) => cB?.parsed?.[k] ?? null;
    // Rates never divide by less than MIN_RATE_MIN, so a snapshot B taken straight away can't inflate them.
    const mins = (k) => { const a = cA?.at?.[k]; const b = cB?.at?.[k]; return a && b && b > a ? Math.max((b - a) / 60000, MIN_RATE_MIN) : null; };
    const restSec = Math.max(siteA.tPorts && siteB.tPorts ? (siteB.tPorts - siteA.tPorts) / 1000 : (B.t - A.t) / 1000, MIN_RATE_MIN * 60);
    const m = { lookbackSec, notes: [] };
    m.minutes = mins("mac") ?? mins("routes") ?? mins("re") ?? Math.max((B.t - A.t) / 60000, MIN_RATE_MIN);

    // L2 scale and churn
    const macA = pa("mac");
    const macB = pb("mac");
    m.macCount = macB?.count ?? ts.macCount;
    m.macMax = ts.macMax;
    m.macPct = pct(m.macCount, m.macMax);
    m.vlans = macB?.vlans ?? null;
    m.learned = null;
    m.aged = null;
    m.logEvents = null;
    m.churnPerMin = null;
    const moves = new Map();
    const addMove = (mac, vlan, ports, count, source) => {
      const k = `${mac}|${vlan}`;
      const e = moves.get(k) || { mac, vlan, ports: [], count: 0, sources: new Set() };
      for (const p of ports) if (p && !e.ports.includes(p)) e.ports.push(p);
      e.count = Math.max(e.count, count);
      e.sources.add(source);
      moves.set(k, e);
    };
    let movesKnown = false;
    if (macA?.entries && macB?.entries) {
      const d = tableDiff(macA.entries, macB.entries);
      m.learned = d.learned;
      m.aged = d.aged;
      for (const x of d.moved) addMove(x.mac, x.vlan, [x.from, x.to], 1, "MAC table A/B");
      const mm = mins("mac");
      if (mm) m.churnPerMin = (d.learned + d.aged) / mm;
      movesKnown = true;
    }
    const logA = pa("maclog");
    const logB = pb("maclog");
    if (logA && logB) {
      const fresh = newLogEvents(logA.events, logB.events);
      m.logEvents = fresh.length;
      for (const x of macMovesFromLog(fresh)) addMove(x.mac, x.vlan, x.ports, x.moves, "learning log");
      const ml = mins("maclog");
      if (m.churnPerMin === null && ml) m.churnPerMin = fresh.length / ml;
      movesKnown = true;
    }
    m.evpnMoves = 0;
    if (pa("evpn") && pb("evpn")) {
      for (const [k, src] of pb("evpn").entries) {
        const old = pa("evpn").entries.get(k);
        if (old && src && old !== src) {
          const [mac, vni] = k.split("|");
          addMove(mac, vni, [old, src], 1, "EVPN database");
          m.evpnMoves += 1;
        }
      }
      movesKnown = true;
    }
    m.movesKnown = movesKnown;
    m.moves = sum([...moves.values()].map((e) => e.count));
    m.movedMacs = moves.size;
    m.movesPerMin = movesKnown && m.minutes ? m.moves / m.minutes : null;
    m.churnPctPerMin = m.churnPerMin !== null && m.macCount ? (m.churnPerMin / m.macCount) * 100 : null;
    const worst = [...moves.values()].sort((a, b) => b.count - a.count)[0];
    m.loopMac = worst && worst.count >= 3 && worst.ports.length >= 2 ? worst : null;
    for (const e of moves.values()) {
      moveRows.push({ Site: sw.site_name, Switch: sw.name, MAC: fmtMac(e.mac), VLAN: e.vlan, Ports: e.ports.join(" → "),
        Moves: e.count, Source: [...e.sources].join(", "), __style: e.count >= 3 ? "red" : "" });
    }

    // STP
    const sa = pa("stp");
    const sb = pb("stp");
    const ms = mins("stp");
    m.stpOff = Boolean(cB?.errors?.stp && /not running|not enabled|disabled/i.test(cB.errors.stp));
    m.stpTc = sa?.tcCount !== null && sa?.tcCount !== undefined && sb?.tcCount !== null && sb?.tcCount !== undefined
      ? Math.max(0, sb.tcCount - sa.tcCount) : null;
    m.stpTcPerHour = m.stpTc !== null && ms ? (m.stpTc / ms) * 60 : null;
    m.stpLastTcSec = sb?.lastTcSec ?? null;
    m.stpTotalTc = sb?.tcCount ?? null;

    // L3
    const ra = pa("routes");
    const rb = pb("routes");
    m.routes = rb ? rb.unicast : ts.routes;
    m.routeMax = ts.routeMax;
    m.routePct = pct(m.routes, m.routeMax);
    m.evpnRoutes = rb?.evpn || 0;
    const churn = routeChurn(ra, rb);
    const mr = mins("routes");
    m.routeChanges = churn ? churn.changes : null;
    m.routeChangesPerMin = churn && mr ? churn.changes / mr : null;
    for (const r of churn?.rows || []) {
      routeRows.push({ Site: sw.site_name, Switch: sw.name, Table: r.table, Protocol: r.proto, "Routes (A)": r.a, "Routes (B)": r.b,
        Change: r.delta, __style: r.delta ? "yellow" : "" });
    }
    const mb = mins("bgp");
    const bg = bgpChurn(pa("bgp"), pb("bgp"), mb ? mb * 60 : null);
    m.bgpPeers = bg?.peers || 0;
    m.bgpFlaps = bg?.flaps ?? 0;
    m.bgpDown = bg?.down || 0;
    m.bgpFlapsPerHour = bg && mb ? (bg.flaps / mb) * 60 : null;
    for (const p of bg?.rows || []) {
      bgpRows.push({ Site: sw.site_name, Switch: sw.name, Peer: p.addr, AS: p.as, State: p.state, "Flap count": p.flaps,
        "Flaps in window": p.flapsInWindow, "Time in state": fmtDur(p.elapsed),
        __style: p.state && !/^establ/i.test(p.state) ? "red" : p.flapsInWindow ? "yellow" : "" });
    }
    const oa = pa("ospf")?.spf;
    const ob = pb("ospf")?.spf;
    const mo = mins("ospf");
    m.spf = oa !== null && oa !== undefined && ob !== null && ob !== undefined ? Math.max(0, ob - oa) : null;
    m.spfPerHour = m.spf !== null && mo ? (m.spf / mo) * 60 : null;
    m.arp = pb("arp") ? pb("arp").count : ts.arp;
    m.arpMax = ts.arpMax;
    m.arpPct = pct(m.arp, m.arpMax);
    m.nd = pb("nd")?.count ?? null;
    const arpA = pa("arp");
    const arpB = pb("arp");
    m.arpChurn = arpA?.entries?.size && arpB?.entries?.size ? setDiff(arpA.entries, arpB.entries) : null;
    m.arpChurnPerMin = m.arpChurn !== null && mins("arp") ? m.arpChurn / mins("arp") : null;
    m.hwPct = pa("pfe")?.maxPct ?? null;

    // Control plane
    const re = pb("re") || pa("re");
    m.cpu = re?.cpu ?? ts.cpu;
    m.mem = re?.mem ?? ts.mem;
    m.load = re?.load ?? null;
    m.uptime = ts.uptime;
    m.recentReboot = m.uptime !== null && m.uptime < lookbackSec;
    if (m.recentReboot) m.notes.push(`rebooted ${fmtDur(m.uptime)} ago`);

    // Ports
    const pm = portMetrics((siteA.ports || []).filter(mine), (siteB.ports || []).filter(mine), { nowSec, lookbackSec, restSec });
    Object.assign(m, {
      bumPct: pm.bumPct, bumPps: pm.bumPps, unicastPps: pm.unicastPps, bumPctLifetime: pm.bumPctLifetime, bumBasis: pm.bumBasis, peakBcastPps: pm.peakBcastPps, peakUtil: pm.peakUtil, peakUtilPort: pm.peakUtilPort,
      peakUplinkUtil: pm.peakUplinkUtil, peakUplinkPort: pm.peakUplinkPort, totalMbps: pm.totalMbps, portFlaps: pm.portFlaps,
      portsUp: pm.portsUp, portCount: pm.rows.length,
    });
    m.portFlapsPerHour = pm.rows.length ? pm.portFlaps / (lookbackSec / 3600) : null;
    if (m.macCount === null && pm.macsOnPorts) m.macCount = pm.macsOnPorts;
    m.wired = clients?.get(sw.site_id)?.wiredByMac
      ? sum(sw.memberMacs.map((x) => clients.get(sw.site_id).wiredByMac.get(x) || 0)) : null;
    for (const r of pm.rows) {
      portRows.push({ Site: sw.site_name, Switch: sw.name, Port: r.port, Usage: r.usage, Uplink: r.uplink ? "yes" : "",
        Up: r.up ? "up" : "down", "Speed (Mbps)": r.speed, "Rx Mbps": round1(r.rxMbps), "Tx Mbps": round1(r.txMbps),
        "Util %": round1(r.util), "Bcast pps": round1(r.bcastPps), "Mcast pps": round1(r.mcastPps), "BUM %": round1(r.bumPct),
        MACs: r.macs, "MAC limit": r.macLimit, STP: r.stp, "Last flapped": r.lastFlapped ? new Date(r.lastFlapped * 1000).toLocaleString() : "",
        Errors: r.errors, __util: r.util ?? -1, __flapped: r.flappedRecently,
        __style: (r.util ?? 0) >= 85 || (r.bcastPps ?? 0) >= THRESHOLDS.bcastPps[2] ? "red" : (r.util ?? 0) >= 60 ? "yellow" : "" });
    }

    const failed = [...new Set([...Object.keys(cA?.errors || {}), ...Object.keys(cB?.errors || {})])].filter((k) => !OPTIONAL_CLI.has(k));
    const cliState = !cA && !cB ? "not used" : cB && Object.keys(cB.parsed).length
      ? (failed.length ? `partial (${failed.join(", ")} failed)` : "ok") : "failed";
    if (cliState !== "ok" && cliState !== "not used") m.notes.push(`CLI ${cliState}`);
    const dims = scoreSwitch(m);
    const scores = Object.fromEntries(DIMENSIONS.map((x) => [x.key, dims[x.key].score]));
    swOut.push({ sw, m, dims, scores, cat: categorise(scores), profile: profile(scores), cli: cliState });
  }

  // Sites
  const siteOut = [];
  const eventRows = [];
  for (const siteId of [...new Set(switches.map((s) => s.site_id))]) {
    const list = swOut.filter((x) => x.sw.site_id === siteId);
    const dims = {};
    for (const x of DIMENSIONS) {
      const best = list.filter((s) => s.dims[x.key].score !== null).sort((a, b) => b.dims[x.key].score - a.dims[x.key].score)[0];
      const reason = list.find((s) => s.dims[x.key].why && s.dims[x.key].why !== "no data");
      dims[x.key] = best ? { score: best.dims[x.key].score, why: `${best.sw.name}: ${best.dims[x.key].why}` }
        : NA(reason ? `${reason.sw.name}: ${reason.dims[x.key].why}` : "no data");
    }
    const h = hist.get(siteId) || {};
    const w = win.get(siteId) || {};
    const cl = clients?.get(siteId) || {};
    const hours = lookbackSec / 3600;
    const wMin = Math.max((B.t - A.t) / 60000, MIN_RATE_MIN);
    const roamsL = h.client ? sum(h.client.filter((r) => ROAM.test(r.key)).map((r) => r.count)) : null;
    const roamsW = w.client ? sum(w.client.filter((r) => ROAM.test(r.key)).map((r) => r.count)) : null;
    const rateL = roamsL !== null ? roamsL / hours : null;
    // The window rate only counts once it rests on enough roams; per-client rates only with enough clients.
    const rateW = roamsW !== null && wMin > 0 ? (roamsW / wMin) * 60 : null;
    const rate = maxS(rateL, roamsW !== null && roamsW >= MIN_SAMPLE.roams ? rateW : null) ?? rateW;
    const perClient = rate !== null && cl.wireless >= MIN_SAMPLE.clients ? rate / cl.wireless : null;
    dims.mobility = rate === null ? NA("wireless events not read") : {
      score: maxS(band(rate, THRESHOLDS.roamsPerHour), band(perClient, THRESHOLDS.roamsPerClientHour)),
      why: `${fmtN(roamsL)} roams in the last ${fmtDur(lookbackSec)} (${fmt1(rateL)}/h), ${fmtN(roamsW)} in the window`
        + `${rateW !== null ? ` (${fmt1(rateW)}/h)` : ""}${cl.wireless !== null && cl.wireless !== undefined ? `, ${fmtN(cl.wireless)} wireless clients now` : ""}`
        + `${perClient !== null ? ` (${fmt1(perClient)} roams per client per hour)` : ""}`,
    };
    const churnL = h.device ? sum(h.device.filter((r) => CHURN_BUCKETS.has(eventBucket(r.key))).map((r) => r.count)) : null;
    const evRate = churnL !== null ? churnL / hours : null;
    const evScore = maxS(band(evRate, THRESHOLDS.siteEventsPerHour), dims.events.score);
    if (evScore !== null) {
      dims.events = {
        score: evScore,
        why: [churnL !== null ? `${fmtN(churnL)} switch churn events in the last ${fmtDur(lookbackSec)} (${fmt1(evRate)}/h)` : "",
          dims.events.score !== null ? dims.events.why : ""].filter(Boolean).join("; "),
      };
    }
    const types = new Map();
    for (const [src, rows, which] of [["Wireless client", h.client, "l"], ["Wireless client", w.client, "w"],
      ["Switch", h.device, "l"], ["Switch", w.device, "w"]]) {
      for (const r of rows || []) {
        const k = `${src}|${r.key}`;
        const e = types.get(k) || { Site: sitesById[siteId]?.name || siteId, Source: src, "Event type": r.key, Bucket: eventBucket(r.key), Lookback: 0, Window: 0 };
        if (which === "l") e.Lookback += r.count; else e.Window += r.count;
        types.set(k, e);
      }
    }
    eventRows.push(...[...types.values()].sort((a, b) => b.Lookback - a.Lookback)
      .map((e) => ({ ...e, __style: CHURN_BUCKETS.has(e.Bucket) && e.Lookback ? "yellow" : "" })));
    const scores = Object.fromEntries(DIMENSIONS.map((x) => [x.key, dims[x.key].score]));
    const agg = (f) => list.map((x) => x.m[f]).filter((v) => v !== null && v !== undefined);
    const tiles = {
      switches: list.length,
      macs: sum(agg("macCount")),
      moves: list.some((x) => x.m.movesKnown) ? sum(agg("moves")) : null,
      movesPerMin: list.some((x) => x.m.movesKnown) ? sum(agg("movesPerMin")) : null,
      roamsPerHour: rate,
      wireless: cl.wireless ?? null,
      wired: list.some((x) => x.m.wired !== null) ? sum(agg("wired")) : null,
      routes: agg("routes").length ? Math.max(...agg("routes")) : null,
      routeChanges: agg("routeChanges").length ? sum(agg("routeChanges")) : null,
      stpTc: agg("stpTc").length ? sum(agg("stpTc")) : null,
      bumPct: agg("bumPct").length ? Math.max(...agg("bumPct")) : null,
      peakUplink: agg("peakUplinkUtil").length ? Math.max(...agg("peakUplinkUtil")) : null,
      cpu: agg("cpu").length ? Math.max(...agg("cpu")) : null,
      minutes: wMin,
    };
    siteOut.push({ siteId, label: sitesById[siteId]?.name || siteId, dims, scores, cat: categorise(scores), profile: profile(scores), tiles, switches: list });
  }
  portRows.sort((a, b) => b.__util - a.__util);
  moveRows.sort((a, b) => b.Moves - a.Moves);
  return { sites: siteOut, switches: swOut, ports: portRows, moves: moveRows, routes: routeRows, bgp: bgpRows, events: eventRows };
}
function round1(v) { return v === null || v === undefined || !Number.isFinite(v) ? null : Math.round(v * 10) / 10; }

// ---- Workbook -----------------------------------------------------------------------------

const cols = (names) => names.map((n) => ({ header: n, key: n }));
const levelStyle = (lv) => (lv === null || lv === undefined ? "" : lv >= 4 ? "red" : lv === 3 ? "yellow" : lv <= 1 ? "green" : "");
const scoreText = (s) => (s === null || s === undefined ? "n/a" : `${s} ${SCORE_LABELS[s]}`);

/** The .xlsx sheets for a finished measurement. */
export function buildSheets(xlsx, R, meta) {
  const dimCols = DIMENSIONS.map((x) => x.label);
  const summaryRows = R.sites.map((s) => ({
    Site: s.label, Busyness: s.cat.label, "Load index": s.cat.index, "Load profile": s.profile, Switches: s.tiles.switches,
    MACs: s.tiles.macs, "MAC moves": s.tiles.moves, "Moves/min": round1(s.tiles.movesPerMin), "Roams/h": round1(s.tiles.roamsPerHour),
    "Wireless clients": s.tiles.wireless, "Wired clients": s.tiles.wired, "Routes (max)": s.tiles.routes, "Route changes": s.tiles.routeChanges,
    "STP TCs": s.tiles.stpTc, "BUM % (max)": round1(s.tiles.bumPct), "Peak uplink %": round1(s.tiles.peakUplink), "CPU % (max)": round1(s.tiles.cpu),
    ...Object.fromEntries(DIMENSIONS.map((x) => [x.label, scoreText(s.scores[x.key])])),
    __style: levelStyle(s.cat.level),
  }));
  const switchRows = R.switches.map((x) => ({
    Site: x.sw.site_name, Switch: x.sw.name, Model: x.sw.model, Type: x.sw.members > 1 ? `Virtual chassis (${x.sw.members})` : "Standalone",
    MAC: fmtMac(x.sw.mac), Busyness: x.cat.label, "Load index": x.cat.index, "Load profile": x.profile, CLI: x.cli,
    ...Object.fromEntries(DIMENSIONS.map((d) => [d.label, scoreText(x.scores[d.key])])),
    Notes: x.m.notes.join("; "), __style: levelStyle(x.cat.level),
  }));
  const dimRows = [];
  for (const s of R.sites) {
    for (const d of DIMENSIONS) {
      dimRows.push({ Level: "Site", Site: s.label, Switch: "", Dimension: d.label, Score: s.dims[d.key].score, Rating: scoreText(s.dims[d.key].score).replace(/^\d /, ""),
        Why: s.dims[d.key].why, __style: s.dims[d.key].score >= 4 ? "red" : s.dims[d.key].score === 3 ? "yellow" : "" });
    }
  }
  for (const x of R.switches) {
    for (const d of DIMENSIONS) {
      if (d.key === "mobility") continue;
      dimRows.push({ Level: "Switch", Site: x.sw.site_name, Switch: x.sw.name, Dimension: d.label, Score: x.dims[d.key].score,
        Rating: scoreText(x.dims[d.key].score).replace(/^\d /, ""), Why: x.dims[d.key].why,
        __style: x.dims[d.key].score >= 4 ? "red" : x.dims[d.key].score === 3 ? "yellow" : "" });
    }
  }
  const METRICS = [
    ["Window (min)", "minutes"], ["MACs", "macCount"], ["MAC capacity", "macMax"], ["MAC %", "macPct"], ["VLANs", "vlans"],
    ["Learned", "learned"], ["Aged", "aged"], ["Learning-log events", "logEvents"], ["MAC moves", "moves"], ["Moved MACs", "movedMacs"],
    ["Moves/min", "movesPerMin"], ["MAC churn/min", "churnPerMin"], ["MAC churn %/min", "churnPctPerMin"], ["EVPN moves", "evpnMoves"],
    ["STP TCs (window)", "stpTc"], ["STP TCs/h", "stpTcPerHour"], ["STP TCs since boot", "stpTotalTc"], ["Last TC (s ago)", "stpLastTcSec"],
    ["Unicast routes", "routes"], ["Route capacity", "routeMax"], ["Route %", "routePct"], ["EVPN routes", "evpnRoutes"],
    ["Route changes", "routeChanges"], ["Route changes/min", "routeChangesPerMin"], ["BGP peers", "bgpPeers"], ["BGP flaps", "bgpFlaps"],
    ["BGP down", "bgpDown"], ["OSPF SPF runs", "spf"], ["ARP", "arp"], ["ARP capacity", "arpMax"], ["ARP %", "arpPct"],
    ["ARP churn", "arpChurn"], ["IPv6 neighbours", "nd"], ["HW table %", "hwPct"], ["CPU %", "cpu"], ["Memory %", "mem"],
    ["Load avg", "load"], ["Uptime (s)", "uptime"], ["BUM % (window)", "bumPct"], ["BUM pps (window)", "bumPps"], ["Unicast pps (window)", "unicastPps"], ["BUM % since counters cleared / boot (not rated)", "bumPctLifetime"], ["Peak bcast pps", "peakBcastPps"],
    ["Peak uplink %", "peakUplinkUtil"], ["Peak uplink port", "peakUplinkPort"], ["Peak port %", "peakUtil"], ["Peak port", "peakUtilPort"],
    ["Total Mbps", "totalMbps"], ["Ports", "portCount"], ["Ports up", "portsUp"], ["Ports flapped (lookback)", "portFlaps"], ["Wired clients", "wired"],
  ];
  const metricRows = R.switches.map((x) => ({
    Site: x.sw.site_name, Switch: x.sw.name,
    ...Object.fromEntries(METRICS.map(([h, k]) => [h, typeof x.m[k] === "number" ? round1(x.m[k]) : x.m[k] ?? null])),
  }));
  const thrRows = Object.entries(THRESHOLDS).map(([k, c]) => ({
    Metric: THRESHOLD_LABELS[k] || k, "Low ≥": c[0], "Moderate ≥": c[1], "High ≥": c[2], "Severe ≥": c[3],
  }));
  const info = [
    ["Org", meta.org], ["Sites", R.sites.map((s) => s.label).join(", ")], ["Switches / VCs", R.switches.length],
    ["Snapshot A", new Date(meta.tA).toLocaleString()], ["Snapshot B", new Date(meta.tB).toLocaleString()],
    ["Observation window", `${fmt1((meta.tB - meta.tA) / 60000)} min`], ["History lookback", fmtDur(meta.lookbackSec)],
    ["Switch CLI", meta.cli], ["Mist API host", meta.host],
    ["Busyness levels", LEVELS.join(" < ")], ["Dimension scores", SCORE_LABELS.map((l, i) => `${i} ${l}`).join(", ")],
    ["How the level is set", "Highest dimension score decides; several Moderate = Busy, three or more High = Heavy, "
      + "Severe L2 churn / STP / L3 churn / control plane (or two Severe) = Under stress. Load index = 60% highest score + 40% weighted mean."],
    ["Note", "MAC moves and client MACs are listed: share this workbook with care."],
  ];
  const sheets = [
    xlsx.sheet("Summary", cols(["Site", "Busyness", "Load index", "Load profile", "Switches", "MACs", "MAC moves", "Moves/min", "Roams/h",
      "Wireless clients", "Wired clients", "Routes (max)", "Route changes", "STP TCs", "BUM % (max)", "Peak uplink %", "CPU % (max)", ...dimCols]),
    summaryRows, { tabColor: "1F4E79" }),
    xlsx.sheet("Switches", cols(["Site", "Switch", "Model", "Type", "MAC", "Busyness", "Load index", "Load profile", "CLI", ...dimCols, "Notes"]), switchRows),
    xlsx.sheet("Dimensions", [...cols(["Level", "Site", "Switch", "Dimension", "Score", "Rating"]), { header: "Why", key: "Why", width: 90 }], dimRows),
    xlsx.sheet("Metrics", cols(["Site", "Switch", ...METRICS.map(([h]) => h)]), metricRows),
    xlsx.sheet("Top Ports", cols(["Site", "Switch", "Port", "Usage", "Uplink", "Up", "Speed (Mbps)", "Rx Mbps", "Tx Mbps", "Util %", "Bcast pps",
      "Mcast pps", "BUM %", "MACs", "MAC limit", "STP", "Last flapped", "Errors"]), R.ports),
    xlsx.sheet("MAC Moves", cols(["Site", "Switch", "MAC", "VLAN", "Ports", "Moves", "Source"]), R.moves),
    xlsx.sheet("Routing", cols(["Site", "Switch", "Table", "Protocol", "Routes (A)", "Routes (B)", "Change"]), R.routes),
    ...(R.bgp.length ? [xlsx.sheet("BGP Peers", cols(["Site", "Switch", "Peer", "AS", "State", "Flap count", "Flaps in window", "Time in state"]), R.bgp)] : []),
    xlsx.sheet("Events", cols(["Site", "Source", "Event type", "Bucket", "Lookback", "Window"]), R.events),
    ...(meta.problems.length ? [xlsx.sheet("Problems", cols(["Snapshot", "Site", "Switch", "Source", "What Failed", "Error", "Effect"]),
      meta.problems.map((p) => ({ ...p, __style: p.severe ? "red" : "yellow" })), { tabColor: "C00000" })] : []),
    xlsx.sheet("Thresholds", cols(["Metric", "Low ≥", "Moderate ≥", "High ≥", "Severe ≥"]), thrRows),
    xlsx.sheet("Info", cols(["Item", "Value"]), info.map(([Item, Value]) => ({ Item, Value })), { autofilter: false, freeze: null }),
  ];
  return sheets;
}

/** Everything read, as plain JSON (Maps and Sets flattened), for checking field names. */
export function rawDump(meta, switches, A, B, hist, win, clients) {
  const plain = (v) => JSON.parse(JSON.stringify(v, (k, x) => (x instanceof Map ? Object.fromEntries(x) : x instanceof Set ? [...x] : x)));
  const snap = (s) => s && ({
    label: s.label, t: new Date(s.t).toISOString(), problems: s.problems,
    sites: Object.fromEntries(s.sites),
    cli: Object.fromEntries([...s.sw].map(([mac, r]) => [mac, { at: r.at, errors: r.errors, raw: r.raw }])),
  });
  return plain({
    tool: "switch-fabric-load", taken: new Date().toISOString(), ...meta,
    switches: switches.map((s) => ({ switch: s.name, model: s.model, mac: s.mac, members: s.members, device_id: s.device_id, site_id: s.site_id })),
    A: snap(A), B: snap(B), history: hist, window: win, clients,
  });
}

// ---- Findings -------------------------------------------------------------------------------

/** Severity of a finding: 4 Critical … 0 Info. */
export const SEVERITY = {
  4: ["Critical", "B3261E"], 3: ["Warning", "C7841F"], 2: ["Note", "2A9D8F"], 1: ["Data gap", "5B6475"], 0: ["Info", "2E9E6F"],
};

/**
 * Plain-language findings with a recommended action, most severe first:
 * [{ severity, site, sw, title, evidence, action }]. Several switches at one
 * site with the same finding are folded into one.
 */
export function findings(R, meta = {}) {
  const raw = [];
  const add = (key, severity, f) => raw.push({ key, severity, ...f });
  for (const x of R.switches) {
    const { sw, m, dims } = x;
    const s = (k) => x.scores[k] ?? -1;
    const at = { site: sw.site_name, sw: sw.name };
    if (m.loopMac) {
      add("loop", m.loopMac.count >= 10 ? 4 : 3, { ...at,
        title: "A MAC address keeps moving between ports (possible loop)",
        evidence: `${fmtMac(m.loopMac.mac)}${m.loopMac.vlan ? ` in VLAN ${m.loopMac.vlan}` : ""} moved ${m.loopMac.count} times between `
          + `${m.loopMac.ports.join(", ")} in ${fmt1(m.minutes)} min. ${dims.l2Churn.why}.`,
        action: "Trace those ports: look for a loop (a cable between two access ports, an unmanaged switch, a hypervisor bridging "
          + "two NICs) or a dual-homed device. Make access ports STP edge ports with BPDU guard, and consider a MAC move limit." });
    } else if (s("l2Churn") >= 3) {
      add("l2churn", s("l2Churn"), { ...at, title: "High MAC churn", evidence: `${dims.l2Churn.why}.`,
        action: "Find the ports that learn the most new MACs. Heavy wireless roaming, VMs moving, or DHCP churn are common causes; "
          + "check the MAC aging time against the ARP timeout." });
    }
    if (s("stp") >= 3) {
      add("stp", s("stp"), { ...at, title: "Frequent spanning-tree topology changes", evidence: `${dims.stp.why}.`,
        action: "Each topology change flushes MAC tables. Find where they start (show spanning-tree interface detail: the port "
          + "whose change count rises) and make access ports edge ports with BPDU guard so their link flaps stop causing them." });
    }
    if (s("bum") >= 3) {
      const top = R.ports.filter((p) => p.Switch === sw.name && p["Bcast pps"] !== null).sort((a, b) => b["Bcast pps"] - a["Bcast pps"])[0];
      add("bum", s("bum"), { ...at, title: "Heavy broadcast / multicast", evidence: `${dims.bum.why}.`,
        action: `${top ? `Start with ${top.Port} (${fmtN(top["Bcast pps"])} broadcast pps). ` : ""}Find the talker, enable storm control `
          + "on access ports and IGMP snooping for multicast, and keep broadcast domains (VLANs) small." });
    }
    if (s("l2Scale") >= 3) {
      add("l2scale", s("l2Scale"), { ...at, title: "MAC table filling up", evidence: `${dims.l2Scale.why}.`,
        action: "Split large VLANs, move toward routed access or EVPN, or plan a platform with a larger MAC table." });
    }
    if (s("l3Scale") >= 3) {
      add("l3scale", s("l3Scale"), { ...at, title: "Route / ARP tables near capacity", evidence: `${dims.l3Scale.why}.`,
        action: "Summarise or filter routes that this switch does not need, or plan a platform with larger route and ARP tables." });
    }
    if (s("l3Churn") >= 3) {
      const peers = R.bgp.filter((p) => p.Switch === sw.name && (p["Flaps in window"] || !/^establ/i.test(p.State || "")));
      add("l3churn", s("l3Churn"), { ...at, title: "Routing churn",
        evidence: `${dims.l3Churn.why}.${peers.length ? ` BGP peers affected: ${peers.map((p) => `${p.Peer} (${p.State})`).join(", ")}.` : ""}`,
        action: "Check the links toward those peers for errors and flaps, BFD and hold timers, and which prefixes keep changing." });
    }
    if (s("throughput") >= 3) {
      add("throughput", s("throughput"), { ...at, title: "Busy links", evidence: `${dims.throughput.why}.`,
        action: `Add capacity on ${m.peakUplinkPort || m.peakUtilPort || "the busiest link"} (more LAG members or a faster link), `
          + "check its queue drops, and see whether traffic is spread evenly across LAG members." });
    }
    if (s("control") >= 3) {
      add("control", s("control"), { ...at, title: "Control plane under load", evidence: `${dims.control.why}.`,
        action: "See what drives the CPU (show system processes extensive): control-plane traffic, ARP / DHCP storms, logging, "
          + "or many MAC and route changes." });
    }
    if (s("events") >= 3) {
      const flapped = R.ports.filter((p) => p.Switch === sw.name && p.__flapped).map((p) => p.Port);
      add("events", s("events"), { ...at, title: "Ports flapping", evidence: `${dims.events.why}.${flapped.length ? ` Ports: ${flapped.slice(0, 12).join(", ")}${flapped.length > 12 ? "…" : ""}.` : ""}`,
        action: "Check optics, cabling and PoE budget on these ports; a client that keeps bouncing may need its port investigated." });
    }
  }
  for (const s of R.sites) {
    if ((s.scores.mobility ?? -1) >= 3) {
      add("mobility", s.scores.mobility, { site: s.label, sw: "", title: "High wireless roaming", evidence: `${s.dims.mobility.why}.`,
        action: "Roaming moves MACs between switch ports and re-authenticates clients. Review RF: cell overlap, minimum RSSI and "
          + "band steering, and use 802.11r / OKC for fast roaming." });
    }
  }

  // Fold the same finding on several switches at one site into one.
  const out = [];
  const groups = new Map();
  for (const f of raw) {
    const k = `${f.site}|${f.key}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(f);
  }
  for (const list of groups.values()) {
    if (list.length < 3) { out.push(...list); continue; }
    list.sort((a, b) => b.severity - a.severity);
    out.push({ ...list[0], sw: `${list.length} switches`,
      evidence: `${list.slice(0, 3).map((f) => `${f.sw}: ${f.evidence}`).join(" ")}${list.length > 3 ? ` …and ${list.length - 3} more (see Switch details).` : ""}` });
  }

  // What could not be measured.
  if (/refused/.test(meta.cli || "")) {
    out.push({ key: "gap", severity: 1, site: "", sw: "", title: "Switch CLI refused for this token",
      evidence: "Mist opens the switch shell for admin tokens only, so MAC moves, STP topology changes and route churn were not measured.",
      action: "Re-run with an admin token for the full picture." });
  } else {
    const bad = R.switches.filter((x) => /failed/.test(x.cli));
    const still = R.switches.filter((x) => x.m.bumBasis === "no change");
    if (still.length) {
      out.push({ key: "gap", severity: 1, site: "", sw: still.length > 3 ? `${still.length} switches` : still.map((x) => x.sw.name).join(", "),
        title: "Mist's port counters did not change during the window",
        evidence: `On ${still.map((x) => x.sw.name).slice(0, 8).join(", ")}${still.length > 8 ? " …" : ""}, Mist's port stats were not refreshed `
          + "between the two snapshots, so broadcast / multicast was not rated there. Running totals since the counters were last cleared "
          + "are listed in the Metrics sheet for reference only.",
        action: "Measure again with an observation window of 10 minutes or more." });
    }
    if (bad.length) {
      out.push({ key: "gap", severity: 1, site: "", sw: bad.map((x) => x.sw.name).join(", "), title: "Some switch CLI reads failed",
        evidence: bad.map((x) => `${x.sw.name}: CLI ${x.cli}`).join("; ").slice(0, 400),
        action: "Ratings for these switches lean on Mist's stats. Run the measurement again; see Data quality for the errors." });
    }
  }
  if (!out.some((f) => f.severity >= 3)) {
    const moderate = R.sites.flatMap((s) => DIMENSIONS.filter((d) => s.scores[d.key] === 2).map((d) => `${s.label}: ${d.label}`));
    out.push({ key: "ok", severity: moderate.length ? 2 : 0, site: "", sw: "",
      title: moderate.length ? "Normal working load; nothing needs action" : "Fabric steady; no action needed",
      evidence: moderate.length ? `Moderate: ${moderate.join(", ")}. Nothing rated High or Severe.` : "No dimension above Low on any switch.",
      action: moderate.length ? "Keep an eye on the Moderate areas; measure again at the busiest time of day." : "None." });
  }
  return out.sort((a, b) => b.severity - a.severity);
}

// ---- PDF writer -----------------------------------------------------------------------------
//
// A small PDF 1.4 writer: US Letter pages, the standard Helvetica fonts
// (WinAnsi, nothing embedded), text, rectangles, rounded rectangles, lines and
// tables. Drawing calls use top-down coordinates in points.

// Helvetica and Helvetica-Bold advance widths (AFM), characters 32-126.
const HELV = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556,
  556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778,
  722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500,
  222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584];
const HELVB = [278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556,
  556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778,
  722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556,
  278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584];
const WIN = { "•": 0x95, "–": 0x96, "—": 0x97, "…": 0x85, "‘": 0x91, "’": 0x92, "“": 0x93, "”": 0x94, "€": 0x80 };
const WIN_W = { 0x95: 350, 0x96: 556, 0x97: 1000, 0x85: 1000, 0x91: 222, 0x92: 222, 0x93: 333, 0x94: 333, 0x80: 556, 0xB7: 278, 0xB0: 400, 0xD7: 584 };
const SUBST = { "→": "->", "←": "<-", "↔": "<->", "≥": ">=", "≤": "<=", "✓": "v", "≈": "~", " ": " " };

/** A string as WinAnsi character codes; anything WinAnsi lacks becomes a lookalike or "?". */
export function pdfCodes(s) {
  const out = [];
  for (const ch of String(s ?? "")) {
    if (SUBST[ch]) { for (const c of SUBST[ch]) out.push(c.charCodeAt(0)); continue; }
    const cp = ch.codePointAt(0);
    if (cp >= 32 && cp <= 126) out.push(cp);
    else if (WIN[ch]) out.push(WIN[ch]);
    else if (cp >= 0xA1 && cp <= 0xFF) out.push(cp);
    else if (cp === 9) out.push(32);
    else if (cp >= 32) out.push(63);
  }
  return out;
}

/** Width in points of `s` at `size` in Helvetica (or Helvetica-Bold). */
export function textWidth(s, size, bold = false) {
  const t = bold ? HELVB : HELV;
  let w = 0;
  for (const c of pdfCodes(s)) w += c >= 32 && c <= 126 ? t[c - 32] : WIN_W[c] ?? 556;
  return (w * size) / 1000;
}

/** Word-wrap to `width` points; over-long words are broken. */
export function wrapText(s, width, size, bold = false) {
  const lines = [];
  for (const para of String(s ?? "").split("\n")) {
    let cur = "";
    for (const word of para.split(/ +/)) {
      const tryLine = cur ? `${cur} ${word}` : word;
      if (textWidth(tryLine, size, bold) <= width) { cur = tryLine; continue; }
      if (cur) lines.push(cur);
      let wd = word;
      while (wd.length > 1 && textWidth(wd, size, bold) > width) {
        let n = wd.length - 1;
        while (n > 1 && textWidth(wd.slice(0, n), size, bold) > width) n -= 1;
        lines.push(wd.slice(0, n));
        wd = wd.slice(n);
      }
      cur = wd;
    }
    lines.push(cur);
  }
  return lines;
}

/** Cut `s` to fit `width`, ending with an ellipsis. */
export function fitText(s, width, size, bold = false) {
  const t = String(s ?? "");
  if (textWidth(t, size, bold) <= width) return t;
  let n = t.length;
  while (n > 0 && textWidth(`${t.slice(0, n)}…`, size, bold) > width) n -= 1;
  return `${t.slice(0, n)}…`;
}

const pdfNum = (v) => String(Math.round(v * 100) / 100);
const rgb = (hex) => {
  const n = parseInt(hex, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => pdfNum(c / 255)).join(" ");
};
/** `hex` mixed with white: a = 0 white, 1 the colour itself. */
export const tint = (hex, a) => {
  const n = parseInt(hex, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
    .map((c) => Math.round(255 - (255 - c) * a).toString(16).padStart(2, "0")).join("").toUpperCase();
};
const pdfString = (codes) => `(${codes.map((c) => (c === 40 || c === 41 || c === 92 ? `\\${String.fromCharCode(c)}`
  : c > 126 ? `\\${c.toString(8).padStart(3, "0")}` : String.fromCharCode(c))).join("")})`;

async function deflate(bytes) {
  if (typeof CompressionStream === "undefined") throw new Error("no CompressionStream");
  const s = new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate"));
  return new Uint8Array(await new Response(s).arrayBuffer());
}

const PDF_INK = "1D2433";

export class PdfDoc {
  constructor() {
    this.W = 612;
    this.H = 792;
    this.M = 40;
    this.TOP = 58;
    this.BOTTOM = 748;
    this.pages = [];
    this.add();
  }

  get cw() { return this.W - 2 * this.M; }

  /** Start a new page; drawing continues at its top. */
  add() {
    this.ops = [];
    this.pages.push(this.ops);
    this.y = this.TOP;
    return this;
  }

  /** Make room for `h` points, starting a new page when this one is full. True if it did. */
  ensure(h) {
    if (this.y + h > this.BOTTOM && this.y > this.TOP) { this.add(); return true; }
    return false;
  }

  rect(x, y, w, h, { fill = null, stroke = null, lw = 0.5 } = {}) {
    if (fill) this.ops.push(`${rgb(fill)} rg`);
    if (stroke) this.ops.push(`${rgb(stroke)} RG ${pdfNum(lw)} w`);
    this.ops.push(`${pdfNum(x)} ${pdfNum(this.H - y - h)} ${pdfNum(w)} ${pdfNum(h)} re ${fill && stroke ? "B" : fill ? "f" : "S"}`);
  }

  roundRect(x, y, w, h, r, { fill = null, stroke = null, lw = 0.5 } = {}) {
    const rr = Math.min(r, w / 2, h / 2);
    const k = 0.5523 * rr;
    const X = x;
    const Y = this.H - y - h;
    const p = (a) => a.map(pdfNum).join(" ");
    if (fill) this.ops.push(`${rgb(fill)} rg`);
    if (stroke) this.ops.push(`${rgb(stroke)} RG ${pdfNum(lw)} w`);
    this.ops.push([
      `${p([X + rr, Y])} m`, `${p([X + w - rr, Y])} l`, `${p([X + w - rr + k, Y, X + w, Y + rr - k, X + w, Y + rr])} c`,
      `${p([X + w, Y + h - rr])} l`, `${p([X + w, Y + h - rr + k, X + w - rr + k, Y + h, X + w - rr, Y + h])} c`,
      `${p([X + rr, Y + h])} l`, `${p([X + rr - k, Y + h, X, Y + h - rr + k, X, Y + h - rr])} c`,
      `${p([X, Y + rr])} l`, `${p([X, Y + rr - k, X + rr - k, Y, X + rr, Y])} c`,
      fill && stroke ? "b" : fill ? "f" : "s",
    ].join(" "));
  }

  line(x1, y1, x2, y2, { color = "D5DBE5", lw = 0.5 } = {}) {
    this.ops.push(`${rgb(color)} RG ${pdfNum(lw)} w ${pdfNum(x1)} ${pdfNum(this.H - y1)} m ${pdfNum(x2)} ${pdfNum(this.H - y2)} l S`);
  }

  /** One line of text; `y` is its baseline. Returns its width. */
  text(x, y, s, { size = 9, bold = false, color = PDF_INK, align = "left", max = 0 } = {}) {
    const str = max ? fitText(s, max, size, bold) : String(s ?? "");
    const w = textWidth(str, size, bold);
    const tx = align === "right" ? x - w : align === "center" ? x - w / 2 : x;
    this.ops.push(`BT /${bold ? "F2" : "F1"} ${pdfNum(size)} Tf ${rgb(color)} rg ${pdfNum(tx)} ${pdfNum(this.H - y)} Td ${pdfString(pdfCodes(str))} Tj ET`);
    return w;
  }

  /** Wrapped text whose block starts at `y` (top). Returns the height used. */
  para(x, y, width, s, { size = 9, bold = false, color = PDF_INK, leading = size * 1.32 } = {}) {
    const lines = wrapText(s, width, size, bold);
    lines.forEach((l, i) => this.text(x, y + size + i * leading, l, { size, bold, color }));
    return lines.length * leading;
  }

  paraHeight(width, s, { size = 9, bold = false, leading = size * 1.32 } = {}) {
    return wrapText(s, width, size, bold).length * leading;
  }

  /**
   * A table that flows across pages, repeating its header.
   * cols: [{ label, key, w (relative), align, wrap, bold }]; opts.cell(row, col) -> { bg, color, bold } | null
   */
  table(cols, rows, { size = 7.5, x = this.M, width = this.cw, cell = null, head = "1F4E79" } = {}) {
    const total = sum(cols.map((c) => c.w || 1));
    const ws = cols.map((c) => ((c.w || 1) / total) * width);
    const pad = 3.5;
    const lead = size * 1.28;
    const header = () => {
      const lines = cols.map((c, j) => wrapText(c.label, ws[j] - 2 * pad, size, true));
      const h = Math.max(...lines.map((l) => l.length)) * lead + 2 * pad;
      this.ensure(h + lead + 2 * pad);
      this.rect(x, this.y, width, h, { fill: head });
      let cx = x;
      cols.forEach((c, j) => {
        lines[j].forEach((l, k) => this.text(c.align === "right" ? cx + ws[j] - pad : cx + pad, this.y + pad + size + k * lead - 1, l,
          { size, bold: true, color: "FFFFFF", align: c.align === "right" ? "right" : "left" }));
        cx += ws[j];
      });
      this.y += h;
    };
    header();
    rows.forEach((r, i) => {
      const txt = cols.map((c) => (r[c.key] === null || r[c.key] === undefined ? "" : String(r[c.key])));
      const lines = cols.map((c, j) => (c.wrap ? wrapText(txt[j], ws[j] - 2 * pad, size, c.bold) : [fitText(txt[j], ws[j] - 2 * pad, size, c.bold)]));
      const h = Math.max(...lines.map((l) => l.length)) * lead + 2 * pad;
      if (this.ensure(h)) header();
      if (i % 2) this.rect(x, this.y, width, h, { fill: "F4F6FA" });
      let cx = x;
      cols.forEach((c, j) => {
        const st = cell ? cell(r, c) : null;
        if (st?.bg) this.rect(cx + 1, this.y + 1, ws[j] - 2, h - 2, { fill: st.bg });
        lines[j].forEach((l, k) => this.text(
          c.align === "right" ? cx + ws[j] - pad : c.align === "center" ? cx + ws[j] / 2 : cx + pad,
          this.y + pad + size + k * lead - 1, l,
          { size, bold: st?.bold ?? c.bold, color: st?.color || PDF_INK, align: c.align || "left" }));
        cx += ws[j];
      });
      this.y += h;
      this.line(x, this.y, x + width, this.y, { color: "E3E7EE", lw: 0.4 });
    });
    this.y += 8;
  }

  /** Run `fn(doc, index, count)` on every page (headers and footers once the page count is known). */
  eachPage(fn) {
    const keep = this.ops;
    this.pages.forEach((ops, i) => { this.ops = ops; fn(this, i, this.pages.length); });
    this.ops = keep;
  }

  async toBlob({ title = "" } = {}) {
    const enc = new TextEncoder();
    const chunks = [];
    let len = 0;
    const offsets = [];
    const push = (b) => { const u = typeof b === "string" ? enc.encode(b) : b; chunks.push(u); len += u.length; };
    push(new Uint8Array([37, 80, 68, 70, 45, 49, 46, 52, 10, 37, 226, 227, 207, 211, 10])); // %PDF-1.4 + binary marker
    const obj = (num, parts) => {
      offsets[num] = len;
      push(`${num} 0 obj\n`);
      for (const p of [].concat(parts)) push(p);
      push("\nendobj\n");
    };
    const n = this.pages.length;
    const d = new Date();
    const two = (v) => String(v).padStart(2, "0");
    const stamp = `D:${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;
    obj(1, "<< /Type /Catalog /Pages 2 0 R >>");
    obj(2, `<< /Type /Pages /Count ${n} /Kids [${this.pages.map((_, i) => `${6 + 2 * i} 0 R`).join(" ")}] >>`);
    obj(3, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
    obj(4, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
    obj(5, `<< /Title ${pdfString(pdfCodes(title))} /Producer (Mist Provision Box) /CreationDate (${stamp}) >>`);
    for (let i = 0; i < n; i += 1) {
      obj(6 + 2 * i, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${this.W} ${this.H}] `
        + `/Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${7 + 2 * i} 0 R >>`);
      const raw = enc.encode(this.pages[i].join("\n"));
      let data = raw;
      let filter = "";
      try { data = await deflate(raw); filter = " /Filter /FlateDecode"; } catch { data = raw; }
      obj(7 + 2 * i, [`<< /Length ${data.length}${filter} >>\nstream\n`, data, "\nendstream"]);
    }
    const xref = len;
    const count = 6 + 2 * n;
    let table = `xref\n0 ${count}\n0000000000 65535 f \n`;
    for (let k = 1; k < count; k += 1) table += `${String(offsets[k]).padStart(10, "0")} 00000 n \n`;
    push(table);
    push(`trailer\n<< /Size ${count} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
    return new Blob(chunks, { type: "application/pdf" });
  }
}

// ---- PDF report ---------------------------------------------------------------------------

export const SCORE_COLORS = ["9AA3B2", "3FBF8F", "2A9D8F", "D29A3A", "E15D5D"];
export const LEVEL_COLORS = ["3FBF8F", "3FBF8F", "2A9D8F", "D29A3A", "E15D5D", "B3261E"];
const NAVY = "1F4E79";
const MUTED = "5B6475";
const RULE = "D5DBE5";
export const LEVEL_TEXT = [
  "Little is happening: tables are small and nothing is churning.",
  "A light, normal load: no area above Low.",
  "A normal working load: one or two areas at Moderate.",
  "Clearly busy in at least one area: worth watching.",
  "Several areas High, or one Severe: plan action.",
  "Instability or exhaustion rated Severe: act now.",
];
const SHORT = ["Idle", "Low", "Mod.", "High", "Severe"];
const DIM_SHORT = { l2Scale: "L2 scale", l2Churn: "L2 churn", stp: "STP", l3Scale: "L3 scale", l3Churn: "L3 churn",
  bum: "Bcast/ mcast", throughput: "Thru- put", control: "CPU/ mem", events: "Port events", mobility: "Mobility" };

const levelColor = (lv) => (lv === null || lv === undefined ? "9AA3B2" : LEVEL_COLORS[lv]);
const scoreCell = (s) => (s === null || s === undefined ? { bg: "EEF1F5", color: "8A93A3" }
  : s >= 3 ? { bg: SCORE_COLORS[s], color: "FFFFFF", bold: true } : { bg: tint(SCORE_COLORS[s], 0.35), color: PDF_INK });

function h1(d, t, sub = "") {
  d.ensure(60);
  d.text(d.M, d.y + 16, t, { size: 16, bold: true, color: NAVY });
  d.line(d.M, d.y + 24, d.M + d.cw, d.y + 24, { color: NAVY, lw: 1.2 });
  d.y += 34;
  if (sub) d.y += d.para(d.M, d.y, d.cw, sub, { size: 8.5, color: MUTED }) + 8;
}
function h2(d, t) {
  d.ensure(44);
  d.text(d.M, d.y + 12, t, { size: 11.5, bold: true, color: PDF_INK });
  d.y += 20;
}
function note(d, t) {
  const h = d.paraHeight(d.cw, t, { size: 8.5 });
  d.ensure(h + 6);
  d.y += d.para(d.M, d.y, d.cw, t, { size: 8.5, color: MUTED }) + 8;
}
function badge(d, xRight, y, label, color, size = 11) {
  const w = textWidth(label, size, true) + size * 1.8;
  const h = size * 2;
  d.roundRect(xRight - w, y, w, h, h / 2, { fill: color });
  d.text(xRight - w / 2, y + h / 2 + size * 0.36, label, { size, bold: true, color: "FFFFFF", align: "center" });
  return w;
}

function siteSummary(d, s) {
  const M = d.M;
  const cw = d.cw;
  const profH = d.paraHeight(cw, s.profile, { size: 11, bold: true });
  d.ensure(206 + profH);
  const y0 = d.y;
  d.text(M, y0 + 17, s.label, { size: 17, bold: true, max: cw - 170 });
  badge(d, M + cw, y0, s.cat.label, levelColor(s.cat.level), 12);
  let y = y0 + 32;
  y += d.para(M, y, cw, s.profile, { size: 11, bold: true, color: NAVY }) + 2;
  y += d.para(M, y, cw, LEVEL_TEXT[s.cat.level ?? 1] || "", { size: 8.5, color: MUTED }) + 8;

  // Load-index gauge.
  const gw = cw * 0.62;
  d.text(M, y + 8, "LOAD INDEX", { size: 7, bold: true, color: MUTED });
  const gx = M + 62;
  for (let i = 0; i < 5; i += 1) d.rect(gx + (gw / 5) * i, y + 1, gw / 5, 9, { fill: tint(SCORE_COLORS[i], 0.45) });
  if (s.cat.index !== null) {
    const mx = gx + (gw * Math.min(100, Math.max(0, s.cat.index))) / 100;
    d.rect(mx - 1.5, y - 3, 3, 17, { fill: PDF_INK });
    d.text(gx + gw + 12, y + 10, `${s.cat.index} / 100`, { size: 12, bold: true });
  }
  [0, 25, 50, 75, 100].forEach((v) => d.text(gx + (gw * v) / 100, y + 20, String(v), { size: 6, color: MUTED, align: "center" }));
  y += 32;

  // Metric tiles: 6 per row.
  const t = s.tiles;
  const tiles = [
    ["Switches", fmtN(t.switches)], ["MACs", fmtN(t.macs)], ["MAC moves/min", t.movesPerMin === null ? "-" : fmt1(t.movesPerMin)],
    ["Roams / hour", fmt1(t.roamsPerHour)], ["Wireless clients", fmtN(t.wireless)], ["Wired clients", fmtN(t.wired)],
    ["Routes (max)", fmtN(t.routes)], ["Route changes", fmtN(t.routeChanges)], ["STP changes", fmtN(t.stpTc)],
    ["Bcast/mcast % (max)", fmt1(t.bumPct)], ["Peak uplink %", fmt1(t.peakUplink)], ["CPU % (max)", fmt1(t.cpu)],
  ];
  const gap = 6;
  const tw = (cw - 5 * gap) / 6;
  tiles.forEach(([label, value], i) => {
    const tx = M + (i % 6) * (tw + gap);
    const ty = y + Math.floor(i / 6) * 44;
    d.roundRect(tx, ty, tw, 38, 5, { fill: "F4F6FA", stroke: "E1E6EE" });
    d.text(tx + 7, ty + 12, label.toUpperCase(), { size: 5.8, bold: true, color: MUTED, max: tw - 12 });
    d.text(tx + 7, ty + 30, value, { size: 13, bold: true, max: tw - 12 });
  });
  d.y = y + 94;
}

function findingCard(d, f, compact = false, onlyIfFits = false) {
  const M = d.M;
  const w = d.cw - 22;
  const [label, color] = SEVERITY[f.severity] || SEVERITY[0];
  const where = [f.site, f.sw].filter(Boolean).join(" · ");
  const titleH = d.paraHeight(w, f.title, { size: 10.5, bold: true });
  const evH = d.paraHeight(w, f.evidence, { size: 8.5 });
  const actH = compact ? 0 : d.paraHeight(w, `Recommended: ${f.action}`, { size: 8.5 });
  const h = 22 + titleH + evH + (compact ? 0 : actH + 4) + 8;
  if (onlyIfFits && d.y + h > d.BOTTOM) return false;
  d.ensure(h + 8);
  const y0 = d.y;
  d.roundRect(M, y0, d.cw, h, 6, { fill: "F7F8FB", stroke: "E1E6EE" });
  d.rect(M, y0 + 3, 4, h - 6, { fill: color });
  d.text(M + 14, y0 + 13, label.toUpperCase(), { size: 7, bold: true, color });
  if (where) d.text(M + d.cw - 10, y0 + 13, where, { size: 7.5, color: MUTED, align: "right", max: d.cw - 90 });
  let y = y0 + 17;
  y += d.para(M + 14, y, w, f.title, { size: 10.5, bold: true });
  y += d.para(M + 14, y, w, f.evidence, { size: 8.5, color: "3A4356" });
  if (!compact) {
    const lines = wrapText(`Recommended: ${f.action}`, w, 8.5);
    lines.forEach((l, i) => {
      const yy = y + 4 + 8.5 + i * 8.5 * 1.32;
      if (i === 0 && l.startsWith("Recommended:")) {
        const bw = d.text(M + 14, yy, "Recommended:", { size: 8.5, bold: true, color: NAVY });
        d.text(M + 14 + bw + 2.5, yy, l.slice(12).trim(), { size: 8.5, color: NAVY });
      } else d.text(M + 14, yy, l, { size: 8.5, color: NAVY });
    });
  }
  d.y = y0 + h + 8;
  return true;
}

function dimensionChart(d, s) {
  const M = d.M;
  const labelW = 112;
  const barX = M + labelW;
  const barW = 130;
  const whyX = barX + barW + 62;
  const whyW = M + d.cw - whyX;
  for (const dim of DIMENSIONS) {
    const v = s.dims[dim.key];
    const h = Math.max(24, d.paraHeight(whyW, v.why, { size: 7.5 }) + 10);
    d.ensure(h);
    const mid = d.y + h / 2;
    d.text(M, mid + 3, dim.label, { size: 9, bold: true });
    d.roundRect(barX, mid - 4.5, barW, 9, 4.5, { fill: "EEF1F5" });
    if (v.score !== null) d.roundRect(barX, mid - 4.5, Math.max(9, (barW * (v.score + 1)) / 5), 9, 4.5, { fill: SCORE_COLORS[v.score] });
    d.text(barX + barW + 8, mid + 3, v.score === null ? "n/a" : SCORE_LABELS[v.score], {
      size: 8.5, bold: true, color: v.score === null ? "8A93A3" : v.score >= 3 ? SCORE_COLORS[v.score] : PDF_INK });
    d.para(whyX, mid - d.paraHeight(whyW, v.why, { size: 7.5 }) / 2 - 1, whyW, v.why, { size: 7.5, color: "3A4356" });
    d.y += h;
    d.line(M, d.y, M + d.cw, d.y, { color: "E8EBF0", lw: 0.4 });
  }
  d.y += 8;
  scoreLegend(d);
}

function scoreLegend(d) {
  d.ensure(20);
  let x = d.M;
  d.text(x, d.y + 8, "Scores:", { size: 7.5, bold: true, color: MUTED });
  x += 36;
  SCORE_LABELS.forEach((l, i) => {
    d.roundRect(x, d.y + 1, 18, 9, 3, { fill: i >= 3 ? SCORE_COLORS[i] : tint(SCORE_COLORS[i], i ? 0.6 : 0.5) });
    x += 22;
    x += d.text(x, d.y + 8, l, { size: 7.5, color: MUTED }) + 12;
  });
  d.y += 22;
}

function eventsChart(d, s, R, meta) {
  const buckets = new Map();
  let roams = 0;
  for (const e of R.events.filter((x) => x.Site === s.label)) {
    if (e.Source === "Switch") buckets.set(e.Bucket, (buckets.get(e.Bucket) || 0) + e.Lookback);
    else if (ROAM.test(e["Event type"])) roams += e.Lookback;
  }
  h2(d, `Switch events in the last ${fmtDur(meta.lookbackSec)}`);
  const rows = [...buckets.entries()].filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
  if (!rows.length) note(d, "Mist reported no switch events in this period.");
  const max = Math.max(1, ...rows.map(([, n]) => n));
  const barW = d.cw - 170;
  for (const [b, n] of rows) {
    d.ensure(16);
    d.text(d.M, d.y + 9, b, { size: 8.5 });
    const w = Math.max(2, (barW * n) / max);
    d.roundRect(d.M + 110, d.y + 2, w, 9, 3, { fill: CHURN_BUCKETS.has(b) ? "D29A3A" : "8FA3BF" });
    d.text(d.M + 116 + w, d.y + 9.5, fmtN(n), { size: 8, bold: true });
    d.y += 15;
  }
  d.y += 4;
  note(d, `Amber bars count toward event churn (port, STP, MAC, storm, routing, VC). Wireless roams in the same period: ${fmtN(roams)}.`);
}

function heatmap(d, R) {
  const multi = R.sites.length > 1;
  const dims = DIMENSIONS.filter((x) => x.key !== "mobility");
  const cols = [
    { label: "Switch", key: "sw", w: 2.4, bold: true },
    ...(multi ? [{ label: "Site", key: "site", w: 1.6 }] : []),
    { label: "Level", key: "level", w: 1.5, align: "center" },
    { label: "Index", key: "index", w: 0.8, align: "center" },
    ...dims.map((x) => ({ label: DIM_SHORT[x.key], key: x.key, w: 1, align: "center" })),
  ];
  const rows = [...R.switches].sort((a, b) => (b.cat.index ?? -1) - (a.cat.index ?? -1)).map((x) => ({
    sw: x.sw.name, site: x.sw.site_name, level: x.cat.label, index: x.cat.index ?? "-", __lv: x.cat.level,
    ...Object.fromEntries(dims.map((k) => [k.key, x.scores[k.key] === null ? "n/a" : SHORT[x.scores[k.key]]])),
    __s: x.scores,
  }));
  d.table(cols, rows, { size: 7.5, cell: (r, c) => {
    if (c.key === "level") return { bg: levelColor(r.__lv), color: "FFFFFF", bold: true };
    if (DIMENSIONS.some((x) => x.key === c.key)) return scoreCell(r.__s[c.key]);
    return null;
  } });
  scoreLegend(d);
}

function switchCard(d, x) {
  const M = d.M;
  const dims = DIMENSIONS.filter((k) => k.key !== "mobility");
  const whyX = M + 150;
  const whyW = M + d.cw - 10 - whyX;
  const rowH = dims.map((k) => Math.max(13, d.paraHeight(whyW, x.dims[k.key].why, { size: 7.3 }) + 4));
  const profH = d.paraHeight(d.cw - 20, x.profile, { size: 9, bold: true });
  const notes = [x.m.notes.join("; "), `CLI: ${x.cli}`].filter(Boolean).join(" · ");
  const h = 44 + profH + sum(rowH) + 18;
  d.ensure(Math.min(h, d.BOTTOM - d.TOP) + 10);
  const y0 = d.y;
  d.roundRect(M, y0, d.cw, h, 7, { stroke: RULE, lw: 0.8 });
  d.text(M + 10, y0 + 17, x.sw.name, { size: 12, bold: true, max: d.cw - 160 });
  const sub = [x.sw.model, x.sw.members > 1 ? `virtual chassis, ${x.sw.members} members` : "standalone", x.sw.site_name, fmtMac(x.sw.mac)]
    .filter(Boolean).join(" · ");
  d.text(M + 10, y0 + 29, sub, { size: 7.5, color: MUTED, max: d.cw - 160 });
  badge(d, M + d.cw - 10, y0 + 8, `${x.cat.label}${x.cat.index === null ? "" : ` · ${x.cat.index}`}`, levelColor(x.cat.level), 9);
  let y = y0 + 36;
  y += d.para(M + 10, y, d.cw - 20, x.profile, { size: 9, bold: true, color: NAVY }) + 4;
  dims.forEach((k, i) => {
    const v = x.dims[k.key];
    const c = scoreCell(v.score);
    d.text(M + 10, y + 9, k.label, { size: 7.8, bold: true });
    d.roundRect(M + 92, y + 2, 50, 9.5, 4.5, { fill: c.bg });
    d.text(M + 117, y + 9.2, v.score === null ? "n/a" : SCORE_LABELS[v.score], { size: 6.8, bold: true, color: c.color, align: "center" });
    d.para(whyX, y + 1.5, whyW, v.why, { size: 7.3, color: "3A4356" });
    y += rowH[i];
  });
  d.text(M + 10, y + 10, notes, { size: 7, color: MUTED, max: d.cw - 20 });
  d.y = y0 + h + 10;
}

/** The whole report as a PDF Blob. */
export async function buildPdf(R0, meta, F = findings(R0, meta)) {
  const R = { ...R0, sites: [...R0.sites].sort((a, b) => (b.cat.index ?? -1) - (a.cat.index ?? -1)) };
  const d = new PdfDoc();
  const M = d.M;
  const cw = d.cw;
  const winMin = (meta.tB - meta.tA) / 60000;
  const when = new Date(meta.tB).toLocaleString();

  // ---- Cover / executive summary
  d.rect(0, 0, d.W, 156, { fill: NAVY });
  d.rect(0, 156, d.W, 4, { fill: "2A9D8F" });
  d.text(M, 50, "SWITCHING FABRIC", { size: 8, bold: true, color: "9FC3E0" });
  d.text(M, 76, "Switch Fabric Load Report", { size: 25, bold: true, color: "FFFFFF" });
  d.text(M, 98, `${meta.org} · ${R.sites.map((s) => s.label).join(", ")}`, { size: 11.5, color: "E3ECF6", max: cw });
  d.text(M, 120, `Measured ${when} · ${fmt1(winMin)} min observation window · ${fmtDur(meta.lookbackSec)} of event history`,
    { size: 8.5, color: "C7D7EA", max: cw });
  d.text(M, 134, `${R.switches.length} switch${R.switches.length === 1 ? "" : "es"} / virtual chassis · switch CLI ${meta.cli} · read-only measurement`,
    { size: 8.5, color: "C7D7EA", max: cw });
  d.y = 180;
  d.text(M, d.y + 8, "EXECUTIVE SUMMARY", { size: 8, bold: true, color: MUTED });
  d.y += 18;
  R.sites.forEach((s, i) => {
    if (i) { d.line(M, d.y - 8, M + cw, d.y - 8, { color: RULE }); }
    siteSummary(d, s);
  });
  // Top findings: only as many as fit on the cover; all of them follow on the next page.
  if (F.length && d.y + 90 < d.BOTTOM) {
    const label = d.y + 8;
    d.y += 16;
    let shown = 0;
    for (const f of F.slice(0, 3)) {
      if (!findingCard(d, f, true, true)) break;
      shown += 1;
    }
    d.text(M, label, `TOP FINDINGS${F.length > shown ? ` (${shown} OF ${F.length}, ALL ON THE NEXT PAGE)` : ""}`, { size: 8, bold: true, color: MUTED });
  }

  // ---- Findings
  d.add();
  h1(d, "Key findings and recommendations", "Most severe first. Each finding names the numbers behind it and a first thing to check. "
    + "The same finding on three or more switches at one site is shown once.");
  F.forEach((f) => findingCard(d, f));

  // ---- Per site
  for (const s of R.sites) {
    d.add();
    h1(d, `${s.label}: load by dimension`, `${s.cat.label} (load index ${s.cat.index ?? "-"} / 100). ${s.profile}. `
      + "Each bar is the highest score among the site's switches (wireless mobility and event churn are site-wide); the text names that switch.");
    dimensionChart(d, s);
    d.y += 6;
    eventsChart(d, s, R, meta);
  }

  // ---- Heatmap and switch details
  d.add();
  h1(d, "Switch heatmap", "Every switch and virtual chassis measured, busiest first. Levels: "
    + `${LEVELS.join(" < ")}. The index (0-100) blends the highest score with the weighted mean of all scores.`);
  heatmap(d, R);
  d.y += 6;
  h1(d, "Switch details", "What each rating rests on, per switch.");
  [...R.switches].sort((a, b) => (b.cat.index ?? -1) - (a.cat.index ?? -1)).forEach((x) => switchCard(d, x));

  // ---- Evidence
  d.add();
  h1(d, "Evidence", "The busiest rows of each table. The .xlsx workbook has them all.");
  h2(d, `MAC moves${R.moves.length > 30 ? ` (30 of ${R.moves.length})` : ` (${R.moves.length})`}`);
  if (R.moves.length) {
    d.table([{ label: "Switch", key: "Switch", w: 1.6 }, { label: "MAC", key: "MAC", w: 1.5 }, { label: "VLAN", key: "VLAN", w: 0.9 },
      { label: "Ports", key: "Ports", w: 2.6, wrap: true }, { label: "Moves", key: "Moves", w: 0.6, align: "right" },
      { label: "Seen by", key: "Source", w: 1.6, wrap: true }], R.moves.slice(0, 30), {
      cell: (r, c) => (c.key === "Moves" && r.Moves >= 3 ? { bg: tint("E15D5D", 0.3), bold: true } : null) });
  } else note(d, "No MAC moved between ports during the window (or the switch CLI was not read).");
  const ports = R.ports.filter((p) => p.Up === "up").slice(0, 20);
  h2(d, "Busiest ports");
  if (ports.length) {
    d.table([{ label: "Switch", key: "Switch", w: 1.6 }, { label: "Port", key: "Port", w: 1 }, { label: "Usage", key: "Usage", w: 1.3 },
      { label: "Speed Mbps", key: "Speed (Mbps)", w: 0.8, align: "right" }, { label: "Util %", key: "Util %", w: 0.7, align: "right" },
      { label: "Rx Mbps", key: "Rx Mbps", w: 0.8, align: "right" }, { label: "Tx Mbps", key: "Tx Mbps", w: 0.8, align: "right" },
      { label: "Bcast pps", key: "Bcast pps", w: 0.8, align: "right" }, { label: "Bcast/mcast %", key: "BUM %", w: 0.9, align: "right" },
      { label: "MACs", key: "MACs", w: 0.6, align: "right" }], ports, {
      cell: (r, c) => (c.key === "Util %" && r["Util %"] >= 85 ? { bg: tint("E15D5D", 0.35), bold: true }
        : c.key === "Util %" && r["Util %"] >= 60 ? { bg: tint("D29A3A", 0.35) } : null) });
  } else note(d, "No port statistics were read.");
  const rc = R.routes.filter((r) => r.Change).sort((a, b) => Math.abs(b.Change) - Math.abs(a.Change)).slice(0, 30);
  h2(d, "Route changes during the window");
  if (rc.length) {
    d.table([{ label: "Switch", key: "Switch", w: 1.6 }, { label: "Table", key: "Table", w: 1.8 }, { label: "Protocol", key: "Protocol", w: 1 },
      { label: "Routes (A)", key: "Routes (A)", w: 0.9, align: "right" }, { label: "Routes (B)", key: "Routes (B)", w: 0.9, align: "right" },
      { label: "Change", key: "Change", w: 0.8, align: "right" }], rc);
  } else note(d, "Route counts did not change during the window (or the switch CLI was not read).");
  if (R.bgp.length) {
    h2(d, "BGP peers");
    d.table([{ label: "Switch", key: "Switch", w: 1.5 }, { label: "Peer", key: "Peer", w: 1.3 }, { label: "AS", key: "AS", w: 0.8 },
      { label: "State", key: "State", w: 1 }, { label: "Flap count", key: "Flap count", w: 0.8, align: "right" },
      { label: "Flaps in window", key: "Flaps in window", w: 0.9, align: "right" }, { label: "Time in state", key: "Time in state", w: 1 }],
    R.bgp.slice(0, 40), { cell: (r, c) => (c.key === "State" && !/^establ/i.test(r.State || "") ? { bg: tint("E15D5D", 0.35), bold: true } : null) });
  }

  // ---- Data quality
  h1(d, "Data quality", "What could not be read, and what that leaves out of the ratings. A rating marked n/a had no data.");
  if (meta.problems.length) {
    d.table([{ label: "Snap.", key: "Snapshot", w: 0.6 }, { label: "Switch / site", key: "who", w: 1.4, wrap: true },
      { label: "Source", key: "Source", w: 0.6 }, { label: "What failed", key: "What Failed", w: 1.7, wrap: true },
      { label: "Effect", key: "Effect", w: 2.4, wrap: true }, { label: "Error", key: "Error", w: 2.2, wrap: true }],
    meta.problems.map((p) => ({ ...p, who: p.Switch || p.Site })), {
      size: 7, cell: (r, c) => (c.key === "Snapshot" && r.severe ? { bg: tint("E15D5D", 0.3), bold: true } : null) });
  } else note(d, "Every read succeeded.");

  // ---- Appendix
  d.add();
  h1(d, "Appendix: how the rating works");
  const paras = [
    ["Measuring", `The tool reads every chosen switch twice, ${fmt1(winMin)} minutes apart (snapshot A and B). From Mist it reads device `
      + "stats (table sizes and capacity, CPU, memory), port stats (traffic, broadcast and multicast packets, MACs per port, flaps), wired "
      + "and wireless client counts, and event counts by type. Over the switch CLI (read-only show commands) it reads the MAC table, the "
      + "MAC learning log, spanning tree, the route summary, ARP / IPv6 neighbours, BGP, OSPF and EVPN where they run, and the routing "
      + "engine. Rates come from B minus A, never over less than one minute. Mist's event history covers the "
      + `last ${fmtDur(meta.lookbackSec)}.`],
    ["Scores", "Each of ten dimensions is scored 0-4 (Idle, Low, Moderate, High, Severe) against four cut-offs, listed below. A switch "
      + "takes the highest score among the metrics of a dimension. A site takes the highest score among its switches. Thin samples are "
      + "capped: one or two MAC moves, a single STP change or BGP flap cannot rate Severe alone, and roam rates need ten roams and twenty "
      + "clients. A MAC that moves three or more times is treated as a possible loop (High; Severe at ten)."],
    ["Levels", "The highest score sets the level. Several Moderate scores make it Busy; three or more High make it Heavy. A Severe score "
      + "in L2 churn, STP, L3 churn or the control plane (or any two Severe scores) makes it Under stress. The load index is 60% of the "
      + "highest score plus 40% of the weighted mean of all scores, scaled to 0-100."],
  ];
  for (const [t, p] of paras) {
    h2(d, t);
    note(d, p);
  }
  h2(d, "Levels");
  d.table([{ label: "Level", key: "l", w: 1, bold: true }, { label: "Meaning", key: "m", w: 5, wrap: true }],
    LEVELS.map((l, i) => ({ l, m: LEVEL_TEXT[i], __i: i })), { cell: (r, c) => (c.key === "l" ? { bg: LEVEL_COLORS[r.__i], color: "FFFFFF", bold: true } : null) });
  h2(d, "Thresholds (a metric scores Low at the first value, Moderate at the second, and so on)");
  d.table([{ label: "Metric", key: "Metric", w: 4, wrap: true }, { label: "Low", key: "a", w: 0.8, align: "right" },
    { label: "Moderate", key: "b", w: 0.8, align: "right" }, { label: "High", key: "c", w: 0.8, align: "right" },
    { label: "Severe", key: "e", w: 0.8, align: "right" }],
  Object.entries(THRESHOLDS).map(([k, c]) => ({ Metric: THRESHOLD_LABELS[k] || k, a: c[0], b: c[1], c: c[2], e: c[3] })), { size: 7.3 });
  h2(d, "Glossary");
  d.table([{ label: "Term", key: "t", w: 1.3, bold: true }, { label: "Meaning", key: "m", w: 5, wrap: true }], [
    { t: "MAC move", m: "A MAC address learned on one port and then on another. A few are normal (roaming, VMs); many, or one MAC bouncing back and forth, point to a loop or a dual-homed device." },
    { t: "Learn / age", m: "MACs that appeared in, or left, the table between the snapshots." },
    { t: "STP topology change", m: "A spanning-tree event that flushes MAC tables. Frequent changes force re-learning and flooding." },
    { t: "Broadcast / multicast (BUM)", m: "Traffic flooded to many ports. A high share loads every port and CPU in the VLAN. On a switch with almost no user traffic (under 500 unicast pps) the share is near 100% by nature, so only the volume is rated." },
    { t: "Route churn", m: "Routes added or removed between the snapshots, per table and protocol." },
    { t: "EVPN", m: "The campus-fabric control plane. An EVPN MAC move is a MAC whose source (VTEP or ESI) changed." },
    { t: "Uplink", m: "A port whose Mist usage is uplink, trunk, EVPN or fabric, or a 10G+ port with many MACs." },
  ], { size: 7.8 });

  // ---- Page chrome
  d.eachPage((doc, i, n) => {
    if (i) {
      doc.text(M, 32, `Switch Fabric Load Report · ${meta.org}`, { size: 7.5, color: MUTED, max: cw * 0.65 });
      doc.text(M + cw, 32, when, { size: 7.5, color: MUTED, align: "right" });
      doc.line(M, 38, M + cw, 38, { color: RULE });
    }
    doc.line(M, 762, M + cw, 762, { color: RULE });
    doc.text(M, 774, "Read-only measurement · Mist Provision Box · contains client MAC addresses", { size: 7, color: MUTED });
    doc.text(M + cw, 774, `Page ${i + 1} of ${n}`, { size: 7, color: MUTED, align: "right" });
  });
  return d.toBlob({ title: `Switch Fabric Load Report - ${meta.org}` });
}

// ---- The tool -----------------------------------------------------------------------------

export default {
  id: "switch-fabric-load",
  name: "Switch Fabric Load",
  description: "Read-only. Rates how busy the switching fabric is at the sites you pick, and what kind of load it carries: "
    + "MAC table size, MAC moves and churn, STP topology changes, wireless roams, routing table size and churn, "
    + "broadcast/multicast, link load, CPU and port flaps. Two snapshots a few minutes apart plus Mist's event history; "
    + "results per site and per switch, saved as .xlsx. The switch CLI readings need an admin-level (write-capable) token.",
  notice: "Needs an admin (write-capable) token for the full measurement. This tool never changes anything, but Mist opens "
    + "the switch shell (the CLI readings: MAC moves, STP changes, route churn) only for admin-level tokens. With a read-only "
    + "(Observer) token it measures from Mist's REST stats alone.",
  tag: "Mist API",
  level: "Site",
  needs: { mistToken: true, org: true },

  async mount(ctx) {
    const E = ctx.esc;
    const root = ctx.mount;
    const $ = (sel) => root.querySelector(sel);
    const $$ = (sel) => [...root.querySelectorAll(sel)];
    const STEPS = ["Sites", "Switches", "Measure", "Results"];
    const S = {
      step: 1, sites: [], sitesById: {}, picked: new Set(), siteFilter: "",
      switches: null, hidden: 0, chosen: new Set(),
      windowMin: 10, lookbackH: 24, cli: true,
      result: null, file: null, raw: null, busy: false, cancel: false, skip: false, timer: 0,
    };

    root.innerHTML = `
<style>
  .sfl h2{font-size:1rem;margin:0}
  .sfl h3{font-size:.8rem;margin:.2rem 0 .5rem;color:var(--subtle);text-transform:uppercase;letter-spacing:.04em;font-weight:600}
  .sfl .sfl-steps{display:flex;flex-wrap:wrap;gap:.35rem;align-items:center;margin:0;padding:0;list-style:none}
  .sfl .sfl-steps li{display:flex;align-items:center;gap:.4rem;font-size:12px;font-weight:600;color:var(--subtle);padding:.3rem .6rem;border-radius:999px;border:1px solid var(--border)}
  .sfl .sfl-steps li b{display:inline-grid;place-items:center;width:20px;height:20px;border-radius:99px;background:var(--surface-2);font-size:11px}
  .sfl .sfl-steps li.cur{color:var(--fg);border-color:color-mix(in oklab,var(--accent) 55%,var(--border));background:color-mix(in oklab,var(--accent) 14%,var(--surface))}
  .sfl .sfl-steps li.cur b,.sfl .sfl-steps li.done b{background:var(--accent);color:var(--accent-fg)}
  .sfl .sfl-steps li.done{color:var(--muted)}
  .sfl .sfl-steps .sep{color:var(--subtle);border:0;padding:0}
  .sfl .sfl-top{display:flex;flex-wrap:wrap;gap:.75rem;justify-content:space-between;align-items:center}
  .sfl .sfl-step.locked{opacity:.45}
  .sfl .sfl-sh{display:flex;align-items:center;gap:.75rem}
  .sfl .sfl-num{display:grid;place-items:center;flex:none;width:28px;height:28px;border-radius:99px;background:var(--surface-2);border:1px solid var(--border);font-weight:700;font-size:13px}
  .sfl .sfl-step.cur .sfl-num,.sfl .sfl-step.done .sfl-num{background:var(--accent);color:var(--accent-fg);border-color:transparent}
  .sfl .sfl-t{flex:1;min-width:0}
  .sfl .sfl-sum{font-size:13px;margin-top:.1rem}
  .sfl .sfl-body{margin-top:1rem;display:grid;gap:.85rem}
  .sfl .sfl-body>*{min-width:0}
  .sfl .sfl-bar{display:flex;gap:.5rem;align-items:center;flex-wrap:wrap}
  .sfl .sfl-bar input[type=search]{flex:1;min-width:180px}
  .sfl .sfl-grid{max-height:280px;overflow:auto;border:1px solid var(--border);border-radius:10px;padding:.4rem .7rem;display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:0 .8rem}
  .sfl label.sfl-check{display:flex;align-items:center;gap:.55rem;font-size:13px;min-height:32px;cursor:pointer}
  .sfl input[type=checkbox]{width:auto;min-height:0;margin:0;accent-color:var(--accent)}
  .sfl .sfl-foot{display:flex;flex-wrap:wrap;gap:.5rem;align-items:center;justify-content:flex-end}
  .sfl .sfl-foot .muted{margin-right:auto;font-size:13px}
  .sfl .sfl-note{font-size:12px;color:var(--subtle);margin:0}
  .sfl .sfl-opts{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:.85rem;align-items:end}
  .sfl .sfl-opts>*{min-width:0}
  .sfl .sfl-busy{display:grid;gap:.45rem}
  .sfl .sfl-busy .row{display:flex;gap:.6rem;align-items:center;justify-content:space-between;font-size:13px}
  .sfl .sfl-wait{display:flex;flex-wrap:wrap;gap:1rem;align-items:center;justify-content:space-between;border:1px solid var(--border);border-radius:12px;padding:.85rem 1rem;background:var(--surface-2)}
  .sfl .sfl-count{font-size:2.4rem;font-weight:700;font-variant-numeric:tabular-nums;color:var(--accent);line-height:1}
  .sfl .sfl-site{border:1px solid var(--border);border-radius:14px;padding:1rem;display:grid;gap:.85rem}
  .sfl .sfl-head{display:flex;flex-wrap:wrap;gap:.75rem 1rem;align-items:center}
  .sfl .sfl-head h2{font-size:1.1rem}
  .sfl .sfl-badge{display:inline-flex;align-items:baseline;gap:.5rem;padding:.35rem .85rem;border-radius:999px;font-weight:700;font-size:1rem}
  .sfl .sfl-badge small{font-weight:600;font-size:12px;opacity:.8}
  .sfl .lv0,.sfl .lv1{color:var(--good);background:color-mix(in oklab,var(--good) 16%,var(--surface-2))}
  .sfl .lv2{color:var(--accent);background:color-mix(in oklab,var(--accent) 16%,var(--surface-2))}
  .sfl .lv3{color:var(--warn);background:color-mix(in oklab,var(--warn) 18%,var(--surface-2))}
  .sfl .lv4,.sfl .lv5{color:var(--crit);background:color-mix(in oklab,var(--crit) 16%,var(--surface-2))}
  .sfl .lv5{outline:2px solid color-mix(in oklab,var(--crit) 60%,transparent)}
  .sfl .sfl-prof{font-size:14px;font-weight:600}
  .sfl .sfl-tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(120px,1fr));gap:.6rem}
  .sfl .sfl-tile{border:1px solid var(--border);border-radius:12px;padding:.55rem .7rem;background:var(--surface-2)}
  .sfl .sfl-tile div{font-size:11px;text-transform:uppercase;letter-spacing:.04em;color:var(--subtle)}
  .sfl .sfl-tile strong{overflow-wrap:anywhere;font-size:1.25rem;font-weight:700;font-variant-numeric:tabular-nums}
  .sfl .sfl-dims{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:.5rem}
  .sfl .sfl-dim{border:1px solid var(--border);border-radius:10px;padding:.5rem .65rem;display:grid;gap:.25rem}
  .sfl .sfl-dim .top{display:flex;justify-content:space-between;gap:.5rem;align-items:center;font-size:13px;font-weight:600}
  .sfl .sfl-dim .why{font-size:12px;color:var(--muted);overflow-wrap:anywhere}
  .sfl .sfl-meter{height:5px;border-radius:99px;background:var(--surface-2);overflow:hidden}
  .sfl .sfl-meter i{display:block;height:100%;border-radius:99px}
  .sfl .sc{display:inline-block;min-width:4.6em;text-align:center;border-radius:999px;padding:.1rem .45rem;font-size:11px;font-weight:700;background:var(--surface-2);color:var(--subtle)}
  .sfl .sc.s0{color:var(--subtle)} .sfl .sc.s1{color:var(--good);background:color-mix(in oklab,var(--good) 14%,var(--surface-2))}
  .sfl .sc.s2{color:var(--accent);background:color-mix(in oklab,var(--accent) 14%,var(--surface-2))}
  .sfl .sc.s3{color:var(--warn);background:color-mix(in oklab,var(--warn) 18%,var(--surface-2))}
  .sfl .sc.s4{color:#fff;background:var(--crit)}
  .sfl .m0{background:var(--subtle)} .sfl .m1{background:var(--good)} .sfl .m2{background:var(--accent)} .sfl .m3{background:var(--warn)} .sfl .m4{background:var(--crit)}
  .sfl .ap-table td{vertical-align:middle}
  .sfl details>summary{cursor:pointer;font-size:13px;font-weight:600}
  .sfl .sfl-finds{display:grid;gap:.5rem}
  .sfl .sfl-find{border:1px solid var(--border);border-left:4px solid var(--subtle);border-radius:10px;padding:.55rem .8rem;display:grid;gap:.3rem;font-size:13px}
  .sfl .sfl-find .top{display:flex;flex-wrap:wrap;gap:.3rem .7rem;align-items:baseline}
  .sfl .sfl-find .top .muted{margin-left:auto;font-size:12px}
  .sfl .sfl-find .sev{font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.04em;color:var(--subtle)}
  .sfl .sfl-find .ev{font-size:12px;color:var(--muted);overflow-wrap:anywhere}
  .sfl .sfl-find .act{font-size:12px}
  .sfl .sfl-find.sv4{border-left-color:var(--crit)} .sfl .sfl-find.sv4 .sev{color:var(--crit)}
  .sfl .sfl-find.sv3{border-left-color:var(--warn)} .sfl .sfl-find.sv3 .sev{color:var(--warn)}
  .sfl .sfl-find.sv2{border-left-color:var(--accent)} .sfl .sfl-find.sv2 .sev{color:var(--accent)}
  .sfl .sfl-find.sv0{border-left-color:var(--good)} .sfl .sfl-find.sv0 .sev{color:var(--good)}
  .sfl details[open]>summary{margin-bottom:.5rem}
</style>
<div class="sfl stack">
  <div class="card">
    <div class="sfl-top">
      <ol class="sfl-steps" id="sflSteps"></ol>
      <button class="btn btn-g" type="button" id="sflReset">Start over</button>
    </div>
    <p class="sfl-note" style="margin-top:.6rem">Read-only: nothing is changed in Mist or on the switches.</p>
  </div>
  ${STEPS.map((t, i) => `
  <section class="card sfl-step" data-step="${i + 1}">
    <div class="sfl-sh">
      <span class="sfl-num">${i + 1}</span>
      <div class="sfl-t"><h2>${E(t)}</h2><div class="sfl-sum muted"></div></div>
      <button class="btn btn-g sfl-edit hidden" type="button">Change</button>
    </div>
    <div class="sfl-body hidden"></div>
  </section>`).join("")}
</div>`;

    // ---- helpers ------------------------------------------------------------------------
    const sec = (n) => $(`.sfl-step[data-step="${n}"]`);
    const body = (n) => sec(n).querySelector(".sfl-body");
    const plural = (n, w) => `${n} ${w}${n === 1 ? "" : /(s|ch|sh|x)$/.test(w) ? "es" : "s"}`;
    const chosenSwitches = () => (S.switches || []).filter((s) => S.chosen.has(s.mac));
    const siteLabel = () => {
      const names = [...S.picked].map((id) => S.sitesById[id]?.name || id);
      return `${ctx.orgName}_${names.length === 1 ? names[0] : `${names.length}_sites`}`;
    };
    const chip = (s) => `<span class="sc s${s ?? "x"}">${E(s === null || s === undefined ? "n/a" : SCORE_LABELS[s])}</span>`;
    const tile = (label, value) => `<div class="sfl-tile"><div>${E(label)}</div><strong>${E(value)}</strong></div>`;

    const summary = (n) => {
      if (n === 1) return S.picked.size ? [...S.picked].map((id) => S.sitesById[id]?.name || id).join(", ") : "";
      if (n === 2) return S.switches ? `${plural(S.chosen.size, "switch")} · ${S.windowMin} min window · ${S.lookbackH} h history${S.cli ? " · CLI" : ""}` : "";
      if (n === 3 && S.result) return `Snapshots ${fmt1(S.result.minutes)} min apart`;
      return "";
    };

    const refresh = () => {
      $("#sflSteps").innerHTML = STEPS.map((t, i) => {
        const n = i + 1;
        const cls = n === S.step ? "cur" : n < S.step ? "done" : "";
        return `${i ? '<li class="sep" aria-hidden="true">›</li>' : ""}<li class="${cls}"><b>${n < S.step ? "✓" : n}</b>${E(t)}</li>`;
      }).join("");
      for (let n = 1; n <= STEPS.length; n += 1) {
        const s = sec(n);
        s.classList.toggle("cur", n === S.step);
        s.classList.toggle("done", n < S.step);
        s.classList.toggle("locked", n > S.step);
        s.querySelector(".sfl-body").classList.toggle("hidden", n !== S.step);
        s.querySelector(".sfl-sum").textContent = n === S.step ? "" : summary(n);
        s.querySelector(".sfl-edit").classList.toggle("hidden", !(n < S.step && n <= 2 && !S.busy));
      }
      $("#sflReset").disabled = S.busy;
    };

    const busy = (n, text) => {
      S.busy = true;
      S.cancel = false;
      refresh();
      const el = document.createElement("div");
      el.className = "sfl-busy";
      el.innerHTML = `<div class="row"><span class="muted" data-t>${E(text)}</span>
        <button class="btn btn-g" type="button" data-x>Cancel</button></div><div class="bar"><i></i></div>`;
      body(n).prepend(el);
      el.querySelector("[data-x]").onclick = () => { S.cancel = true; S.skip = true; el.querySelector("[data-t]").textContent = "Cancelling…"; };
      return {
        el,
        text: (t) => { if (!S.cancel) el.querySelector("[data-t]").textContent = t; },
        progress: (done, total, label) => {
          el.querySelector("i").style.width = `${Math.round((100 * done) / Math.max(total, 1))}%`;
          if (label && !S.cancel) el.querySelector("[data-t]").textContent = `${text} ${label}`;
        },
        end: () => { el.remove(); S.busy = false; refresh(); },
      };
    };

    const fail = (n, e) => {
      body(n).insertAdjacentHTML("afterbegin", `<div class="alert" style="margin:0">${E(e.message)}</div>`);
      ctx.log(e.message, "err");
    };

    const go = (n) => {
      S.step = n;
      refresh();
      body(n).innerHTML = "";
      ({ 1: step1, 2: step2, 3: step3, 4: step4 })[n]();
      sec(n).scrollIntoView({ block: "nearest", behavior: "smooth" });
    };

    const resetFrom = (n) => {
      clearInterval(S.timer);
      if (n <= 1) S.switches = null;
      S.result = null;
      S.file = null;
      S.raw = null;
    };
    $$(".sfl-edit").forEach((btn) => { btn.onclick = () => {
      const n = Number(btn.closest(".sfl-step").dataset.step);
      resetFrom(n);
      go(n);
    }; });
    $("#sflReset").onclick = () => {
      resetFrom(1);
      S.picked = new Set();
      S.chosen = new Set();
      go(1);
    };

    // ---- 1. Sites ----------------------------------------------------------------------
    function step1() {
      const b = body(1);
      b.innerHTML = `
        <div class="sfl-bar"><input type="search" data-f placeholder="Filter sites…" aria-label="Filter sites" value="${E(S.siteFilter)}"/>
          <button class="btn btn-g" type="button" data-clear>Clear</button></div>
        <div class="sfl-grid" data-list></div>
        <div class="sfl-foot"><span class="muted" data-n></span>
          <button class="btn btn-p" type="button" data-next>Find connected switches →</button></div>`;
      const draw = () => {
        const q = S.siteFilter.toLowerCase();
        b.querySelector("[data-list]").innerHTML = S.sites.filter((s) => !q || s.name.toLowerCase().includes(q)).map((s) =>
          `<label class="sfl-check"><input type="checkbox" data-site="${E(s.id)}"${S.picked.has(s.id) ? " checked" : ""}/>${E(s.name)}</label>`).join("")
          || '<span class="muted sfl-note">No site matches.</span>';
        b.querySelector("[data-n]").textContent = `${S.picked.size} of ${S.sites.length} site(s) selected`;
        b.querySelector("[data-next]").disabled = !S.picked.size;
      };
      b.querySelector("[data-f]").oninput = (e) => { S.siteFilter = e.target.value.trim(); draw(); };
      b.querySelector("[data-clear]").onclick = () => { S.picked.clear(); draw(); };
      b.querySelector("[data-list]").onchange = (e) => {
        const sid = e.target?.dataset?.site;
        if (!sid) return;
        if (e.target.checked) S.picked.add(sid); else S.picked.delete(sid);
        draw();
      };
      b.querySelector("[data-next]").onclick = () => { S.switches = null; go(2); };
      draw();
    }

    // ---- 2. Switches + settings ----------------------------------------------------------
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
      const lvl = ctx.access?.level || "unknown";
      const cliNote = lvl === "admin" ? `<p class="sfl-note">This token is admin-level, so the switch CLI can be read. The tool still
        changes nothing.</p>` : `<p class="sfl-note warn"><strong>CLI needs an admin (write-capable) token.</strong> Mist opens the switch
        shell for admin tokens only, even for read-only show commands. This token is
        <strong>${E(ctx.access?.label || lvl)}</strong>; if Mist refuses the shell, the tool carries on with Mist's stats alone
        (no MAC moves, STP or route churn).</p>`;
      b.innerHTML = `
        ${S.switches.length ? `<div class="res-scroll"><table class="ap-table"><thead><tr><th class="c"></th><th>Switch</th><th>Site</th>
          <th>Type</th><th>Model</th><th>MAC</th></tr></thead><tbody>
          ${S.switches.map((s) => `<tr><td class="c"><input type="checkbox" data-sw="${E(s.mac)}"${S.chosen.has(s.mac) ? " checked" : ""}
            aria-label="${E(s.name)}"/></td><td>${E(s.name)}</td><td>${E(s.site_name)}</td>
            <td>${s.members > 1 ? `<span class="pill">Virtual chassis · ${s.members}</span>` : "Standalone"}</td>
            <td>${E(s.model)}</td><td class="mono">${E(fmtMac(s.mac))}</td></tr>`).join("")}
          </tbody></table></div>`
          : '<div class="alert" style="margin:0">No connected switches at the chosen site(s).</div>'}
        ${S.hidden ? `<p class="sfl-note">${plural(S.hidden, "switch")} not connected, left out.</p>` : ""}
        <h3>Measurement</h3>
        <div class="sfl-opts">
          <label><span>Observation window</span><select data-win>
            ${[2, 5, 10, 15, 30].map((v) => `<option value="${v}"${v === S.windowMin ? " selected" : ""}>${v} min${v < 10
              ? " (may miss Mist's port stats refresh)" : ""}</option>`).join("")}</select></label>
          <label><span>History lookback (Mist events)</span><select data-lb>
            ${[[1, "1 hour"], [4, "4 hours"], [24, "24 hours"], [168, "7 days"]].map(([v, t]) =>
              `<option value="${v}"${v === S.lookbackH ? " selected" : ""}>${t}</option>`).join("")}</select></label>
          <label class="sfl-check"><input type="checkbox" data-cli${S.cli ? " checked" : ""}/>Read the switch CLI (show commands)</label>
        </div>
        <p class="sfl-note">Two snapshots are taken, the observation window apart: rates (MAC moves, learn/age, STP changes, route churn,
          broadcast pps) come from the difference. The CLI is read one switch at a time, about 10–20 s per switch per snapshot.
          A longer window gives steadier rates. Mist refreshes port statistics only every few minutes, so broadcast / multicast is
          only rated when a refresh falls inside the window: 10 minutes or more is recommended. On a switch with almost no user
          traffic (an idle uplink switch) the broadcast / multicast share is near 100% by nature, so only its volume is rated.</p>
        ${cliNote}
        <div class="sfl-foot"><span class="muted" data-n></span>
          <button class="btn btn-g" type="button" data-all>Select all</button>
          <button class="btn btn-g" type="button" data-none>Select none</button>
          <button class="btn btn-p" type="button" data-next>Start measuring →</button></div>`;
      const draw = () => {
        b.querySelector("[data-n]").textContent = `${S.chosen.size} of ${S.switches.length} selected`;
        b.querySelector("[data-next]").disabled = !S.chosen.size;
      };
      b.onchange = (e) => {
        const t = e.target;
        if (t?.dataset?.sw) { if (t.checked) S.chosen.add(t.dataset.sw); else S.chosen.delete(t.dataset.sw); }
        if (t?.hasAttribute?.("data-win")) S.windowMin = Number(t.value);
        if (t?.hasAttribute?.("data-lb")) S.lookbackH = Number(t.value);
        if (t?.hasAttribute?.("data-cli")) S.cli = t.checked;
        draw();
      };
      const setAll = (on) => { S.chosen = new Set(on ? S.switches.map((s) => s.mac) : []); $$("[data-sw]").forEach((i) => { i.checked = on; }); draw(); };
      b.querySelector("[data-all]").onclick = () => setAll(true);
      b.querySelector("[data-none]").onclick = () => setAll(false);
      b.querySelector("[data-next]").onclick = () => { S.result = null; go(3); };
      draw();
    }

    // ---- 3. Measure ----------------------------------------------------------------------
    const countdown = (b, seconds) => new Promise((resolve) => {
      S.skip = false;
      const el = document.createElement("div");
      el.className = "sfl-wait";
      el.innerHTML = `<div><div class="muted" style="font-size:13px">Observation window: snapshot B in</div>
        <div class="sfl-count" data-c></div></div>
        <div class="sfl-foot"><button class="btn btn-s" type="button" data-now>Take snapshot B now</button>
        <button class="btn btn-g" type="button" data-x>Cancel</button></div>`;
      b.append(el);
      const end = Date.now() + seconds * 1000;
      const draw = () => {
        const left = Math.max(0, Math.round((end - Date.now()) / 1000));
        el.querySelector("[data-c]").textContent = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
        if (left <= 0 || S.skip) { clearInterval(S.timer); el.remove(); resolve(); }
      };
      el.querySelector("[data-now]").onclick = () => { S.skip = true; draw(); };
      el.querySelector("[data-x]").onclick = () => { S.cancel = true; S.skip = true; draw(); };
      S.timer = setInterval(draw, 1000);
      draw();
    });

    async function step3() {
      const b = body(3);
      const sws = chosenSwitches();
      const siteIds = [...new Set(sws.map((s) => s.site_id))];
      const opts = { cli: S.cli, cliBlocked: "", lookbackSec: S.lookbackH * 3600 };
      const cancelled = () => S.cancel;
      S.busy = true;
      S.cancel = false;
      try {
        let w = busy(3, "Snapshot A:");
        const A = await takeSnapshot(ctx, sws, S.sitesById, { ...opts, label: "A" }, { progress: w.progress, cancelled });
        w.text("Reading Mist's event history and client counts…");
        const extra = [];
        const nowSec = Date.now() / 1000;
        const hist = await siteEvents(ctx, siteIds, nowSec - opts.lookbackSec, nowSec, S.sitesById, extra, "history");
        const clients = await siteClients(ctx, siteIds, S.sitesById, extra);
        w.end();
        if (S.cancel) throw new Error("Cancelled.");
        ctx.log(`Snapshot A taken (${A.problems.length} problem(s)). Waiting ${S.windowMin} min.`, "info");
        S.busy = true;
        refresh();
        await countdown(b, S.windowMin * 60);
        if (S.cancel) throw new Error("Cancelled.");
        w = busy(3, "Snapshot B:");
        const useCliB = S.cli && !A.problems.some((p) => /refused the switch shell/.test(p.Effect));
        const B = await takeSnapshot(ctx, sws, S.sitesById, { ...opts, cli: useCliB, label: "B" }, { progress: w.progress, cancelled }, A);
        w.text("Reading events in the window…");
        const win = await siteEvents(ctx, siteIds, A.t / 1000, Date.now() / 1000, S.sitesById, extra, "window");
        w.end();
        const R = analyse({ switches: sws, A, B, hist, win, clients, sitesById: S.sitesById, opts });
        const problems = [...A.problems, ...B.problems, ...extra];
        const meta = { org: ctx.orgName, host: ctx.host, tA: A.t, tB: B.t, lookbackSec: opts.lookbackSec, problems,
          cli: !S.cli ? "off" : A.problems.some((p) => /refused the switch shell/.test(p.Effect)) ? "refused by Mist (REST only)" : "on" };
        S.result = { R, meta, F: findings(R, meta), minutes: (B.t - A.t) / 60000 };
        S.raw = () => rawDump({ org: ctx.orgName, host: ctx.host, windowMin: S.windowMin, lookbackH: S.lookbackH, cli: meta.cli }, sws, A, B, hist, win, clients);
        const blob = await ctx.xlsx.workbook(buildSheets(ctx.xlsx, R, meta));
        S.file = { blob, name: ctx.stampedName("mist_fabric_load", siteLabel(), "xlsx") };
        ctx.download(S.file.blob, S.file.name);
        ctx.log(`Saved ${S.file.name}`, "ok");
        w.text("Writing the PDF report…");
        S.pdf = { blob: await buildPdf(R, meta, S.result.F), name: ctx.stampedName("mist_fabric_load_report", siteLabel(), "pdf") };
        ctx.download(S.pdf.blob, S.pdf.name);
        ctx.log(`Saved ${S.pdf.name}`, "ok");
        w.end();
        S.busy = false;
        go(4);
      } catch (e) {
        clearInterval(S.timer);
        $$(".sfl-busy, .sfl-wait").forEach((x) => x.remove());
        S.busy = false;
        refresh();
        fail(3, e);
        b.insertAdjacentHTML("beforeend", '<div class="sfl-foot"><button class="btn btn-s" type="button" data-retry>Measure again</button></div>');
        b.querySelector("[data-retry]").onclick = () => go(3);
      }
    }

    // ---- 4. Results ----------------------------------------------------------------------
    const dimCard = (label, d) => `<div class="sfl-dim"><div class="top"><span>${E(label)}</span>${chip(d.score)}</div>
      <div class="sfl-meter"><i class="m${d.score ?? 0}" style="width:${d.score === null ? 0 : 8 + d.score * 23}%"></i></div>
      <div class="why">${E(d.why)}</div></div>`;

    const table = (columns, rows, limit = 50) => `<div class="res-scroll"><table class="ap-table"><thead><tr>
      ${columns.map((c) => `<th>${E(c)}</th>`).join("")}</tr></thead><tbody>
      ${rows.slice(0, limit).map((r) => `<tr>${columns.map((c) => `<td>${E(r[c] ?? "")}</td>`).join("")}</tr>`).join("")
        || `<tr><td colspan="${columns.length}" class="muted">None.</td></tr>`}</tbody></table></div>
      ${rows.length > limit ? `<p class="sfl-note">Showing ${limit} of ${rows.length}; the .xlsx has them all.</p>` : ""}`;

    function step4() {
      const b = body(4);
      const { R, meta, F } = S.result;
      const findHtml = F.map((f) => `<div class="sfl-find sv${f.severity}">
        <div class="top"><span class="sev">${E(SEVERITY[f.severity][0])}</span><strong>${E(f.title)}</strong>
          <span class="muted">${E([f.site, f.sw].filter(Boolean).join(" · "))}</span></div>
        <div class="ev">${E(f.evidence)}</div><div class="act"><b>Recommended:</b> ${E(f.action)}</div></div>`).join("");
      const sitesHtml = R.sites.map((s) => {
        const t = s.tiles;
        return `<div class="sfl-site">
          <div class="sfl-head"><h2>${E(s.label)}</h2>
            <span class="sfl-badge lv${s.cat.level ?? 0}">${E(s.cat.label)}<small>${s.cat.index === null ? "" : `${s.cat.index}/100`}</small></span>
            <span class="sfl-prof">${E(s.profile)}</span></div>
          <div class="sfl-tiles">
            ${tile("Switches", t.switches)}${tile("MACs", fmtN(t.macs))}${tile("MAC moves/min", t.movesPerMin === null ? "-" : fmt1(t.movesPerMin))}
            ${tile("Roams/h", fmt1(t.roamsPerHour))}${tile("Wireless clients", fmtN(t.wireless))}${tile("Routes", fmtN(t.routes))}
            ${tile("Route changes", fmtN(t.routeChanges))}${tile("STP changes", fmtN(t.stpTc))}${tile("BUM % (max)", fmt1(t.bumPct))}
            ${tile("Peak uplink %", fmt1(t.peakUplink))}${tile("CPU % (max)", fmt1(t.cpu))}
          </div>
          <div class="sfl-dims">${DIMENSIONS.map((d) => dimCard(d.label, s.dims[d.key])).join("")}</div>
        </div>`;
      }).join("");
      const swTable = `<div class="res-scroll"><table class="ap-table"><thead><tr><th>Switch</th><th>Site</th><th>Busyness</th><th>Profile</th>
        ${DIMENSIONS.filter((d) => d.key !== "mobility").map((d) => `<th title="${E(d.label)}">${E(d.label)}</th>`).join("")}<th>CLI</th></tr></thead><tbody>
        ${R.switches.map((x) => `<tr><td>${E(x.sw.name)}${x.sw.members > 1 ? ` <span class="pill">VC · ${x.sw.members}</span>` : ""}</td>
          <td>${E(x.sw.site_name)}</td><td><span class="sfl-badge lv${x.cat.level ?? 0}" style="font-size:12px;padding:.15rem .55rem">${E(x.cat.label)}</span></td>
          <td style="min-width:200px">${E(x.profile)}${x.m.notes.length ? `<div class="sfl-note">${E(x.m.notes.join("; "))}</div>` : ""}</td>
          ${DIMENSIONS.filter((d) => d.key !== "mobility").map((d) => `<td title="${E(x.dims[d.key].why)}">${chip(x.scores[d.key])}</td>`).join("")}
          <td>${E(x.cli)}</td></tr>`).join("")}</tbody></table></div>
        <p class="sfl-note">Hover a rating for the numbers behind it (also in the Dimensions sheet).</p>`;
      const probs = meta.problems;
      b.innerHTML = `
        ${probs.some((p) => p.severe) ? `<div class="alert" style="margin:0">Some reads failed (${probs.filter((p) => p.severe).length} serious).
          The ratings use what was read; see <em>Problems</em> below and in the workbook.</div>` : ""}
        <p class="sfl-note">Snapshots ${fmt1(S.result.minutes)} min apart · history ${fmtDur(meta.lookbackSec)} · switch CLI ${E(meta.cli)}.
          Levels: ${LEVELS.map(E).join(" · ")}. Saved as ${E(S.pdf.name)} and ${E(S.file.name)}.</p>
        ${sitesHtml}
        <h3>Key findings</h3><div class="sfl-finds">${findHtml}</div>
        <h3>Switches</h3>${swTable}
        <details${R.moves.length ? " open" : ""}><summary>MAC moves (${R.moves.length})</summary>
          ${table(["Switch", "MAC", "VLAN", "Ports", "Moves", "Source"], R.moves)}</details>
        <details><summary>Busiest ports</summary>
          ${table(["Switch", "Port", "Usage", "Uplink", "Speed (Mbps)", "Rx Mbps", "Tx Mbps", "Util %", "Bcast pps", "BUM %", "MACs"], R.ports, 25)}</details>
        <details><summary>Route changes (${R.routes.filter((r) => r.Change).length})</summary>
          ${table(["Switch", "Table", "Protocol", "Routes (A)", "Routes (B)", "Change"], R.routes.filter((r) => r.Change))}</details>
        <details><summary>Mist events by type (${R.events.length})</summary>
          ${table(["Site", "Source", "Event type", "Bucket", "Lookback", "Window"], R.events)}</details>
        ${probs.length ? `<details><summary>Problems (${probs.length})</summary>
          ${table(["Snapshot", "Switch", "Source", "What Failed", "Error", "Effect"], probs, 100)}</details>` : ""}
        <p class="sfl-note">The PDF report, the workbook and the raw JSON list client MAC addresses: share them with care.</p>
        <div class="sfl-foot">
          <button class="btn btn-g" type="button" data-raw>Download raw JSON</button>
          <button class="btn btn-s" type="button" data-again>Measure again</button>
          <button class="btn btn-s" type="button" data-xlsx>Download .xlsx</button>
          <button class="btn btn-p" type="button" data-pdf>Download PDF report</button></div>`;
      b.querySelector("[data-pdf]").onclick = () => ctx.download(S.pdf.blob, S.pdf.name);
      b.querySelector("[data-xlsx]").onclick = () => ctx.download(S.file.blob, S.file.name);
      b.querySelector("[data-raw]").onclick = () => {
        const blob = new Blob([JSON.stringify(S.raw(), null, 1)], { type: "application/json" });
        ctx.download(blob, ctx.stampedName("mist_fabric_load_raw", siteLabel(), "json"));
      };
      b.querySelector("[data-again]").onclick = () => { S.result = null; go(3); };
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
