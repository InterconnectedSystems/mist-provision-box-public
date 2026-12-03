// Client Flow Explorer - a Mist Provision Box tool (read-only).
//
// Site first: every application at the site, as the APs and the WAN edge saw
// it. Pick one to list its live SRX sessions and the client MACs that used it;
// click a MAC to open that client in a pop-out tile.
//
// Site view (all GET, plus read-only `show` commands):
//   /sites/{site}/insights/top-app-by-bytes           apps through the APs (tx, rx, clients)
//   /sites/{site}/insights/device/{gateway}/top-app-by-bytes
//                                         apps through the WAN edge, with sessions,
//                                         policies and networks (a site-wide reply)
//   /sites/{site}/stats/apps/count?distinct=app       app counts, wired=true (WAN edge) / false
//   /sites/{site}/stats/apps/count?distinct=wcid&app= the client MACs of one app
//   /sites/{site}/clients|wired_clients|wan_clients/search
//                                         who each MAC is, and IP -> MAC for sessions
//   ctx.junosShow on an SRX               `show security flow session summary`, then the
//                                         whole table (`show security flow session`) up to
//                                         a limit; above it, `source-prefix` per client of
//                                         the picked app. Sessions are matched to an app by
//                                         the SRX's application name, else by port.
//
// The client pop-out: the network flows of one wireless or wired user: who
// they talk to, on which ports, how much each way, and which conversations
// look broken (traffic leaving with nothing coming back, TCP flows that never
// get past a handshake, SRX sessions with no reply).
//
// Where the pop-out's data comes from (all GET, plus read-only `show` commands):
//   /orgs/{org}/clients/search            wireless clients  (MAC, IP, username, hostname)
//   /orgs/{org}/wired_clients/search      wired clients and the switch port they sit on
//   /orgs/{org}/wan_clients/search        clients the WAN edge handed an address to
//   /orgs/{org}/nac_clients/search        NAC identity (username, VLAN, rule)
//   /sites/{site}/stats/devices           switches and gateways at the site; an AP's
//                                         LLDP neighbour is its uplink switch
//   /sites/{site}/devices/{switch}/flow_records/search
//                                         per-flow records seen by the switch (sFlow
//                                         sampled); both directions are queried, the
//                                         client as source and as destination
//   ctx.junosShow on an SRX               `show security flow session source-prefix`
//                                         and `destination-prefix`: live sessions,
//                                         policy, NAT and both wings' counters
//   /sites/{site}/stats/apps/count?device_mac={gateway}
//                                         SSR (and SRX) application visibility: the
//                                         gateway's apps, then which of them the
//                                         client's IP used (distinct=src_ip per app)
//   /sites/{site}/sle/gateway/{id}/metric/application_health/impacted-applications
//                                         apps the gateway saw degraded in the window
//   /const/insight_metrics, then /sites/{site}/insights/client/{mac}/{metric}
//                                         application metrics, for wireless clients
//   /sites/{site}/stats/clients/{mac}     the client's radio link: RSSI, SNR, retries
//   /sites/{site}/stats/ports/search      its switch port (or its AP's uplink port)
//   /sites/{site}/clients/{mac}/events, nac_clients/events/search,
//   wan_clients/events/search             auth, DHCP, roam and disconnect events, drawn
//                                         on the timeline against the flows
//   /sites/{site}/stats/calls/search, stats/calls/client/{mac}/troubleshoot
//                                         Teams / Zoom calls and Mist's view of their cause
//
// Worked out from the flows themselves: whether the essential services (DNS,
// DHCP, NTP, Kerberos, LDAP, RADIUS) answered; and, for a destination that does
// not answer, whether other clients on the same switch reach it ("only this
// client fails" or "fails for everyone"). Internal remote hosts are named from
// Mist's device and client records.
//
// The result is drawn on screen (full screen available, live refresh every
// minute); the .xlsx and .csv are saved only when a Download button is pressed.
//
// Where a wired client is plugged in, the access switch sees its traffic. A
// wireless client's traffic is bridged out of the AP, so the AP's uplink switch
// sees it (unless the WLAN is tunnelled to a Mist Edge). Tick "Every switch at
// the site" to also look on distribution and core switches.
//
// SSR: its per-session table (Mist's show_session), ping and traceroute exist
// only as commands whose answers stream back on a live channel that tools
// cannot open, so SSR coverage is application level: which apps the client
// used through the SSR, and whether the SSR saw those apps degraded.
//
// Built in. It imports nothing; the few helpers it needs are copied in below.
// The SRX session reads (ctx.junosShow) need an admin-level token; without one
// the tool carries on with Mist's REST app data.
//
// Fields follow Mist's API spec (2610.1.0); check them on live switches and
// gateways before trusting the flags.

// ---- Helpers copied in so the file stands alone -----------------------------

const hexMac = (raw) => String(raw ?? "").toLowerCase().replace(/[^0-9a-f]/g, "");
function formatMac(mac) {
  const n = hexMac(mac);
  return n.length === 12 ? n.match(/.{2}/g).join(":") : String(mac ?? "");
}
const mistDeviceId = (mac) => `00000000-0000-0000-1000-${hexMac(mac)}`;
const asList = (v) => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);

/** Unwrap Junos `| display json`: [{"data":"x"}] -> "x", one-element containers -> objects. */
export function junosJson(v) {
  if (Array.isArray(v)) {
    if (v.length === 1 && v[0] && typeof v[0] === "object" && !Array.isArray(v[0]) && "data" in v[0]
      && Object.keys(v[0]).every((k) => k === "data" || k === "attributes")) {
      const d = v[0].data;
      if (Array.isArray(d)) return d.length === 1 && d[0] === null ? true : d;
      if (typeof d === "string" && /^-?\d{1,18}$/.test(d.trim())) return Number(d.trim());
      return d;
    }
    const items = v.map(junosJson);
    return items.length === 1 && items[0] && typeof items[0] === "object" ? items[0] : items;
  }
  if (v && typeof v === "object") {
    const out = {};
    for (const [k, val] of Object.entries(v)) if (k !== "attributes") out[k] = junosJson(val);
    return out;
  }
  return v;
}

const WINDOWS = { "15m": 900, "1h": 3600, "6h": 6 * 3600, "1d": 86400 };
const DEFAULT_MAX_FLOWS = 5000;
const PAGE = 1000;
const MAX_CLIENTS = 5;          // identities followed when a name matches several
const MAX_SRX_IPS = 2;          // client addresses asked about on each SRX
const APP_METRIC_RE = /app/i;
const MAX_APP_METRICS = 3;
const MAX_GATEWAY_APPS = 25;    // a gateway's busiest apps checked for the client's IP
const MAX_PEER_CHECKS = 5;       // dead destinations checked against other clients
const MAX_NAME_LOOKUPS = 20;     // internal remote hosts looked up by IP
const MAX_CALL_DETAILS = 3;      // calls whose troubleshooting detail is read
const MAX_EMPTY_PROBES = 6;      // switches asked "do you have any flow records at all?"
const MAX_LINK_PORTS = 3;        // switch ports health-checked
const DEFAULT_MAX_SESSIONS = 5000;   // SRX sessions read per gateway in the site view
const MAX_APP_CLIENTS = 1000;    // client MACs listed per application
const MAX_EXPORT_APPS = 60;      // apps whose clients go into the .xlsx
const MAX_CATEGORY_APPS = 50;    // apps of one category whose clients are read
const MAX_LOOKUP_CLIENTS = 20;   // clients whose sessions are read one by one on a busy SRX
export const LIVE_SECS = 60;     // live refresh interval

/** Well-known service ports, used to name conversations and pick the server side. */
export const SERVICES = {
  tcp: {
    20: "FTP data", 21: "FTP", 22: "SSH", 23: "Telnet", 25: "SMTP", 53: "DNS", 80: "HTTP",
    88: "Kerberos", 110: "POP3", 135: "MS RPC", 139: "NetBIOS", 143: "IMAP", 389: "LDAP",
    443: "HTTPS", 445: "SMB", 465: "SMTPS", 587: "SMTP submission", 636: "LDAPS",
    993: "IMAPS", 995: "POP3S", 1433: "MS SQL", 1521: "Oracle", 1812: "RADIUS",
    2049: "NFS", 3268: "LDAP GC", 3306: "MySQL", 3389: "RDP", 5060: "SIP", 5061: "SIP TLS",
    5432: "PostgreSQL", 5985: "WinRM", 8080: "HTTP alt", 8443: "HTTPS alt", 9100: "Printing",
  },
  udp: {
    53: "DNS", 67: "DHCP", 68: "DHCP", 69: "TFTP", 123: "NTP", 137: "NetBIOS", 161: "SNMP",
    443: "QUIC", 500: "IKE", 514: "Syslog", 1812: "RADIUS", 1813: "RADIUS acct",
    1900: "SSDP", 3478: "STUN/Teams", 3479: "Teams", 3480: "Teams", 3481: "Teams",
    4500: "IPsec NAT-T", 5060: "SIP", 5353: "mDNS", 8801: "Zoom", 8802: "Zoom",
  },
};

export function serviceName(protocol, port) {
  const p = String(protocol || "").toLowerCase();
  return SERVICES[p]?.[Number(port)] || "";
}

/** "mac" | "ip" | "text" for what the user typed. */
export function classifyQuery(raw) {
  const s = String(raw ?? "").trim();
  if (!s) throw new Error("Enter a client MAC, IP address, username or hostname.");
  const hex = hexMac(s);
  if (/^(?:[0-9a-f]{2}[:.-]?){5}[0-9a-f]{2}$/i.test(s) || /^(?:[0-9a-f]{4}\.){2}[0-9a-f]{4}$/i.test(s)) {
    if (hex.length === 12) return { kind: "mac", value: hex };
  }
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(s) && s.split(".").every((o) => Number(o) <= 255)) return { kind: "ip", value: s };
  if (/^[0-9a-f:]+$/i.test(s) && s.includes(":") && s.split(":").length > 2) return { kind: "ip", value: s.toLowerCase() };
  return { kind: "text", value: s };
}

const arr = (v) => (v === undefined || v === null || v === "" ? [] : Array.isArray(v) ? v : [v]);
const resultsOf = (r) => (Array.isArray(r) ? r : Array.isArray(r?.results) ? r.results : []);
const numOr0 = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

/**
 * Merge the four client searches into one identity per MAC:
 *   { mac, siteId, kinds:Set, ips:Set, hostname, username, ssid, ap, vlans:Set,
 *     lastSeen, ports:[{switchMac, port, vlan}] }
 */
export function mergeIdentities({ wireless = [], wired = [], wan = [], nac = [] }) {
  const byMac = new Map();
  const get = (mac, siteId) => {
    const m = hexMac(mac);
    if (m.length !== 12) return null;
    let id = byMac.get(m);
    if (!id) {
      id = { mac: m, siteId: siteId || "", kinds: new Set(), ips: new Set(), vlans: new Set(),
        hostname: "", username: "", ssid: "", ap: "", lastSeen: 0, ports: [] };
      byMac.set(m, id);
    }
    if (!id.siteId && siteId) id.siteId = siteId;
    return id;
  };
  const seen = (id, t) => { if (numOr0(t) > id.lastSeen) id.lastSeen = numOr0(t); };
  const addIps = (id, ...lists) => { for (const l of lists) for (const ip of arr(l)) if (ip) id.ips.add(String(ip)); };

  for (const c of wireless) {
    const id = get(c.mac, c.site_id); if (!id) continue;
    id.kinds.add("wireless");
    addIps(id, c.last_ip, c.ip);
    id.hostname ||= c.last_hostname || arr(c.hostname)[0] || "";
    id.username ||= c.last_username || arr(c.username)[0] || "";
    id.ssid ||= c.last_ssid || arr(c.ssid)[0] || "";
    id.ap ||= hexMac(c.last_ap || arr(c.ap)[0] || "");
    for (const v of [c.last_vlan, ...arr(c.vlan)]) if (v !== undefined && v !== null && v !== "") id.vlans.add(String(v));
    seen(id, c.timestamp);
  }
  for (const c of wired) {
    const id = get(c.mac, c.site_id); if (!id) continue;
    id.kinds.add("wired");
    addIps(id, c.ip);
    id.hostname ||= c.dhcp_hostname || "";
    for (const v of arr(c.vlan)) id.vlans.add(String(v));
    const ports = arr(c.device_mac_port);
    for (const p of ports) {
      const sw = hexMac(p.device_mac);
      if (sw.length === 12 && p.port_id) id.ports.push({ switchMac: sw, port: p.port_id, vlan: p.vlan ?? "", since: numOr0(p.start || p.when) });
      if (p.ip) addIps(id, p.ip);
    }
    if (!ports.length) {
      arr(c.device_mac).forEach((sw, i) => {
        const m = hexMac(sw);
        if (m.length === 12) id.ports.push({ switchMac: m, port: arr(c.port_id)[i] || "", vlan: "", since: 0 });
      });
    }
    seen(id, c.timestamp);
  }
  for (const c of wan) {
    const id = get(c.mac, c.site_id); if (!id) continue;
    id.kinds.add("wan");
    id.network ||= c.network || "";
    addIps(id, c.last_ip, c.ip);
    id.hostname ||= c.last_hostname || arr(c.hostname)[0] || "";
    seen(id, c.timestamp);
  }
  for (const c of nac) {
    const id = get(c.mac, c.site_id); if (!id) continue;
    id.kinds.add("nac");
    addIps(id, c.last_client_ip, c.client_ip);
    id.username ||= c.last_username || arr(c.username)[0] || "";
    if (c.last_vlan !== undefined && c.last_vlan !== null) id.vlans.add(String(c.last_vlan));
    seen(id, c.timestamp);
  }
  return [...byMac.values()].sort((a, b) => b.lastSeen - a.lastSeen);
}

/**
 * One flow record seen from the client's side. `out` = the client sent it.
 * Returns null for a record that does not involve any of the client's IPs.
 */
export function orientFlow(r, clientIps) {
  const src = String(r.src_ip || ""), dst = String(r.dst_ip || "");
  let out;
  if (clientIps.has(src)) out = true;
  else if (clientIps.has(dst)) out = false;
  else return null;
  const sampling = Number(r.sampling_percentage);
  const scale = Number.isFinite(sampling) && sampling > 0 && sampling < 100 ? 100 / sampling : 1;
  const bytes = numOr0(r.total_bytes), pkts = numOr0(r.total_pkts);
  const duration = numOr0(r.duration) || Math.max(0, numOr0(r.end_time) - numOr0(r.start_time));
  return {
    out,
    switchMac: hexMac(r.device_mac),
    flowId: r.flow_id ?? "",
    protocol: String(r.protocol || "").toLowerCase(),
    localIp: out ? src : dst,
    localPort: numOr0(out ? r.src_port : r.dst_port),
    remoteIp: out ? dst : src,
    remotePort: numOr0(out ? r.dst_port : r.src_port),
    bytes, pkts,
    estBytes: Math.round(bytes * scale),
    estPkts: Math.round(pkts * scale),
    sampling: Number.isFinite(sampling) ? sampling : null,
    start: numOr0(r.start_time), end: numOr0(r.end_time) || numOr0(r.timestamp),
    duration,
    state: r.state || "",
    direction: r.direction || "",
  };
}

/** The same flow can be reported by the access and the uplink switch; keep one copy. */
export function dedupeFlows(flows) {
  const best = new Map();
  for (const f of flows) {
    const key = [f.protocol, f.out ? "o" : "i", f.localIp, f.localPort, f.remoteIp, f.remotePort, f.start].join("|");
    const prev = best.get(key);
    if (!prev) { best.set(key, { ...f, seenAt: new Set([f.switchMac]) }); continue; }
    prev.seenAt.add(f.switchMac);
    if (f.estBytes > prev.estBytes) Object.assign(prev, { ...f, seenAt: prev.seenAt });
  }
  return [...best.values()];
}

/**
 * Which end is the server: the side on a known service port, else the lower port.
 * Returns { servicePort, clientIsServer }.
 */
export function serverSide(f) {
  const remoteKnown = !!serviceName(f.protocol, f.remotePort);
  const localKnown = !!serviceName(f.protocol, f.localPort);
  if (remoteKnown && !localKnown) return { servicePort: f.remotePort, clientIsServer: false };
  if (localKnown && !remoteKnown) return { servicePort: f.localPort, clientIsServer: true };
  if (f.protocol !== "tcp" && f.protocol !== "udp") return { servicePort: 0, clientIsServer: false };
  return f.remotePort <= f.localPort
    ? { servicePort: f.remotePort, clientIsServer: false }
    : { servicePort: f.localPort, clientIsServer: true };
}

/**
 * Group flows into conversations (protocol, remote IP, service port) and flag
 * the ones that look broken. Flags only fire when no flow in the conversation
 * was sampled, since sampling can miss the return direction of a small flow.
 */
export function conversations(flows) {
  const by = new Map();
  for (const f of flows) {
    const { servicePort, clientIsServer } = serverSide(f);
    const key = `${f.protocol}|${f.remoteIp}|${servicePort}|${clientIsServer ? "s" : "c"}`;
    let c = by.get(key);
    if (!c) {
      c = { protocol: f.protocol, remoteIp: f.remoteIp, servicePort, clientIsServer,
        service: serviceName(f.protocol, servicePort), flows: 0, flowsOut: 0, flowsIn: 0,
        upBytes: 0, downBytes: 0, upPkts: 0, downPkts: 0, first: 0, last: 0, active: 0,
        sampled: false, switches: new Set(), shortTcp: 0 };
      by.set(key, c);
    }
    c.flows += 1;
    if (f.out) { c.flowsOut += 1; c.upBytes += f.estBytes; c.upPkts += f.estPkts; }
    else { c.flowsIn += 1; c.downBytes += f.estBytes; c.downPkts += f.estPkts; }
    if (f.start && (!c.first || f.start < c.first)) c.first = f.start;
    if (f.end > c.last) c.last = f.end;
    if (f.state === "active") c.active += 1;
    if (f.sampling !== null && f.sampling < 100) c.sampled = true;
    for (const s of f.seenAt || [f.switchMac]) c.switches.add(s);
    if (f.protocol === "tcp" && f.pkts > 0 && f.pkts <= 3) c.shortTcp += 1;
  }
  const out = [...by.values()];
  for (const c of out) {
    c.totalBytes = c.upBytes + c.downBytes;
    const span = Math.max(1, c.last - c.first);
    c.avgBps = Math.round((c.totalBytes * 8) / span);
    c.flags = [];
    // Broadcast and multicast (DHCP discover, mDNS, SSDP) never get a reply from that address.
    if (!c.sampled && (c.protocol === "tcp" || c.protocol === "udp") && ipScope(c.remoteIp) !== "multicast") {
      const initiatorPkts = c.clientIsServer ? c.downPkts : c.upPkts;
      const responderPkts = c.clientIsServer ? c.upPkts : c.downPkts;
      if (initiatorPkts > 0 && responderPkts === 0) c.flags.push("No return traffic");
      if (c.protocol === "tcp" && c.shortTcp > 0 && c.shortTcp === c.flows) c.flags.push("TCP never got past handshake");
      else if (c.protocol === "tcp" && c.shortTcp >= 3 && c.shortTcp >= c.flows / 2) c.flags.push("Many short TCP flows");
    }
  }
  return out.sort((a, b) => b.flags.length - a.flags.length || b.totalBytes - a.totalBytes);
}

/**
 * Why did a switch return no flows for the client? `inWindow` and `pastDay`
 * are unfiltered flow-record replies from that switch. Returns
 *   { state: "none" | "old" | "other-clients", total, sampling, talkers, text }
 */
export function diagnoseEmpty(inWindow, pastDay, clientIps, winKey) {
  const recs = resultsOf(inWindow), day = resultsOf(pastDay);
  const totalOf = (res, list) => (Number.isFinite(Number(res?.total)) ? Number(res.total) : list.length);
  const ips = [...clientIps].join(", ");
  if (!recs.length && !day.length) {
    return { state: "none", total: 0, sampling: null, talkers: [],
      text: "This switch has no flow records at all in the past day. Flow collection is not running on it (it may need newer firmware or the feature enabled), so the tool has nothing to read here." };
  }
  if (!recs.length) {
    const last = Math.max(...day.map((r) => numOr0(r.timestamp || r.end_time)));
    return { state: "old", total: totalOf(pastDay, day), sampling: null, talkers: [],
      text: `This switch has flow records in the past day (${totalOf(pastDay, day)}), but none in the past ${winKey}`
        + `${last ? `; the newest is from ${new Date(last * 1000).toLocaleString()}` : ""}. Try a longer window.` };
  }
  const samp = recs.map((r) => Number(r.sampling_percentage)).filter((n) => Number.isFinite(n));
  const sampling = samp.length ? Math.min(...samp) : null;
  const count = new Map();
  for (const r of recs) for (const ip of [r.src_ip, r.dst_ip]) if (ip) count.set(ip, (count.get(ip) || 0) + 1);
  const talkers = [...count.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([ip]) => ip);
  return { state: "other-clients", total: totalOf(inWindow, recs), sampling, talkers,
    text: `This switch has ${totalOf(inWindow, recs)} flow record(s) in the past ${winKey}, but none to or from ${ips}.`
      + (sampling !== null && sampling < 100 ? ` It samples ${sampling}% of packets (about 1 in ${Math.round(100 / sampling).toLocaleString()}), so a lightly used client can leave no record.` : "")
      + ` Addresses it does see: ${talkers.join(", ")}. Check the client's IP, try a longer window, or look on every switch.` };
}

export const convKey = (c) => `${c.protocol}|${c.remoteIp}|${c.servicePort}|${c.clientIsServer ? "s" : "c"}`;

/** "internal" (private, link-local, CGNAT), "multicast" (and broadcast) or "internet". */
export function ipScope(ip) {
  const s = String(ip || "").toLowerCase();
  if (s.includes(":")) {
    if (s.startsWith("ff")) return "multicast";
    if (/^f[cd]/.test(s) || /^fe[89ab]/.test(s) || s === "::1") return "internal";
    return "internet";
  }
  const o = s.split(".").map(Number);
  if (o.length !== 4 || o.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return "internet";
  if (s === "255.255.255.255" || (o[0] >= 224 && o[0] <= 239)) return "multicast";
  if (o[0] === 10 || o[0] === 127 || (o[0] === 172 && o[1] >= 16 && o[1] <= 31) || (o[0] === 192 && o[1] === 168)
    || (o[0] === 169 && o[1] === 254) || (o[0] === 100 && o[1] >= 64 && o[1] <= 127)) return "internal";
  return "internet";
}

/** The services almost every application depends on, and the ports they use. */
// Built through ess() so the toolbox's install check, which takes the first
// literal name in the file as the tool's name, does not read "DNS".
const ess = (name, ports, why) => ({ name, ports, why });
export const ESSENTIALS = [
  ess("DNS", [53], "names do not resolve, so every app looks down"),
  ess("DHCP", [67, 68], "the client cannot get or renew its address"),
  ess("NTP", [123], "a wrong clock breaks certificates and Kerberos"),
  ess("Kerberos", [88], "domain sign-in and single sign-on fail"),
  ess("LDAP", [389, 636, 3268], "directory lookups and group policy fail"),
  ess("RADIUS", [1812, 1813], "network authentication fails"),
];

/**
 * Did the essential services answer? One entry per service:
 *   { name, why, status: "ok" | "fail" | "partial" | "unknown" | "none", servers, flows, detail }
 * "unknown" = only sampled flows, where a missing reply proves nothing.
 */
export function essentialServices(convs) {
  return ESSENTIALS.map((e) => {
    const mine = convs.filter((c) => !c.clientIsServer && e.ports.includes(Number(c.servicePort)));
    const flows = mine.reduce((n, c) => n + c.flows, 0);
    const base = { name: e.name, why: e.why, flows, servers: [...new Set(mine.map((c) => c.remoteIp))] };
    if (!mine.length) return { ...base, status: "none", detail: "No " + e.name + " traffic from the client in the window." };
    if (e.name === "DHCP") {
      const answered = mine.some((c) => c.downPkts > 0);
      const sampled = mine.every((c) => c.sampled);
      return { ...base, status: answered ? "ok" : sampled ? "unknown" : "fail",
        detail: answered ? "A DHCP server answered." : sampled ? "Only sampled flows; a reply may have been missed." : "Requests seen, no answer from any DHCP server." };
    }
    const unicast = mine.filter((c) => ipScope(c.remoteIp) !== "multicast");
    const judged = unicast.filter((c) => !c.sampled);
    if (!judged.length) return { ...base, status: "unknown", detail: "Only sampled flows; a missing reply proves nothing." };
    const dead = judged.filter((c) => c.flags.includes("No return traffic"));
    const servers = (list) => list.map((c) => c.remoteIp).join(", ");
    if (!dead.length) return { ...base, status: "ok", detail: "Answered by " + servers(judged) + "." };
    if (dead.length === judged.length) return { ...base, status: "fail", detail: "No answer from " + servers(dead) + "." };
    return { ...base, status: "partial", detail: "No answer from " + servers(dead) + "; " + servers(judged.filter((c) => !dead.includes(c))) + " answered." };
  });
}

const RANK = { crit: 0, warn: 1, good: 2, "": 3 };
const grade = (v, good, warn, higherBetter) => (!Number.isFinite(v) ? ""
  : higherBetter ? (v >= good ? "good" : v >= warn ? "warn" : "crit") : (v <= good ? "good" : v <= warn ? "warn" : "crit"));

/** Graded facts about a wireless client's radio link, from stats/clients/{mac}. */
export function wifiHealth(st) {
  if (!st || typeof st !== "object") return [];
  const n = (v) => (v === null || v === undefined || v === "" ? NaN : Number(v));
  const pct = (a, b) => (n(b) > 0 && Number.isFinite(n(a)) ? Math.round((1000 * n(a)) / n(b)) / 10 : NaN);
  const txRetry = pct(st.tx_retries, st.tx_pkts), rxRetry = pct(st.rx_retries, st.rx_pkts);
  const out = [
    { label: "RSSI", value: Number.isFinite(n(st.rssi)) ? n(st.rssi) + " dBm" : "", level: grade(n(st.rssi), -65, -75, true) },
    { label: "SNR", value: Number.isFinite(n(st.snr)) ? n(st.snr) + " dB" : "", level: grade(n(st.snr), 25, 15, true) },
    { label: "Tx retries", value: Number.isFinite(txRetry) ? txRetry + " %" : "", level: grade(txRetry, 10, 30, false) },
    { label: "Rx retries", value: Number.isFinite(rxRetry) ? rxRetry + " %" : "", level: grade(rxRetry, 10, 30, false) },
    { label: "Tx rate", value: Number.isFinite(n(st.tx_rate)) ? n(st.tx_rate) + " Mbps" : "", level: "" },
    { label: "Rx rate", value: Number.isFinite(n(st.rx_rate)) ? n(st.rx_rate) + " Mbps" : "", level: "" },
    { label: "Band", value: st.band ? st.band + " GHz" + (st.channel ? " · ch " + st.channel : "") : "", level: "" },
    { label: "Wi-Fi", value: st.proto ? "802.11" + st.proto : "", level: "" },
    { label: "Idle", value: Number.isFinite(n(st.idle_time)) ? Math.round(n(st.idle_time)) + " s" : "", level: "" },
  ];
  return out.filter((r) => r.value !== "");
}

/** Graded facts about a switch port, from stats/ports/search. */
export function portHealth(p) {
  if (!p || typeof p !== "object") return [];
  const out = [
    { label: "Link", value: p.up === false ? "Down" : p.up === true ? "Up" : "", level: p.up === false ? "crit" : p.up === true ? "good" : "" },
    { label: "Speed", value: p.speed ? (p.speed >= 1000 ? p.speed / 1000 + " G" : p.speed + " M") : "", level: p.speed && p.speed < 100 ? "warn" : "" },
    { label: "Duplex", value: p.full_duplex === false ? "Half" : p.full_duplex === true ? "Full" : "", level: p.full_duplex === false ? "crit" : "" },
    { label: "Rx errors", value: Number.isFinite(Number(p.rx_errors)) ? Number(p.rx_errors).toLocaleString() : "", level: Number(p.rx_errors) > 0 ? "warn" : "" },
    { label: "Tx errors", value: Number.isFinite(Number(p.tx_errors)) ? Number(p.tx_errors).toLocaleString() : "", level: Number(p.tx_errors) > 0 ? "warn" : "" },
    { label: "STP", value: p.stp_state || "", level: /block|disabled/.test(String(p.stp_state)) ? "crit" : "" },
    { label: "Auth", value: p.auth_state || "", level: p.auth_state === "held" ? "crit" : p.auth_state === "authenticating" ? "warn" : "" },
    { label: "PoE", value: p.poe_on ? (Number.isFinite(Number(p.power_draw)) ? Number(p.power_draw) + " W" : "on") : "", level: "" },
    { label: "Last flap", value: Number(p.last_flapped) > 0 ? new Date(Number(p.last_flapped) * 1000).toLocaleString() : "", level: "" },
  ];
  return out.filter((r) => r.value !== "");
}

export const worstLevel = (rows) => rows.map((r) => r.level).sort((a, b) => RANK[a || ""] - RANK[b || ""])[0] || "";

/** "crit" for failures, "good" for successes, "" for the rest (roams, DHCP, info). */
export function eventLevel(type, text) {
  const s = String(type || "") + " " + String(text || "");
  if (/FAIL|DENY|DENIED|REJECT|TIMEOUT|DEAUTH|DISASSOC|ERROR|BLOCKED|EXCESSIVE|BAD_|INCORRECT/i.test(s)) return "crit";
  if (/(PATH|PORT|PEER)_(DOWN|REMOVE)\b/i.test(String(type))) return "crit";
  if (/(PATH|PORT|PEER)_(UP|ADD)\b/i.test(String(type))) return "good";
  if (/SUCCESS|PERMIT|ASSOCIATION$|AUTHORIZED|GATEWAY_ARP|DNS_OK|DHCP_ACK|IP_ASSIGNED/i.test(s) && !/DIS/i.test(String(type))) return "good";
  return "";
}

/** Wireless, NAC and WAN client events as one time-ordered list of { t, source, type, text, level }. */
/** Failure events in the window, split into the client's own and the WAN edge's path events. */
export function failureEvents(events, now, winS) {
  const bad = events.filter((e) => e.level === "crit" && e.t >= now - winS);
  return { client: bad.filter((e) => e.source !== "WAN path"), path: bad.filter((e) => e.source === "WAN path") };
}

/**
 * True when the client has no flow source at all: no flows, no SRX sessions,
 * no switch that collects flow records for other clients, and no SRX. Zeros
 * would then say "no traffic" when the truth is "no way to see it".
 */
export function noFlowSource(m) {
  return !m.flows.length && !m.sessions.length
    && !m.points.some((p) => p.flows || (p.probe && p.probe.state === "other-clients"))
    && !m.gateways.some((g) => g.kind === "SRX");
}

export function mergeEvents({ wireless = [], nac = [], wan = [], path = [] }) {
  const out = [];
  const tOf = (e) => {
    const n = Number(e.timestamp);
    if (Number.isFinite(n) && n > 0) return n >= 1e11 ? n / 1000 : n;
    const d = Date.parse(e.When || e.when || "");
    return Number.isFinite(d) ? d / 1000 : 0;
  };
  for (const e of wireless) out.push({ t: tOf(e), source: "Wi-Fi", type: String(e.type || ""), text: e.text || [e.ssid, e.band && e.band + " GHz"].filter(Boolean).join(" · ") });
  for (const e of nac) out.push({ t: tOf(e), source: "NAC", type: String(e.type || ""), text: e.text || [e.username, e.auth_type, e.vlan && "VLAN " + e.vlan].filter(Boolean).join(" · ") });
  for (const e of wan) out.push({ t: tOf(e), source: "WAN edge", type: String(e.ev_type || e.type || ""), text: e.text || "" });
  for (const e of path) {
    out.push({ t: tOf(e), source: "WAN path", type: String(e.type || ""),
      text: e.text || [e.port_id, arr(e.policy).join(", "), e.vpn_name, e.vpn_path].filter(Boolean).join(" · ") });
  }
  for (const e of out) e.level = eventLevel(e.type, e.text);
  return out.filter((e) => e.t > 0).sort((a, b) => a.t - b.t);
}

/**
 * Is a dead destination dead for everyone? `records` are flow records to and
 * from `remote` on the service port, from the client's own switch.
 *   { tried, answered, verdict: "only-this-client" | "everyone" | "no-one-else" }
 */
export function peerVerdict(records, clientIps, remote) {
  const tried = new Set(), answered = new Set();
  for (const r of records) {
    const src = String(r.src_ip || ""), dst = String(r.dst_ip || "");
    if (dst === remote && src && !clientIps.has(src)) tried.add(src);
    if (src === remote && dst && !clientIps.has(dst) && Number(r.total_pkts) > 0) answered.add(dst);
  }
  const verdict = answered.size ? "only-this-client" : tried.size ? "everyone" : "no-one-else";
  return { tried: tried.size, answered: answered.size, verdict };
}

const CALL_GROUPS = [
  [/^(wan_|site_wan)/, "WAN"],
  [/^client_(cpu|vpn)/, "Client device"],
  [/^(radio_|ap_|client_)/, "Wi-Fi"],
  [/^site_num/, "Site load"],
];

/**
 * The largest factors in Mist's call troubleshooting reply, summed over its
 * samples: [{ name, group, value }], biggest first.
 */
export function callFactors(res, top = 3) {
  const sums = new Map();
  for (const r of resultsOf(res)) {
    for (const [k, v] of Object.entries(r || {})) {
      if (k === "timestamp" || k === "expected" || typeof v !== "number" || !Number.isFinite(v)) continue;
      sums.set(k, (sums.get(k) || 0) + v);
    }
  }
  return [...sums.entries()].filter(([, v]) => v !== 0).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).slice(0, top)
    .map(([name, value]) => ({ name, value: Math.round(value * 100) / 100, group: CALL_GROUPS.find(([re]) => re.test(name))?.[1] || "Other" }));
}

/**
 * Sessions out of `show security flow session … | display json`, raw or
 * unwrapped, across cluster nodes. Each wing: In = as the client sent it,
 * Out = the reply (after NAT).
 */
export function srxSessions(json) {
  const root = junosJson(json);
  const found = [];
  const walk = (v) => {
    if (!v || typeof v !== "object") return;
    if (Array.isArray(v)) { v.forEach(walk); return; }
    for (const [k, val] of Object.entries(v)) {
      if (k === "flow-session") found.push(...asList(val));
      else walk(val);
    }
  };
  walk(root);
  return found.filter((s) => s && typeof s === "object").map((s) => {
    const wings = asList(s["flow-information"]);
    const inW = wings.find((w) => /^in/i.test(String(w.direction))) || wings[0] || {};
    const outW = wings.find((w) => /^out/i.test(String(w.direction))) || wings[1] || {};
    const appKey = Object.keys(s).find((k) => /application/i.test(k));
    return {
      id: s["session-identifier"] ?? "",
      policy: s.policy ?? "",
      state: s["session-state"] ?? s["session-flag"] ?? "",
      timeout: s.timeout ?? "",
      app: appKey ? String(s[appKey]) : "",
      protocol: inW.protocol ?? "",
      src: inW["source-address"] ?? "", srcPort: inW["source-port"] ?? "",
      dst: inW["destination-address"] ?? "", dstPort: inW["destination-port"] ?? "",
      inIf: inW["interface-name"] ?? "", outIf: outW["interface-name"] ?? "",
      natSrc: outW["destination-address"] ?? "", natSrcPort: outW["destination-port"] ?? "",
      fwdBytes: numOr0(inW["byte-cnt"]), fwdPkts: numOr0(inW["pkt-cnt"]),
      revBytes: numOr0(outW["byte-cnt"]), revPkts: numOr0(outW["pkt-cnt"]),
    };
  });
}

/** Best-effort rows from an application insight metric, whatever shape it comes in. */
export function appRows(metric, res) {
  const rows = [];
  for (const r of resultsOf(res)) {
    if (r && typeof r === "object" && !Array.isArray(r)) {
      const name = r.app || r.name || r.key || r.application || "";
      // Live Mist replies carry total_bytes, rx_bytes and tx_bytes per app.
      const value = r.total_bytes ?? r.bytes ?? r.value ?? r.total ?? r.count ?? r.num_client ?? "";
      rows.push({ metric, app: String(name), value, rx: numOr0(r.rx_bytes), tx: numOr0(r.tx_bytes), detail: JSON.stringify(r).slice(0, 300) });
    }
  }
  if (!rows.length && res && typeof res === "object" && !Array.isArray(res.results)) {
    for (const [k, v] of Object.entries(res)) {
      if (["start", "end", "interval", "limit", "page", "rt"].includes(k)) continue;
      rows.push({ metric, app: k, value: typeof v === "object" ? "" : v, detail: JSON.stringify(v).slice(0, 300) });
    }
  }
  return rows;
}

/**
 * Rows of a /count reply as [{ value, count }], `value` taken from the distinct
 * field (Mist echoes it under its own name).
 */
export function countRows(res, field) {
  return resultsOf(res)
    .map((r) => ({ value: String(r?.[field] ?? Object.entries(r || {}).find(([k]) => k !== "count")?.[1] ?? ""), count: numOr0(r?.count) }))
    .filter((r) => r.value)
    .sort((a, b) => b.count - a.count);
}

/**
 * Applications a client used through the WAN edge. Mist ignores a client IP or
 * MAC filter on app counts, but it does group by client: so ask for the site's
 * WAN-edge apps (wired=true), then for the clients of each of the busiest, and
 * keep the apps whose client list holds one of the client's MACs. Returns
 * { apps: [{ app, clientCount, siteCount }], checked, of }.
 */
export async function gatewayAppsForClient(ctx, siteId, clientMacs, maxApps = MAX_GATEWAY_APPS) {
  const base = `/sites/${siteId}/stats/apps/count`;
  const all = countRows(await ctx.mistGet(base, { distinct: "app", wired: true, limit: 1000 }), "app");
  const top = all.slice(0, maxApps);
  const apps = [];
  await ctx.pool(ctx.POOL_LIMIT, top.map((a) => async () => {
    if (ctx.signal?.aborted) return;
    const clients = countRows(await ctx.mistGet(base, { distinct: "wcid", app: a.value, wired: true, limit: 1000 }), "mac");
    const mine = clients.filter((r) => clientMacs.has(hexMac(r.value)));
    if (mine.length) apps.push({ app: a.value, clientCount: mine.reduce((n, r) => n + r.count, 0), siteCount: a.count });
  }));
  apps.sort((x, y) => y.clientCount - x.clientCount);
  return { apps, checked: top.length, of: all.length };
}

/**
 * WAN path usage rows (wan_usages/search) folded to one row per network and
 * policy: { tenant, policy, ports, paths, weight }.
 */
export function wanUsage(rows) {
  const by = new Map();
  for (const r of rows) {
    const key = `${r.tenant || ""}|${r.policy || ""}`;
    const u = by.get(key) || { tenant: String(r.tenant || ""), policy: String(r.policy || ""), ports: new Set(), paths: new Set(), weight: new Set() };
    if (r.port_id) u.ports.add(String(r.port_id));
    if (r.vpn_name || r.path_type) u.paths.add(String(r.vpn_name || r.path_type));
    if (r.path_weight !== undefined && r.path_weight !== null && r.path_weight !== "") u.weight.add(String(r.path_weight));
    by.set(key, u);
  }
  return [...by.values()].map((u) => ({ tenant: u.tenant, policy: u.policy, ports: [...u.ports].sort().join(", "),
    paths: [...u.paths].join(", "), weight: [...u.weight].join(", ") }))
    .sort((a, b) => a.tenant.localeCompare(b.tenant) || a.policy.localeCompare(b.policy));
}

/** Impacted-applications rows of a gateway's application_health SLE. */
export function impactedApps(res) {
  return asList(res?.apps).map((a) => ({
    app: String(a.app || a.name || ""), name: String(a.name || a.app || ""),
    degraded: numOr0(a.degraded), total: numOr0(a.total),
    pct: numOr0(a.total) ? Math.round((1000 * numOr0(a.degraded)) / numOr0(a.total)) / 10 : 0,
  })).filter((a) => a.app);
}

// ---- Site view: applications, their sessions and their clients ---------------

export const UNMATCHED = "__unmatched";

/** An application name reduced for matching: "junos:HTTPS" and "HTTPS" -> "https". */
export function normAppName(s) {
  return String(s ?? "").toLowerCase().replace(/^junos[:-]/, "").replace(/[^a-z0-9]/g, "");
}

// ---- Application categories -------------------------------------------------
// Mist ignores stats/apps/count?distinct=category (it groups by AP instead), so
// an app's category comes from joining its name against Mist's own lists:
// /const/applications ({ key, name, category, group }) and /const/app_categories
// ({ key, display, includes, filters: { srx, ssr } }).

export const UNCATEGORIZED = "Uncategorized";

/** A const list as an array of objects, whether Mist sent a list or an object keyed by name. */
export function constList(data) {
  if (Array.isArray(data)) return data.filter((x) => x && typeof x === "object");
  if (data && typeof data === "object") {
    for (const k of ["results", "data", "items"]) if (Array.isArray(data[k])) return constList(data[k]);
    return Object.entries(data).filter(([, v]) => v && typeof v === "object").map(([key, v]) => ({ key, ...v }));
  }
  return [];
}

/** Lookups for categoryOf: { cats: Map(key -> {key, display}), byName: Map(norm -> app), bySig: Map(norm -> catKey) }. */
export function appCategoryIndex(categories, applications) {
  const cats = new Map(), byName = new Map(), bySig = new Map();
  for (const c of constList(categories)) {
    const key = String(c.key || c.name || ""); if (!key) continue;
    cats.set(key, { key, display: String(c.display || key) });
    for (const sig of [...arr(c.filters?.srx), ...arr(c.filters?.ssr)]) { const n = normAppName(sig); if (n && !bySig.has(n)) bySig.set(n, key); }
  }
  for (const a of constList(applications)) {
    for (const n of [a.name, a.key].map(normAppName)) if (n && !byName.has(n)) byName.set(n, a);
  }
  return { cats, byName, bySig };
}

/**
 * App -> category as the WAN edge itself grouped them, from
 * insights/device/{gateway}/top-grouped-apps: rows of { category, apps: [{ app, ... }] }.
 * Confirmed live on an SSR1300 (26 fine categories) and an SRX340 (8 coarse AppID
 * groups such as Web, Messaging, Infrastructure). "Uncategorized" is skipped.
 */
export function groupedCategoryMap(res) {
  // An app can sit in several groups (an SRX340 put "Internet" under five), so
  // it goes to the group where it carried the most bytes.
  const best = new Map();
  for (const r of resultsOf(res)) {
    const cat = String(r?.category || "").replace(/^<|>$/g, "").trim();
    if (!cat || /^uncategori[sz]ed$/i.test(cat)) continue;
    for (const a of arr(r.apps)) {
      const n = normAppName(a && typeof a === "object" ? a.app : a);
      if (!n) continue;
      const bytes = a && typeof a === "object" ? numOr0(a.total_bytes) || numOr0(a.rx_bytes) + numOr0(a.tx_bytes) : 0;
      const prev = best.get(n);
      if (!prev || bytes > prev.bytes) best.set(n, { cat, bytes });
    }
  }
  return new Map([...best.entries()].map(([n, v]) => [n, v.cat]));
}

/** The category of one app name: { key, name, via: "WAN edge" | "app list" | "signature" | "" }. */
export function categoryOf(app, idx) {
  const n = normAppName(app);
  const g = idx.grouped && idx.grouped.get(n);
  if (g) return { key: g, name: g, via: "WAN edge" };
  const a = idx.byName.get(n);
  if (a && (a.category || a.group)) {
    const key = String(a.category || a.group);
    return { key, name: idx.cats.get(key)?.display || String(a.group || key), via: "app list" };
  }
  const sig = idx.bySig.get(n);
  if (sig) return { key: sig, name: idx.cats.get(sig)?.display || sig, via: "signature" };
  return { key: "", name: UNCATEGORIZED, via: "" };
}

/**
 * One row per category, from apps that carry `category` (a category name):
 *   { name, apps: [app rows], up, down, total, degraded }
 * Busiest first; Uncategorized last.
 */
export function categoryRows(apps) {
  const by = new Map();
  for (const a of apps) {
    if (a.other) continue;
    const name = a.category || UNCATEGORIZED;
    let r = by.get(name);
    if (!r) { r = { name, apps: [], up: 0, down: 0, total: 0, degraded: 0 }; by.set(name, r); }
    r.apps.push(a); r.up += a.up; r.down += a.down; r.total += a.total;
    if (a.degraded && a.degraded.degraded > 0) r.degraded++;
  }
  for (const r of by.values()) r.apps.sort((p, q) => q.total - p.total);
  return [...by.values()].sort((p, q) => (p.name === UNCATEGORIZED) - (q.name === UNCATEGORIZED) || q.total - p.total || q.apps.length - p.apps.length);
}

/**
 * The clients of a category, from each of its apps' client lists
 * (`perApp`: [{ app, clients: [{ mac, count }] }]):
 *   [{ mac, count, apps: [app names] }], most apps first.
 */
export function mergeCategoryClients(perApp) {
  const by = new Map();
  for (const { app, clients } of perApp) {
    for (const c of clients || []) {
      if (!c.mac) continue;
      const r = by.get(c.mac) || { mac: c.mac, count: 0, apps: [] };
      r.count += numOr0(c.count);
      if (!r.apps.includes(app)) r.apps.push(app);
      by.set(c.mac, r);
    }
  }
  return [...by.values()].sort((p, q) => q.apps.length - p.apps.length || q.count - p.count);
}

/**
 * One row per application at the site, from the AP side (site insight), the
 * WAN edge side (device insight) and the app counts:
 *   { key, app, wifi, wan, up, down, total, clients, ips, activeSess, newSess,
 *     policies, networks, services, wiredCount, wirelessCount, degraded }
 * Bytes come from whichever side saw more of the app; the two are not added,
 * since a wireless client's internet traffic crosses both.
 */
export function mergeSiteApps(siteRows = [], gwRows = [], counts = {}, degraded = new Map()) {
  const by = new Map();
  const get = (name) => {
    const key = normAppName(name);
    if (!key) return null;
    let r = by.get(key);
    if (!r) {
      r = { key, app: String(name), wifiName: "", wanName: "", wifi: false, wan: false, up: 0, down: 0, total: 0, clients: 0, ips: 0,
        activeSess: 0, newSess: 0, policies: [], networks: [], services: [], wiredCount: 0, wirelessCount: 0, degraded: null };
      by.set(key, r);
    }
    return r;
  };
  const take = (r, x) => {
    const total = numOr0(x.total_bytes) || numOr0(x.rx_bytes) + numOr0(x.tx_bytes);
    if (total > r.total) { r.total = total; r.up = numOr0(x.tx_bytes); r.down = numOr0(x.rx_bytes); }
    r.clients = Math.max(r.clients, numOr0(x.num_clients));
  };
  // Mist matches app= filters on the exact name, and the AP side and the WAN
  // edge spell apps differently ("Microsoft" / "MICROSOFT"): keep each side's own.
  for (const x of siteRows) { const r = x && get(x.app); if (!r) continue; r.wifi = true; r.wifiName ||= String(x.app); take(r, x); }
  for (const x of gwRows) {
    const r = x && get(x.app); if (!r) continue;
    r.wan = true; r.wanName ||= String(x.app); take(r, x);
    r.ips = Math.max(r.ips, numOr0(x.num_ips));
    r.activeSess += numOr0(x.active_sessions); r.newSess += numOr0(x.new_sessions);
    for (const [k, f] of [["policies", "policies"], ["networks", "networks"], ["services", "services"]]) {
      for (const v of arr(x[f])) if (v && !r[k].includes(String(v))) r[k].push(String(v));
    }
  }
  for (const [map, field, side] of [[counts.wired, "wiredCount", "wan"], [counts.wireless, "wirelessCount", "wifi"]]) {
    for (const [name, n] of map || []) {
      const r = get(name); if (!r) continue;
      r[field] = numOr0(n); r[side] = true;
      if (side === "wan") r.wanName ||= String(name); else r.wifiName ||= String(name);
    }
  }
  for (const r of by.values()) {
    const d = degraded.get(r.key);
    if (d) r.degraded = { pct: d.pct, total: d.total, degraded: d.degraded };
  }
  return [...by.values()].sort((a, b) => b.total - a.total || (b.wiredCount + b.wirelessCount) - (a.wiredCount + a.wirelessCount));
}

/**
 * The stats/apps/count queries that list one app's clients, each side under its
 * own spelling: { app, wan, params }. AP side: no "wired" parameter (live,
 * wired=false returns the WAN edge's data). WAN edge side: wired=true.
 */
export function clientQueries(a, hasGateway) {
  const out = [];
  if (a.wan && hasGateway) out.push({ app: a.wanName || a.app, wan: true, params: { app: a.wanName || a.app, wired: true } });
  if (a.wifi || !hasGateway) out.push({ app: a.wifiName || a.app, wan: false, params: { app: a.wifiName || a.app } });
  return out;
}

/** Client IP -> MAC, from merged identities (the most recently seen client wins). */
export function ipMacIndex(identities) {
  const out = new Map();
  for (const i of identities) for (const ip of i.ips) if (!out.has(ip)) out.set(ip, i.mac);
  return out;
}

/**
 * The application a session belongs to: the SRX's own application name, else
 * the service its destination port is known for, matched against the site's
 * apps by name. Returns { byApp: Map(appKey -> sessions), unmatched: sessions }.
 * Each session gets `appKey` (or UNMATCHED) and `matchedBy`.
 */
export function matchSessionsToApps(sessions, apps) {
  const keys = apps.map((a) => a.key).filter((k) => k && k !== UNMATCHED);
  const find = (name) => {
    const n = normAppName(name);
    if (!n || n === "none" || n === "unknown") return keys.find((k) => k === n) || "";
    return keys.find((k) => k === n) || keys.find((k) => n.length >= 4 && k.length >= 4 && (k.includes(n) || n.includes(k))) || "";
  };
  const byApp = new Map(), unmatched = [];
  for (const s of sessions) {
    let key = find(s.app), by = "SRX application";
    if (!key) { key = find(serviceName(s.protocol, s.dstPort)); by = "port"; }
    s.appKey = key || UNMATCHED;
    s.matchedBy = key ? by : "";
    if (key) { if (!byApp.has(key)) byApp.set(key, []); byApp.get(key).push(s); } else unmatched.push(s);
  }
  return { byApp, unmatched };
}

/** Live session count from `show security flow session summary`, or null. */
export function sessionCount(json) {
  let best = null;
  const walk = (v) => {
    if (!v || typeof v !== "object") return;
    if (Array.isArray(v)) { v.forEach(walk); return; }
    for (const [k, val] of Object.entries(v)) {
      if (/^(active|valid)-sessions$|sessions-in-use/i.test(k) && Number.isFinite(Number(val))) best = Math.max(best ?? 0, Number(val));
      else walk(val);
    }
  };
  walk(junosJson(json));
  return best;
}

function fmtBytesShort(n) {
  const v = Number(n) || 0;
  if (v >= 1e9) return `${(v / 1e9).toFixed(2)} GB`;
  if (v >= 1e6) return `${(v / 1e6).toFixed(1)} MB`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(1)} kB`;
  return `${v} B`;
}
function fmtBps(n) {
  const v = Number(n) || 0;
  if (v >= 1e6) return `${(v / 1e6).toFixed(2)} Mbps`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(1)} kbps`;
  return `${v} bps`;
}

// ---- The on-screen view ---------------------------------------------------------
//
// Drawn in the same style as Flow Path Analyzer: cards with numbered titles,
// a verdict box, coloured tiles, hop boxes with a coloured left edge, and the
// toolbox's own table and pill styles and colour variables. Nothing is saved
// until the user presses a Download button.

const SVG_NS = "http://www.w3.org/2000/svg";
const PANEL = "margin-top:1rem;";
const TITLE = "font-weight:600;font-size:1.02rem;margin:0 0 .85rem 0;";
const HINT = "font-size:12px;margin-top:.6rem;";
const EMPTY = "font-size:13px;font-style:italic;padding:.4rem 0;";
const CAPS = "font-size:11px;text-transform:uppercase;letter-spacing:.04em;";
const CLIP = "overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;";
const CELL = "white-space:nowrap;padding-right:1rem;";
const NUMS = "font-variant-numeric:tabular-nums;";
const tint = (colour, pct) => "color-mix(in oklab, var(--" + colour + ") " + pct + "%, transparent)";
const UP_COLOUR = "var(--accent)";
const DOWN_COLOUR = "var(--occ-ext)";

// Small DOM builder. Text always goes in through textContent, never as HTML.
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null) continue;
    if (k === "text") el.textContent = String(v);
    else if (k === "style") el.style.cssText = v;
    else if (k === "on") for (const [ev, fn] of Object.entries(v)) el.addEventListener(ev, fn);
    else el[k] = v;
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid === undefined || kid === null || kid === false) continue;
    el.appendChild(typeof kid === "string" ? document.createTextNode(kid) : kid);
  }
  return el;
}

// The same for SVG: attributes, plus `text`, `title` (hover text) and `on`.
function sv(tag, attrs, ...kids) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null) continue;
    if (k === "text") el.textContent = String(v);
    else if (k === "title") { const t = document.createElementNS(SVG_NS, "title"); t.textContent = String(v); el.appendChild(t); }
    else if (k === "on") for (const [ev, fn] of Object.entries(v)) el.addEventListener(ev, fn);
    else el.setAttribute(k, String(v));
  }
  for (const kid of kids.flat(Infinity)) if (kid) el.appendChild(kid);
  return el;
}

function clear(el, ...kids) {
  while (el.firstChild) el.removeChild(el.firstChild);
  for (const kid of kids.flat(Infinity)) if (kid) el.appendChild(kid);
}

const plural = (n, word) => n + " " + word + (n === 1 ? "" : "s");
const fmtInt = (v) => (Number.isFinite(Number(v)) ? Math.round(Number(v)).toLocaleString() : "");
const clockOf = (epochS) => new Date(epochS * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const step = (n, text) => [h("span", { className: "accent", text: n + "  " }), text];

function tile(value, label, colour) {
  return h("div", { style: "border:1px solid var(--border);border-top:4px solid " + colour + ";border-radius:6px;padding:8px 10px;" },
    h("b", { style: "display:block;font-size:22px;" + NUMS, text: value }),
    h("span", { className: "muted", style: "font-size:12px;", text: label }));
}

function card(title, ...body) {
  return h("div", { className: "card", style: PANEL }, h("div", { style: TITLE }, title), body);
}

/** "crit" | "warn" | "" for a conversation's flags. */
export function convLevel(c) {
  if (!c.flags.length) return "";
  return c.flags.some((f) => /No return|never/.test(f)) ? "crit" : "warn";
}

/** Conversations folded into one entry per remote host, busiest and broken first. */
export function remoteHosts(convs) {
  const by = new Map();
  for (const c of convs) {
    const r = by.get(c.remoteIp) || { ip: c.remoteIp, up: 0, down: 0, flows: 0, services: new Set(), level: "", convs: [] };
    r.up += c.upBytes; r.down += c.downBytes; r.flows += c.flows; r.convs.push(c);
    r.services.add(c.service || (c.protocol + (c.servicePort ? "/" + c.servicePort : "")));
    const lv = convLevel(c);
    if (lv === "crit" || (lv === "warn" && !r.level)) r.level = lv;
    by.set(c.remoteIp, r);
  }
  const rank = { crit: 0, warn: 1, "": 2 };
  return [...by.values()].sort((a, b) => rank[a.level] - rank[b.level] || (b.up + b.down) - (a.up + a.down));
}

/** Bytes per service (named port, else protocol/port), for the services chart. */
export function serviceTotals(convs) {
  const by = new Map();
  for (const c of convs) {
    const k = c.service || (c.protocol.toUpperCase() + (c.servicePort ? " " + c.servicePort : ""));
    const r = by.get(k) || { name: k, up: 0, down: 0, convs: 0 };
    r.up += c.upBytes; r.down += c.downBytes; r.convs += 1;
    by.set(k, r);
  }
  return [...by.values()].sort((a, b) => (b.up + b.down) - (a.up + a.down));
}

function verdictBox(findings, what = "this client's traffic") {
  const problems = findings.filter((f) => f.sev === "Problem");
  const checks = findings.filter((f) => f.sev === "Check");
  const colour = problems.length ? "crit" : checks.length ? "warn" : "good";
  const head = problems.length ? plural(problems.length, "problem") + " in " + what + "."
    : checks.length ? "Nothing broken seen, but " + plural(checks.length, "thing") + " to check."
      : "No problems seen in " + what + ".";
  const lv = (s) => (s === "Problem" ? "crit" : s === "Check" ? "warn" : s === "OK" ? "good" : "muted");
  return h("div", { style: "border:1px solid var(--border);border-left:5px solid var(--" + colour + ");border-radius:6px;padding:10px 12px;margin-bottom:1rem;background:" + tint(colour, 6) + ";" },
    h("div", { className: colour, style: "font-weight:600;font-size:14px;margin-bottom:.35rem;", text: head }),
    findings.map((f) => h("div", { style: "display:flex;gap:.6rem;font-size:13px;padding:1px 0;" },
      h("span", { className: lv(f.sev), style: "white-space:nowrap;font-weight:600;min-width:11rem;", text: f.check }),
      h("span", { style: "overflow-wrap:anywhere;min-width:0;", text: f.detail }))));
}

// One box in the path strip, like a hop in Flow Path Analyzer.
function hopBox(n, kind, name, lines, colour) {
  return h("div", { style: "border:1px solid var(--border);border-left:5px solid " + colour + ";border-radius:6px;padding:8px 10px;min-width:9.5rem;max-width:17rem;flex:1 1 9.5rem;" },
    h("div", { style: CLIP + "font-weight:600;font-size:13.5px;" }, h("span", { className: "accent", text: n + "  " }), name),
    h("div", { style: "margin:.2rem 0 .3rem;" }, h("span", { className: "pill", text: kind })),
    lines.filter(Boolean).map((l) => h("div", { className: "muted", style: CLIP + "font-size:12px;", title: l, text: l })));
}
const arrow = () => h("div", { className: "subtle", style: "align-self:center;font-size:20px;padding:0 .1rem;", text: "→" });

/** Up / down split bar, widths relative to `max` bytes. */
function splitBar(up, down, max, widthRem) {
  const w = (v) => (max > 0 ? Math.max(v > 0 ? 1.5 : 0, (v / max) * 100) : 0);
  return h("div", { style: "display:flex;height:9px;width:" + widthRem + "rem;max-width:100%;background:var(--surface-2);border-radius:5px;overflow:hidden;", title: "Up " + fmtBytesShort(up) + "  ·  Down " + fmtBytesShort(down) },
    h("span", { style: "width:" + w(up) + "%;background:" + UP_COLOUR + ";" }),
    h("span", { style: "width:" + w(down) + "%;background:" + DOWN_COLOUR + ";" }));
}

const clip = (t, n) => (String(t).length > n ? String(t).slice(0, n - 1) + "…" : String(t));

function legend(statusOnly) {
  const dot = (c, t) => h("span", { style: "margin-right:1rem;white-space:nowrap;" },
    h("span", { style: "display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:.35rem;vertical-align:-1px;background:" + c + ";" }), t);
  return h("div", { className: "muted", style: "font-size:12px;margin-bottom:.5rem;" },
    statusOnly ? dot("var(--accent)", "Traffic both ways") : [dot(UP_COLOUR, "Client → remote (up)"), dot(DOWN_COLOUR, "Remote → client (down)")],
    dot("var(--crit)", "No reply / failed TCP"), dot("var(--warn)", "Many short TCP flows"));
}

const LEVEL_COLOUR = { crit: "var(--crit)", warn: "var(--warn)", "": "var(--accent)" };

// Client on the left, its busiest and broken remote hosts on the right; the
// line's width follows the bytes. Clicking a host filters the table.
function flowMap(model, onPick) {
  const hosts = remoteHosts(model.convs);
  const MAX = 16;
  const shown = hosts.slice(0, MAX);
  if (!shown.length) return h("div", { className: "muted", style: EMPTY, text: "No flows to draw." });
  const rowH = 38, top = 24, W = 1000;
  const H = Math.max(180, top * 2 + shown.length * rowH);
  const cx = 150, cy = H / 2;
  const maxB = Math.max(1, ...shown.map((r) => r.up + r.down));
  const width = (b) => 1.5 + 12 * (Math.log10(b + 1) / Math.log10(maxB + 1));
  const x2 = 540;
  const links = [], nodes = [];
  shown.forEach((r, i) => {
    const y = top + i * rowH + rowH / 2;
    const col = LEVEL_COLOUR[r.level];
    const d = "M " + (cx + 60) + " " + cy + " C " + (cx + 230) + " " + cy + ", " + (x2 - 170) + " " + y + ", " + x2 + " " + y;
    const name = model.hostNames.get(r.ip) || "";
    const peer = r.convs.map((c) => model.peers.get(convKey(c))).find(Boolean);
    const tip = r.ip + (name ? "  " + name : "") + "  [" + ipScope(r.ip) + "]\n" + [...r.services].join(", ")
      + (peer ? "\nOther clients: " + model.peerText[peer.verdict] : "") + "\nUp " + fmtBytesShort(r.up) + "  ·  Down " + fmtBytesShort(r.down) + "\n" + plural(r.flows, "flow")
      + (r.level ? "\n" + [...new Set(r.convs.flatMap((c) => c.flags))].join("; ") : "");
    links.push(sv("path", { d, fill: "none", stroke: col, "stroke-width": width(r.up + r.down).toFixed(1), "stroke-opacity": r.level ? 0.9 : 0.55,
      "stroke-dasharray": r.down === 0 && r.up > 0 ? "6 5" : null, "stroke-linecap": "round", style: "cursor:pointer;", title: tip, on: { click: () => onPick(r.ip) } }));
    nodes.push(sv("g", { style: "cursor:pointer;", on: { click: () => onPick(r.ip) } },
      sv("rect", { x: x2, y: y - 14, width: W - x2 - 4, height: 28, rx: 6, fill: r.level ? tint(r.level, 12) : "var(--surface-2)", stroke: r.level ? col : "var(--border)", title: tip }),
      sv("circle", { cx: x2 + 14, cy: y, r: 5, fill: col }),
      sv("text", { x: x2 + 28, y: y + 4.5, fill: "var(--fg)", "font-size": 13, "font-weight": 600, text: name ? clip(name, 16) : r.ip, title: tip }),
      sv("text", { x: x2 + 158, y: y + 4.5, fill: "var(--muted)", "font-size": 12, text: clip((name ? r.ip + " · " : "") + [...r.services].slice(0, 3).join(", "), 24) }),
      sv("text", { x: W - 12, y: y + 4.5, fill: peer && peer.verdict !== "no-one-else" ? col : "var(--muted)", "font-size": 12, "text-anchor": "end",
        text: peer && peer.verdict !== "no-one-else" ? model.peerText[peer.verdict] : "↑" + fmtBytesShort(r.up) + "  ↓" + fmtBytesShort(r.down) })));
  });
  const c = model.client;
  const svg = sv("svg", { viewBox: "0 0 " + W + " " + H, width: "100%", style: "display:block;max-height:" + Math.max(260, H) + "px;font-family:inherit;" },
    links,
    sv("g", null,
      sv("rect", { x: cx - 120, y: cy - 40, width: 180, height: 80, rx: 10, fill: "var(--surface-2)", stroke: "var(--accent)", "stroke-width": 2 }),
      sv("text", { x: cx - 30, y: cy - 14, fill: "var(--fg)", "font-size": 14, "font-weight": 700, "text-anchor": "middle", text: String(c.name).slice(0, 20) }),
      sv("text", { x: cx - 30, y: cy + 5, fill: "var(--muted)", "font-size": 12, "text-anchor": "middle", text: c.ip.slice(0, 24) }),
      sv("text", { x: cx - 30, y: cy + 23, fill: "var(--subtle)", "font-size": 11, "text-anchor": "middle", text: c.kind })),
    nodes);
  return h("div", null, legend(true), svg,
    hosts.length > MAX ? h("div", { className: "muted", style: HINT, text: "Showing the " + MAX + " busiest or broken of " + hosts.length + " remote hosts; the table below has them all." } ) : null,
    h("div", { className: "muted", style: HINT, text: "Line width follows the bytes (log scale). A dashed line has traffic one way only. Internal hosts carry the name Mist knows them by. Click a host to filter the table." }));
}

// When each conversation's flows ran: one lane per conversation, up on the
// top half of the lane, down on the bottom half.
function timeline(model, onPick) {
  const lanes = model.convs.slice(0, 14);
  const t1 = model.now, t0 = model.now - model.winS;
  const events = model.events.filter((e) => e.t >= t0 && e.t <= t1);
  const calls = model.calls.filter((c) => (c.end || t1) >= t0 && c.start <= t1);
  if (!lanes.length && !events.length && !calls.length) return h("div", { className: "muted", style: EMPTY, text: "No flows to draw." });
  const extra = [events.length ? "events" : null, calls.length ? "calls" : null].filter(Boolean);
  const W = 1000, L = 230, R = 12, laneH = 26, axis = 26;
  const top = 8 + extra.length * laneH;
  const H = top + lanes.length * laneH + axis;
  const x = (t) => L + ((Math.min(t1, Math.max(t0, t)) - t0) / (t1 - t0)) * (W - L - R);
  const keyOf = (f) => { const s = serverSide(f); return f.protocol + "|" + f.remoteIp + "|" + s.servicePort + "|" + (s.clientIsServer ? "s" : "c"); };
  const laneOf = new Map(lanes.map((c, i) => [convKey(c), i]));
  const kids = [];
  extra.forEach((kind, i) => {
    const y = 8 + i * laneH;
    kids.push(sv("rect", { x: 0, y, width: W, height: laneH, fill: tint("accent", 7) }));
    kids.push(sv("text", { x: 6, y: y + 17, "font-size": 12, "font-weight": 600, fill: "var(--accent)", text: kind === "events" ? "Client events" : "Teams / Zoom calls" }));
  });
  lanes.forEach((c, i) => {
    const y = top + i * laneH;
    const lv = convLevel(c);
    kids.push(sv("rect", { x: 0, y, width: W, height: laneH, fill: i % 2 ? "transparent" : "var(--surface-2)", "fill-opacity": 0.5 }));
    kids.push(sv("text", { x: 6, y: y + 17, "font-size": 12, fill: lv ? LEVEL_COLOUR[lv] : "var(--fg)", style: "cursor:pointer;",
      text: clip((model.hostNames.get(c.remoteIp) || c.remoteIp) + " " + (c.service || c.protocol + "/" + c.servicePort), 33), title: [c.remoteIp, ...c.flags].join("  ·  "), on: { click: () => onPick(c.remoteIp) } }));
  });
  for (const f of model.flows) {
    const i = laneOf.get(keyOf(f));
    if (i === undefined) continue;
    const y = top + i * laneH + (f.out ? 4 : laneH / 2);
    const a = x(f.start || f.end), b = x(f.end || f.start);
    kids.push(sv("rect", { x: a.toFixed(1), y, width: Math.max(2.5, b - a).toFixed(1), height: laneH / 2 - 4, rx: 2,
      fill: f.out ? UP_COLOUR : DOWN_COLOUR, "fill-opacity": 0.85,
      title: (f.out ? "Up  " : "Down  ") + f.localIp + ":" + f.localPort + (f.out ? " → " : " ← ") + f.remoteIp + ":" + f.remotePort
        + "\n" + fmtBytesShort(f.estBytes) + ", " + fmtInt(f.estPkts) + " pkts, " + f.duration + " s" + (f.state ? ", " + f.state : "") }));
  }
  // Events run the full height as a faint line, so a gap in the flows can be
  // read against the roam or failure that caused it.
  const evY = 8 + extra.indexOf("events") * laneH;
  for (const e of events) {
    const xx = x(e.t), col = e.level === "crit" ? "var(--crit)" : e.level === "good" ? "var(--good)" : "var(--muted)";
    const tip = clockOf(e.t) + "  " + e.source + "\n" + e.type + (e.text ? "\n" + e.text : "");
    if (e.level === "crit") kids.push(sv("line", { x1: xx, x2: xx, y1: evY + laneH, y2: H - axis, stroke: "var(--crit)", "stroke-opacity": 0.35, "stroke-dasharray": "3 3" }));
    kids.push(sv("path", { d: "M " + xx + " " + (evY + 5) + " l 6 8 l -6 8 l -6 -8 z", fill: col, title: tip }));
  }
  const callY = 8 + extra.indexOf("calls") * laneH;
  for (const c of calls) {
    const a = x(c.start), b = x(c.end || t1);
    kids.push(sv("rect", { x: a.toFixed(1), y: callY + 6, width: Math.max(4, b - a).toFixed(1), height: laneH - 12, rx: 4, fill: "var(--occ-site)", "fill-opacity": 0.85,
      title: (c.app || "Call") + "  " + clockOf(c.start) + (c.end ? " – " + clockOf(c.end) : "") + "\nAudio " + c.audio + "  Video " + c.video + "  Share " + c.share
        + (c.factors && c.factors.length ? "\nLargest factors: " + c.factors.map((f) => f.name + " [" + f.group + "]").join(", ") : "") }));
  }
  const ticks = 6;
  for (let k = 0; k <= ticks; k += 1) {
    const t = t0 + ((t1 - t0) * k) / ticks;
    const xx = x(t);
    kids.push(sv("line", { x1: xx, x2: xx, y1: 8, y2: H - axis + 4, stroke: "var(--border)", "stroke-dasharray": "2 4" }));
    kids.push(sv("text", { x: xx, y: H - 6, "font-size": 11, fill: "var(--subtle)", "text-anchor": k === 0 ? "start" : k === ticks ? "end" : "middle", text: clockOf(t) }));
  }
  return h("div", null,
    sv("svg", { viewBox: "0 0 " + W + " " + H, width: "100%", style: "display:block;font-family:inherit;" }, kids),
    model.convs.length > lanes.length ? h("div", { className: "muted", style: HINT, text: "The " + lanes.length + " busiest or broken of " + model.convs.length + " conversations." }) : null);
}

function barList(rows, nameOf, extraOf) {
  const max = Math.max(1, ...rows.map((r) => r.up + r.down));
  return h("div", { style: "display:grid;grid-template-columns:minmax(6rem,11rem) minmax(0,1fr) auto;gap:.35rem .8rem;align-items:center;font-size:13px;" },
    rows.map((r) => [
      h("span", { style: CLIP, title: nameOf(r), text: nameOf(r) }),
      splitBar(r.up, r.down, max, 40),
      h("span", { className: "muted", style: "white-space:nowrap;font-size:12px;" + NUMS, text: "↑" + fmtBytesShort(r.up) + "  ↓" + fmtBytesShort(r.down) + (extraOf ? "  " + extraOf(r) : "") }),
    ]));
}

function wanAppsPanel(model) {
  const rows = model.gwApps;
  if (!rows.length) return h("div", { className: "muted", style: EMPTY, text: model.gwCount ? "No applications from this client were seen on the WAN edge." : "No WAN edge at the client's site." });
  const max = Math.max(1, ...rows.map((r) => Number(r.client) || 0));
  return h("div", { style: "display:grid;grid-template-columns:minmax(7rem,12rem) minmax(0,1fr) auto auto;gap:.35rem .8rem;align-items:center;font-size:13px;" },
    rows.map((r) => {
      const lv = r.__style === "red" ? "crit" : r.__style === "yellow" ? "warn" : "";
      return [
        h("span", { style: CLIP, title: r.app, text: r.app }),
        r.client === "" ? h("span", { className: "subtle", style: "font-size:12px;white-space:nowrap;", title: "Degraded on the WAN edge, but not seen from this client", text: "others" })
          : h("div", { style: "height:9px;background:var(--surface-2);border-radius:5px;overflow:hidden;" },
            h("span", { style: "display:block;height:100%;width:" + Math.max(2, (Number(r.client) / max) * 100) + "%;background:" + (lv ? "var(--" + lv + ")" : UP_COLOUR) + ";" })),
        h("span", { className: "pill", text: r.kind + " · " + r.gateway }),
        r.degraded ? h("span", { className: "pill " + lv, title: "Share of the app's time the gateway's application-health SLE rated degraded", text: "degraded " + r.degraded })
          : h("span", { className: "pill good", text: "healthy" }),
      ];
    }));
}

// Which policy steers the client's network to which WAN ports, from wan_usages.
function usagePanel(m) {
  const rows = m.usage.rows;
  if (!rows.length) return h("div", { className: "muted", style: EMPTY, text: m.gwCount ? "The WAN edge reported no path usage in the window." : "No WAN edge at the client's site." });
  const all = !m.usage.matched;
  return h("div", null, h("div", { style: "overflow:auto;max-height:20rem;" }, h("table", { className: "ap-table" },
    h("thead", null, h("tr", null, [all ? "Network" : null, "Policy", "WAN port(s)", "Path", "Weight", "Gateway"].filter(Boolean).map((t) => h("th", { style: CELL, text: t })))),
    h("tbody", null, rows.slice(0, 200).map((u) => h("tr", null,
      all ? h("td", { style: CELL, text: u.tenant }) : null,
      h("td", { style: CELL + "font-weight:600;", text: u.policy }),
      h("td", { style: "padding-right:1rem;" }, u.ports.split(", ").filter(Boolean).map((p) => h("span", { className: "pill", style: "margin:0 .25rem .2rem 0;", text: p }))),
      h("td", { style: CELL, text: u.paths }), h("td", { style: CELL + NUMS, text: u.weight }),
      h("td", { className: "muted", style: CELL, text: u.gateway })))))),
    h("div", { className: "muted", style: HINT, text: all
      ? "Mist did not tie this client to a WAN edge network, so every network's policies are listed."
      : "The policies the WAN edge applied to the client's network, and the WAN ports each one used. Path up and down events for these ports are on the timeline." }));
}

/** Sort keys for the conversations table. */
const SORTS = {
  status: (c) => -(convLevel(c) === "crit" ? 2 : convLevel(c) === "warn" ? 1 : 0),
  remote: (c) => c.remoteIp, service: (c) => c.service || c.protocol + c.servicePort,
  flows: (c) => -c.flows, up: (c) => -c.upBytes, down: (c) => -c.downBytes,
  total: (c) => -c.totalBytes, rate: (c) => -c.avgBps, last: (c) => -c.last,
};

function conversationTable(model, ctx, state) {
  const host = h("div");
  const filterIn = h("input", { type: "search", placeholder: "Filter: IP, port, service, flag…", value: state.filter, style: "max-width:22rem;",
    on: { input: (e) => { state.filter = e.target.value; draw(); } } });
  const flaggedBox = h("input", { type: "checkbox", checked: state.flaggedOnly, style: "width:auto;min-height:auto;",
    on: { change: (e) => { state.flaggedOnly = e.target.checked; draw(); } } });
  const count = h("span", { className: "muted", style: "font-size:12px;" });
  const flowsOf = (c) => model.flows.filter((f) => {
    const s = serverSide(f);
    return f.protocol === c.protocol && f.remoteIp === c.remoteIp && s.servicePort === c.servicePort && s.clientIsServer === c.clientIsServer;
  }).sort((a, b) => b.start - a.start);
  const maxB = Math.max(1, ...model.convs.map((c) => c.totalBytes));
  const COLS = [["status", "Status"], ["remote", "Remote host"], ["service", "Service"], ["flows", "Flows"],
    ["total", "Up / down (est.)"], ["rate", "Avg rate"], ["last", "Last seen"], [null, "Seen at"]];

  function draw() {
    const q = state.filter.trim().toLowerCase();
    let rows = model.convs.filter((c) => (!state.flaggedOnly || c.flags.length)
      && (!q || [c.remoteIp, model.hostNames.get(c.remoteIp) || "", ipScope(c.remoteIp), c.servicePort, c.service, c.protocol, ...c.flags].join(" ").toLowerCase().includes(q)));
    const key = SORTS[state.sort] || SORTS.status;
    rows = rows.slice().sort((a, b) => {
      const x = key(a), y = key(b);
      return (x < y ? -1 : x > y ? 1 : 0) || b.totalBytes - a.totalBytes;
    });
    const LIMIT = 300;
    count.textContent = (rows.length > LIMIT ? "Showing " + LIMIT + " of " : "") + plural(rows.length, "conversation");
    const body = [];
    for (const c of rows.slice(0, LIMIT)) {
      const lv = convLevel(c);
      const key2 = convKey(c);
      const peer = model.peers.get(key2);
      const name = model.hostNames.get(c.remoteIp) || "";
      const sc = ipScope(c.remoteIp);
      const was = state.prev ? state.prev.get(key2) : undefined;
      const fresh = state.prev ? (was === undefined ? "new" : lv === "crit" && was !== "crit" ? "newly broken" : "") : "";
      const open = state.open.has(key2);
      body.push(h("tr", { style: "cursor:pointer;" + (lv ? "background:" + tint(lv, 8) + ";" : ""), on: { click: () => { if (open) state.open.delete(key2); else state.open.add(key2); draw(); } } },
        h("td", { style: "padding-right:1rem;max-width:19rem;line-height:1.9;" }, lv ? c.flags.map((f) => h("span", { className: "pill " + (/No return|never/.test(f) ? "crit" : "warn"), style: "margin-right:.25rem;white-space:nowrap;", text: f }))
          : h("span", { className: "pill good", text: c.sampled ? "ok · sampled" : "ok" }),
          peer && peer.verdict !== "no-one-else" ? h("span", { className: "pill " + (peer.verdict === "only-this-client" ? "crit" : "warn"), style: "white-space:nowrap;",
            title: peer.tried + " other client(s) tried it, " + peer.answered + " got replies", text: model.peerText[peer.verdict] }) : null,
          fresh ? h("span", { className: "pill " + (fresh === "new" ? "accent" : "crit"), style: "margin-left:.25rem;font-weight:600;", text: fresh }) : null),
        h("td", { style: CELL }, h("span", { className: "accent", text: open ? "▾ " : "▸ " }), h("b", { text: c.remoteIp }),
          name ? h("span", { className: "muted", text: "  " + name }) : null,
          h("span", { className: "pill", style: "margin-left:.4rem;font-size:11px;", text: sc === "internal" ? "internal" : sc === "multicast" ? "broadcast" : "internet" })),
        h("td", { style: CELL, text: (c.service ? c.service + " · " : "") + c.protocol + (c.servicePort ? "/" + c.servicePort : "") + (c.clientIsServer ? "  (client serves)" : "") }),
        h("td", { style: CELL + NUMS, text: fmtInt(c.flows) + (c.active ? " (" + c.active + " active)" : "") }),
        h("td", { style: CELL }, h("div", { style: "display:flex;gap:.6rem;align-items:center;" }, splitBar(c.upBytes, c.downBytes, maxB, 8),
          h("span", { className: "muted", style: "font-size:12px;" + NUMS, text: "↑" + fmtBytesShort(c.upBytes) + "  ↓" + fmtBytesShort(c.downBytes) }))),
        h("td", { style: CELL + NUMS, text: fmtBps(c.avgBps) }),
        h("td", { style: CELL + NUMS, text: c.last ? ctx.fmtTime(c.last) : "" }),
        h("td", { className: "muted", style: CELL, text: [...c.switches].map(model.swName).join(", ") })));
      if (open) {
        const fl = flowsOf(c);
        body.push(h("tr", null, h("td", { colSpan: COLS.length, style: "padding:.3rem 0 .8rem 1.2rem;background:var(--surface-2);" },
          h("table", { className: "ap-table", style: "font-size:12px;" },
            h("thead", null, h("tr", null, ["Start", "Dir", "Client end", "Remote end", "Bytes (est.)", "Packets", "Duration", "State", "Sampling"].map((t) => h("th", { style: CELL + "background:var(--surface-2);", text: t })))),
            h("tbody", null, fl.slice(0, 100).map((f) => h("tr", null,
              h("td", { style: CELL, text: f.start ? ctx.fmtTime(f.start) : "" }),
              h("td", { style: CELL }, h("span", { style: "color:" + (f.out ? UP_COLOUR : DOWN_COLOUR) + ";font-weight:600;", text: f.out ? "↑ up" : "↓ down" })),
              h("td", { style: CELL, text: f.localIp + ":" + f.localPort }),
              h("td", { style: CELL, text: f.remoteIp + ":" + f.remotePort }),
              h("td", { style: CELL + NUMS, text: fmtBytesShort(f.estBytes) }),
              h("td", { style: CELL + NUMS, text: fmtInt(f.estPkts) }),
              h("td", { style: CELL + NUMS, text: f.duration + " s" }),
              h("td", { style: CELL, text: f.state }),
              h("td", { style: CELL, text: f.sampling === null ? "" : f.sampling + " %" }))))),
          fl.length > 100 ? h("div", { className: "muted", style: HINT, text: "First 100 of " + fl.length + " flows; the .xlsx has them all." }) : null)));
      }
    }
    clear(host, h("div", { style: "overflow:auto;max-height:" + (state.full ? "none" : "34rem") + ";" },
      h("table", { className: "ap-table" },
        h("thead", null, h("tr", null, COLS.map(([k, t]) => h("th", { style: CELL + (k ? "cursor:pointer;" : ""), title: k ? "Sort" : null,
          text: t + (k && state.sort === k ? " ▾" : ""), on: k ? { click: () => { state.sort = k; draw(); } } : null })))),
        h("tbody", null, body.length ? body : h("tr", null, h("td", { colSpan: COLS.length, className: "muted", style: EMPTY, text: "No conversations match." }))))));
  }
  state.redraw = () => { filterIn.value = state.filter; draw(); };
  draw();
  return h("div", null,
    h("div", { style: "display:flex;flex-wrap:wrap;gap:.6rem 1rem;align-items:center;margin-bottom:.6rem;" }, filterIn,
      h("label", { style: "display:flex;gap:.4rem;align-items:center;font-size:13px;" }, flaggedBox, "Problems only"), count),
    host);
}

function sessionTable(model) {
  if (!model.sessions.length) {
    return h("div", { className: "muted", style: EMPTY, text: model.srxNotes.length ? model.srxNotes.join("  ·  ") : "No SRX at the client's site, or session reading was turned off." });
  }
  return h("div", { style: "overflow:auto;max-height:28rem;" }, h("table", { className: "ap-table" },
    h("thead", null, h("tr", null, ["Gateway", "Policy", "App", "Client end", "Remote end", "NAT as", "Client → remote", "Reply", "Interfaces"].map((t) => h("th", { style: CELL, text: t })))),
    h("tbody", null, model.sessions.map((s) => {
      const dead = s.fwdPkts > 0 && s.revPkts === 0;
      return h("tr", { style: dead ? "background:" + tint("crit", 8) + ";" : "" },
        h("td", { style: CELL, text: s.gateway }), h("td", { style: CELL, text: s.policy }), h("td", { style: CELL, text: s.app }),
        h("td", { style: CELL, text: s.src + ":" + s.srcPort }), h("td", { style: CELL, text: s.dst + ":" + s.dstPort }),
        h("td", { style: CELL, text: s.natSrc && s.natSrc !== s.src ? s.natSrc + ":" + s.natSrcPort : "" }),
        h("td", { style: CELL + NUMS, text: fmtInt(s.fwdPkts) + " pkts · " + fmtBytesShort(s.fwdBytes) }),
        h("td", { className: dead ? "crit" : "", style: CELL + NUMS + (dead ? "font-weight:600;" : ""), text: dead ? "no reply" : fmtInt(s.revPkts) + " pkts · " + fmtBytesShort(s.revBytes) }),
        h("td", { className: "muted", style: CELL, text: [s.inIf, s.outIf].filter(Boolean).join(" → ") }));
    }))));
}

async function toBlob(made) {
  const out = await made;
  const type = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  if (typeof Blob !== "undefined" && out instanceof Blob) return out;
  if (out instanceof ArrayBuffer || ArrayBuffer.isView(out)) return new Blob([out], { type });
  throw new Error("the toolbox did not return a workbook file");
}

// A row of graded facts: label in small caps, value coloured by its level.
function statGrid(rows) {
  return h("div", { style: "display:grid;grid-template-columns:repeat(auto-fill,minmax(8.5rem,1fr));gap:.3rem .9rem;font-size:13px;" },
    rows.map((r) => h("div", { style: "min-width:0;" },
      h("span", { className: "subtle", style: CAPS, text: r.label + "  " }),
      h("b", { className: r.level === "good" ? "good" : r.level || "", text: r.value }))));
}

function linkPanel(m) {
  const boxes = [];
  const box = (title, kind, rows) => {
    const lv = worstLevel(rows);
    return h("div", { style: "border:1px solid var(--border);border-left:5px solid var(--" + (lv === "crit" ? "crit" : lv === "warn" ? "warn" : "good") + ");border-radius:6px;padding:10px 12px;min-width:0;" },
      h("div", { style: "font-weight:600;font-size:14px;margin-bottom:.4rem;" }, title + "  ", h("span", { className: "pill", text: kind })),
      statGrid(rows));
  };
  if (m.link.wifi.length) boxes.push(box(m.client.ap ? "Radio link to " + m.client.ap : "Radio link", "Wi-Fi", m.link.wifi));
  for (const p of m.link.ports) boxes.push(box(p.name, m.link.wifi.length ? "AP uplink port" : "Switch port", p.rows));
  if (!boxes.length) return h("div", { className: "muted", style: EMPTY, text: "Mist has no live link statistics for this client (offline, or found by IP only)." });
  return h("div", null,
    h("div", { style: "display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,24rem),1fr));gap:10px;" }, boxes),
    h("div", { className: "muted", style: HINT, text: "Read once, when the tool ran. RSSI below -75 dBm, SNR below 15 dB or retries above 30 % are red; port errors are totals since the counters were cleared." }));
}

const ESS_LOOK = {
  ok: ["good", "Answering"], fail: ["crit", "Not answering"], partial: ["warn", "Partly answering"],
  unknown: ["subtle", "Unknown (sampled)"], none: ["subtle", "Not used"],
};

function essentialsPanel(m) {
  return h("div", { style: "display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px;" },
    m.essentials.map((e) => {
      const [colour, label] = ESS_LOOK[e.status];
      return h("div", { title: e.detail + (e.status === "fail" ? "\nWithout it, " + e.why + "." : ""),
        style: "border:1px solid var(--border);border-top:4px solid var(--" + colour + ");border-radius:6px;padding:8px 10px;" + (e.status === "fail" ? "background:" + tint("crit", 7) + ";" : "") },
        h("b", { style: "display:block;font-size:15px;", text: e.name }),
        h("span", { className: colour === "subtle" ? "muted" : colour, style: "font-size:12.5px;font-weight:600;", text: label }),
        h("div", { className: "muted", style: "font-size:11.5px;overflow-wrap:anywhere;", text: e.status === "none" ? "no traffic seen" : plural(e.flows, "flow") + " · " + e.servers.slice(0, 2).join(", ") + (e.servers.length > 2 ? " +" + (e.servers.length - 2) : "") }));
    }));
}

function callsPanel(m, ctx) {
  if (!m.calls.length) return h("div", { className: "muted", style: EMPTY, text: "No Teams or Zoom calls reported for this client in the window." });
  const groupColour = { "Wi-Fi": "accent", WAN: "warn", "Client device": "crit" };
  return h("div", null, h("div", { style: "overflow:auto;max-height:22rem;" }, h("table", { className: "ap-table" },
    h("thead", null, h("tr", null, ["App", "Start", "Length", "Rating", "Left because", "Connection", "Provider", "Audio / video / share", "Largest factors, per Mist"].map((t) => h("th", { style: CELL, text: t })))),
    h("tbody", null, m.calls.map((c) => h("tr", null,
      h("td", { style: CELL + "font-weight:600;", text: c.app }),
      h("td", { style: CELL + NUMS, text: c.start ? ctx.fmtTime(c.start) : "" }),
      h("td", { style: CELL + NUMS, text: c.end > c.start ? Math.round((c.end - c.start) / 60) + " min" : "in progress" }),
      h("td", { style: CELL + NUMS, text: c.rating }),
      h("td", { className: /error|fail|drop|timeout/i.test(c.leave) ? "crit" : "", style: CELL + (/error|fail|drop|timeout/i.test(c.leave) ? "font-weight:600;" : ""), text: String(c.leave).replace(/_/g, " ") }),
      h("td", { style: CELL, text: c.wired }), h("td", { className: "muted", style: CELL, text: c.provider }),
      h("td", { style: CELL + NUMS, text: [c.audio, c.video, c.share].some((v) => v !== "") ? [c.audio, c.video, c.share].map((v) => (v === "" ? "–" : v)).join(" / ") : "" }),
      h("td", { style: CELL }, c.factors && c.factors.length
        ? c.factors.map((f) => h("span", { className: "pill " + (groupColour[f.group] || ""), style: "margin-right:.3rem;", title: f.name + " = " + f.value, text: f.group + " · " + f.name.replace(/_/g, " ") }))
        : h("span", { className: "subtle", text: c.factors ? "none reported" : "not read" })))))))
  , h("div", { className: "muted", style: HINT, text: "Rating, leave reason and quality scores are as the call application reported them. Factors are the largest values in Mist's troubleshooting of the call (first " + MAX_CALL_DETAILS + " calls); treat them as a pointer, not proof. Calls also appear on the timeline." }));
}

// ---- Pop-out client tiles ---------------------------------------------------
//
// Each client opens in its own floating tile over the site view: drag it by
// its title bar, click it to bring it forward, ✕ or Esc closes the top one.

const TILES = [];
let tileZ = 1000;
let tileKeys = false;

export function closeAllTiles() {
  while (TILES.length) TILES.pop().remove();
}

function openClientTile(ctx, P, query, title) {
  if (!tileKeys) {
    tileKeys = true;
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || !TILES.length || document.fullscreenElement) return;
      const top = TILES.reduce((a, b) => (Number(b.style.zIndex) > Number(a.style.zIndex) ? b : a));
      top.remove(); TILES.splice(TILES.indexOf(top), 1);
    });
  }
  const n = TILES.length % 6;
  const width = Math.min(1180, window.innerWidth - 32);
  const topPx = 56 + n * 28;
  const left = Math.max(16, Math.round((window.innerWidth - width) / 2) + n * 28);
  const close = () => { tile.remove(); const i = TILES.indexOf(tile); if (i >= 0) TILES.splice(i, 1); };
  const bar = h("div", { style: "display:flex;align-items:center;gap:.6rem;padding:.45rem .8rem;background:var(--surface-2);border-bottom:1px solid var(--border);cursor:move;user-select:none;" },
    h("span", { className: "pill accent", text: "Client" }),
    h("b", { style: CLIP + "flex:1;font-size:14px;", text: title || query }),
    h("button", { type: "button", className: "btn btn-s", text: "✕", title: "Close (Esc)", on: { click: (e) => { e.stopPropagation(); close(); } } }));
  const body = h("div", { style: "overflow:auto;flex:1;padding:0 1rem 2rem;min-height:0;" },
    h("div", { className: "muted", style: EMPTY + "margin-top:1rem;", text: "Reading " + (title || query) + "'s flows, sessions, link, events and apps…" }));
  const tile = h("div", { style: "position:fixed;top:" + topPx + "px;left:" + left + "px;width:" + width + "px;height:calc(100vh - " + (topPx + 20) + "px);"
    + "z-index:" + (++tileZ) + ";display:flex;flex-direction:column;background:var(--bg);border:1px solid var(--border);border-radius:10px;"
    + "box-shadow:0 12px 40px rgba(0,0,0,.35);overflow:hidden;" }, bar, body);
  tile.addEventListener("pointerdown", () => { tile.style.zIndex = String(++tileZ); });
  bar.addEventListener("pointerdown", (e) => {
    if (e.target.closest("button")) return;
    const sx = e.clientX - tile.offsetLeft, sy = e.clientY - tile.offsetTop;
    const move = (ev) => {
      tile.style.left = Math.min(window.innerWidth - 80, Math.max(-width + 120, ev.clientX - sx)) + "px";
      tile.style.top = Math.min(window.innerHeight - 40, Math.max(0, ev.clientY - sy)) + "px";
    };
    const up = () => { document.removeEventListener("pointermove", move); document.removeEventListener("pointerup", up); };
    document.addEventListener("pointermove", move);
    document.addEventListener("pointerup", up);
  });
  document.body.appendChild(tile);
  TILES.push(tile);
  clientRun(ctx, { ...P, client: query })
    .then((c) => { if (tile.isConnected) renderView(ctx, c.model, { root: body, refresh: c.refresh }); })
    .catch((e) => { if (tile.isConnected) clear(body, h("div", { className: "crit", style: "margin-top:1rem;font-weight:600;", text: e.message })); });
  return tile;
}

// ---- The site view ------------------------------------------------------------

const APP_SORTS = {
  app: (a) => a.app.toLowerCase(), total: (a) => -a.total, clients: (a) => -(a.clients || 0),
  srx: (a) => -a.srxCount, health: (a) => -(a.degraded ? a.degraded.pct : -1),
};

/**
 * The site's applications; picking one lists its clients and sessions, and a
 * client opens in a pop-out tile. Returns { openClient(query, title) }.
 */
export function renderSiteView(ctx, firstModel, hooks = {}) {
  const root = hooks.root || ctx.mount;
  let m = firstModel;
  const state = { filter: "", wanOnly: false, sort: "total", sel: "", others: false, detail: null,
    cat: "", catFilter: "", catDetail: null, live: false, busy: false, updated: Date.now(), note: "" };
  const view = h("div", { style: "min-width:0;" });
  const openClient = (query, title) => (hooks.openClient ? hooks.openClient(query, title) : null);
  const srxOf = (key) => (key === "__unmatched" ? m.unmatched : m.byApp.get(key) || []).length;

  // ---- live refresh
  let timer = null;
  const statusText = h("span", { className: "muted", style: "font-size:12px;" });
  const drawStatus = () => {
    statusText.textContent = [state.busy ? "refreshing…" : "read at " + new Date(state.updated).toLocaleTimeString(),
      state.live ? "live, every " + LIVE_SECS + " s" : "", state.note].filter(Boolean).join("  ·  ");
  };
  async function refresh() {
    if (state.busy || !hooks.refresh) return;
    state.busy = true; drawStatus();
    try {
      const next = await hooks.refresh();
      if (!view.isConnected) return;
      m = next; state.updated = Date.now(); state.note = "";
      state.detail = null;
      state.catDetail = null;
      draw();
      if (state.sel) loadDetail(state.sel);
      if (state.cat) loadCategory(state.cat);
    } catch (e) {
      state.note = "refresh failed: " + e.message;
    } finally {
      state.busy = false; drawStatus();
    }
  }
  const stopLive = () => { if (timer) clearInterval(timer); timer = null; };
  const liveBox = h("input", { type: "checkbox", style: "width:auto;min-height:auto;", on: { change: (e) => {
    state.live = e.target.checked;
    stopLive();
    if (state.live) {
      timer = setInterval(() => { if (!view.isConnected) { stopLive(); return; } refresh(); }, LIVE_SECS * 1000);
      refresh();
    }
    drawStatus();
  } } });

  // ---- downloads, only on request
  const xlsxBtn = h("button", { type: "button", className: "btn btn-s", text: "Download .xlsx", title: "Categories, applications, every session, the clients of the busiest " + MAX_EXPORT_APPS + " applications, and the clients of the picked category", on: { click: async () => {
    try {
      state.note = "building the .xlsx…"; drawStatus();
      const out = hooks.exportResult ? (await hooks.exportResult({ category: state.cat })).result : m.result;
      const blob = await toBlob(ctx.xlsx.workbook(out.sheets));
      ctx.download(blob, out.filename);
      ctx.log("Saved " + out.filename, "ok");
      state.note = "";
    } catch (e) { state.note = "could not build the .xlsx (" + e.message + "); use Download .csv"; }
    drawStatus();
  } } });
  const csvBtn = h("button", { type: "button", className: "btn btn-s", text: "Download .csv", title: "The applications table", on: { click: () => {
    const cols = m.appCols;
    const text = ctx.toCsv(cols.map((c) => c.header), m.appSheetRows.map((r) => cols.map((c) => r[c.key])));
    const name = m.result.filename.replace(/\.xlsx$/, "_applications.csv");
    ctx.download(new Blob([text], { type: "text/csv" }), name);
    ctx.log("Saved " + name, "ok");
  } } });

  // ---- 1. applications
  const appHost = h("div");
  const filterIn = h("input", { type: "search", placeholder: "Filter applications…", style: "max-width:20rem;",
    on: { input: (e) => { state.filter = e.target.value; drawApps(); } } });
  const wanBox = h("input", { type: "checkbox", style: "width:auto;min-height:auto;", on: { change: (e) => { state.wanOnly = e.target.checked; drawApps(); } } });
  const appCount = h("span", { className: "muted", style: "font-size:12px;" });

  function drawApps() {
    const q = state.filter.trim().toLowerCase();
    for (const a of m.apps) a.srxCount = srxOf(a.key);
    let rows = m.apps.filter((a) => (!state.cat || (!a.other && (a.category || UNCATEGORIZED) === state.cat)) && (!state.wanOnly || a.wan)
      && (!q || [a.app, a.category || "", ...a.policies, ...a.networks, ...a.services].join(" ").toLowerCase().includes(q)));
    const key = APP_SORTS[state.sort] || APP_SORTS.total;
    rows = rows.slice().sort((a, b) => { const x = key(a), y = key(b); return (x < y ? -1 : x > y ? 1 : 0) || b.total - a.total; });
    appCount.textContent = plural(rows.length, "application");
    const maxB = Math.max(1, ...m.apps.map((a) => a.total));
    const COLS = [["app", "Application"], [null, "Seen on"], ["total", "Up / down"], ["clients", "Clients"], [null, "WAN edge sessions"],
      ["srx", "SRX sessions"], [null, "Policies · networks"], ["health", "Health"]];
    clear(appHost, h("div", { style: "overflow:auto;max-height:30rem;" }, h("table", { className: "ap-table" },
      h("thead", null, h("tr", null, COLS.map(([k, t]) => h("th", { style: CELL + (k ? "cursor:pointer;" : ""), title: k ? "Sort" : null,
        text: t + (k && state.sort === k ? " ▾" : ""), on: k ? { click: () => { state.sort = k; drawApps(); } } : null })))),
      h("tbody", null, rows.length ? rows.map((a) => {
        const sel = a.key === state.sel;
        const lv = a.degraded && a.degraded.pct >= 10 ? "crit" : a.degraded && a.degraded.degraded > 0 ? "warn" : "";
        return h("tr", { style: "cursor:pointer;" + (sel ? "background:" + tint("accent", 14) + ";" : lv ? "background:" + tint(lv, 7) + ";" : ""),
          on: { click: () => select(a.key) } },
          h("td", { style: CELL }, h("span", { className: "accent", text: sel ? "▸ " : "  " }), h("b", { text: a.app }),
            !state.cat && a.category ? h("span", { className: "subtle", style: "font-size:11.5px;", text: "  " + a.category }) : null,
            a.other && a.services.length ? h("span", { className: "muted", style: "font-size:12px;", text: "  " + a.services.slice(0, 4).join(", ") }) : null),
          h("td", { style: CELL }, a.wifi ? h("span", { className: "pill", style: "margin-right:.25rem;", text: "Wi-Fi" }) : null, a.wan ? h("span", { className: "pill", text: "WAN edge" }) : null),
          h("td", { style: CELL }, a.total ? h("div", { style: "display:flex;gap:.6rem;align-items:center;" }, splitBar(a.up, a.down, maxB, 8),
            h("span", { className: "muted", style: "font-size:12px;" + NUMS, text: "↑" + fmtBytesShort(a.up) + "  ↓" + fmtBytesShort(a.down) })) : h("span", { className: "subtle", text: "—" })),
          h("td", { style: CELL + NUMS, text: a.clients ? fmtInt(a.clients) : "" }),
          h("td", { style: CELL + NUMS, text: a.wan && (a.activeSess || a.newSess) ? fmtInt(a.activeSess) + " active · " + fmtInt(a.newSess) + " new" : "" }),
          h("td", { style: CELL + NUMS, text: a.srxCount ? fmtInt(a.srxCount) : "" }),
          h("td", { className: "muted", style: "font-size:12px;max-width:12rem;" + CLIP, title: [...a.policies, ...a.networks].join(", "), text: [a.policies.slice(0, 2).join(", "), a.networks.slice(0, 2).join(", ")].filter(Boolean).join(" · ") }),
          h("td", { style: CELL }, a.degraded ? h("span", { className: "pill " + (lv || "good"), title: "Share of the app's time the WAN edge's application-health SLE rated degraded", text: a.degraded.degraded > 0 ? a.degraded.pct + "% bad" : "healthy" })
            : h("span", { className: "subtle", text: "—" })));
      }) : h("tr", null, h("td", { colSpan: COLS.length, className: "muted", style: EMPTY, text: m.apps.length ? "No application matches." : "Mist reported no applications at this site in the window." }))))));
    clear(catChip, state.cat ? h("span", { className: "pill accent", style: "cursor:pointer;", title: "Show every category", text: "Category: " + state.cat + "  ✕",
      on: { click: () => pickCategory("") } }) : null);
  }

  // ---- 1. categories, and the clients of the picked one
  const catChip = h("span");
  const catHost = h("div");
  const catClientsHost = h("div");
  const catFilterIn = h("input", { type: "search", placeholder: "Find a category or app (e.g. adult)…", style: "max-width:20rem;",
    on: { input: (e) => { state.catFilter = e.target.value; drawCategories(); } } });
  function pickCategory(name) {
    state.cat = state.cat === name ? "" : name;
    state.catDetail = null;
    drawCategories(); drawApps();
    if (state.cat) loadCategory(state.cat); else drawCatClients();
  }
  async function loadCategory(name) {
    state.catDetail = { name, loading: true };
    drawCatClients();
    try {
      const got = await m.clientsOfCategory(name);
      if (state.cat !== name) return;
      state.catDetail = { name, ...got };
    } catch (e) {
      if (state.cat !== name) return;
      state.catDetail = { name, error: e.message };
    }
    drawCatClients();
  }
  function drawCategories() {
    const q = state.catFilter.trim().toLowerCase();
    const rows = m.categories.filter((r) => !q || (r.name + " " + r.apps.map((a) => a.app).join(" ")).toLowerCase().includes(q));
    const maxB = Math.max(1, ...m.categories.map((r) => r.total));
    clear(catHost, h("div", { style: "overflow:auto;max-height:24rem;" }, h("table", { className: "ap-table" },
      h("thead", null, h("tr", null, ["Category", "Apps", "Up / down", "Busiest applications", "Health"].map((t) => h("th", { style: CELL, text: t })))),
      h("tbody", null, rows.length ? rows.map((r) => {
        const sel = r.name === state.cat;
        return h("tr", { style: "cursor:pointer;" + (sel ? "background:" + tint("accent", 14) + ";" : ""), on: { click: () => pickCategory(r.name) } },
          h("td", { style: CELL }, h("span", { className: "accent", text: sel ? "▸ " : "  " }), h("b", { className: r.name === UNCATEGORIZED ? "muted" : "", text: r.name })),
          h("td", { style: CELL + NUMS, text: fmtInt(r.apps.length) }),
          h("td", { style: CELL }, r.total ? h("div", { style: "display:flex;gap:.6rem;align-items:center;" }, splitBar(r.up, r.down, maxB, 8),
            h("span", { className: "muted", style: "font-size:12px;" + NUMS, text: "↑" + fmtBytesShort(r.up) + "  ↓" + fmtBytesShort(r.down) })) : h("span", { className: "subtle", text: "—" })),
          h("td", { className: "muted", style: "font-size:12px;max-width:22rem;" + CLIP, title: r.apps.map((a) => a.app).join(", "), text: r.apps.slice(0, 5).map((a) => a.app).join(", ") + (r.apps.length > 5 ? " …" : "") }),
          h("td", { style: CELL }, r.degraded ? h("span", { className: "pill warn", text: plural(r.degraded, "app") + " degraded" }) : h("span", { className: "subtle", text: "—" })));
      }) : h("tr", null, h("td", { colSpan: 5, className: "muted", style: EMPTY, text: m.categories.length ? "No category or application matches \"" + state.catFilter + "\"." : "Mist reported no applications at this site in the window." }))))));
  }
  function drawCatClients() {
    const d = state.catDetail;
    if (!state.cat || !d) { clear(catClientsHost); return; }
    const head = h("div", { className: "subtle", style: CAPS + "margin:1rem 0 .4rem;" }, "Clients that used " + d.name);
    if (d.loading) { clear(catClientsHost, head, h("div", { className: "muted", style: EMPTY, text: "Reading the clients of each application in " + d.name + "…" })); return; }
    if (d.error) { clear(catClientsHost, head, h("div", { className: "crit", text: d.error })); return; }
    const table = d.clients.length ? h("div", { style: "overflow:auto;max-height:24rem;" }, h("table", { className: "ap-table" },
      h("thead", null, h("tr", null, ["Client MAC", "Name", "IP(s)", "Seen as", "Applications of this category", "Mist count", ""].map((t) => h("th", { style: CELL, text: t })))),
      h("tbody", null, d.clients.slice(0, 500).map((c) => {
        const w = m.who(c.mac);
        const open = () => openClient(w.label, w.name || w.label);
        return h("tr", null,
          h("td", { style: CELL }, h("a", { href: "#", className: "accent", style: "text-decoration:none;", title: "Open this client in a pop-out", on: { click: (e) => { e.preventDefault(); open(); } } }, h("b", { text: w.label }))),
          h("td", { style: CELL, text: w.name || "" }),
          h("td", { className: "muted", style: CELL, text: w.ips.slice(0, 3).join(", ") }),
          h("td", { className: "muted", style: CELL, text: w.kind }),
          h("td", { style: "font-size:12.5px;max-width:22rem;" + CLIP, title: c.apps.join(", "), text: c.apps.join(", ") }),
          h("td", { style: CELL + NUMS, text: c.count ? fmtInt(c.count) : "" }),
          h("td", { style: CELL }, h("button", { type: "button", className: "btn btn-s", text: "Open ▸", on: { click: open } })));
      }))),
      d.clients.length > 500 ? h("div", { className: "muted", style: HINT, text: "First 500 of " + fmtInt(d.clients.length) + " clients; the .xlsx has them all." }) : null)
      : h("div", { className: "muted", style: EMPTY, text: "Mist named no client for the applications of " + d.name + " in the window." });
    clear(catClientsHost, head,
      h("div", { style: "display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:8px;margin-bottom:.6rem;" },
        tile(fmtInt(d.clients.length), "Client MACs", "var(--accent)"),
        tile(fmtInt(d.of), "Applications in the category", "var(--accent)")),
      table,
      h("div", { className: "muted", style: HINT, text: (d.apps < d.of ? `Clients of the ${d.apps} busiest of its ${d.of} applications. ` : "")
        + "Each client is listed with the applications of this category Mist grouped it under (stats/apps/count?distinct=wcid per app). Download .xlsx adds them as the Category Clients sheet." }));
  }

  // ---- 2. the picked application: its clients and sessions
  const detailCard = h("div", { className: "card", style: PANEL });
  function select(key) {
    state.sel = key; state.others = false;
    drawApps();
    loadDetail(key);
    detailCard.scrollIntoView({ behavior: "smooth", block: "start" });
  }
  async function loadDetail(key) {
    state.detail = { key, loading: true };
    drawDetail();
    try {
      const [clients, got] = await Promise.all([m.clientsOf(key), m.sessionsOf(key)]);
      if (state.sel !== key) return;
      state.detail = { key, clients, sessions: got.sessions, note: got.note };
    } catch (e) {
      if (state.sel !== key) return;
      state.detail = { key, error: e.message };
    }
    drawDetail();
  }

  function drawDetail() {
    const d = state.detail;
    if (!state.sel || !d) {
      clear(detailCard, h("div", { style: TITLE }, step(3, "Clients and sessions")),
        h("div", { className: "muted", style: EMPTY, text: "Pick an application above to list the client MACs that used it and its live sessions." }));
      return;
    }
    const a = m.apps.find((x) => x.key === d.key) || { app: m.appName(d.key), key: d.key };
    const head = h("div", { style: TITLE }, step(3, "Clients and sessions of "), h("span", { className: "accent", text: a.app }));
    if (d.loading) { clear(detailCard, head, h("div", { className: "muted", style: EMPTY, text: "Reading the clients and sessions of " + a.app + "…" })); return; }
    if (d.error) { clear(detailCard, head, h("div", { className: "crit", text: d.error })); return; }

    const mine = d.sessions.filter((x) => x.appKey === d.key);
    const macs = new Set([...d.clients.map((c) => c.mac), ...mine.map((x) => x.mac).filter(Boolean)]);
    const seen = new Set(mine.map((x) => x.gateway + "|" + x.id));
    const others = [];
    for (const x of [...m.sessions, ...d.sessions]) {
      if (x.appKey !== d.key && x.mac && macs.has(x.mac) && !seen.has(x.gateway + "|" + x.id)) { seen.add(x.gateway + "|" + x.id); others.push(x); }
    }
    const perMac = new Map();
    for (const x of mine) if (x.mac) perMac.set(x.mac, (perMac.get(x.mac) || 0) + 1);

    // Clients
    const maxC = Math.max(1, ...d.clients.map((c) => c.count));
    const macCell = (mac, srcIp) => {
      if (!mac) return h("span", { className: "subtle", title: "No Mist client record has this address", text: srcIp ? "unknown (" + srcIp + ")" : "unknown" });
      const w = m.who(mac);
      return h("a", { href: "#", className: "accent", style: "text-decoration:none;", title: "Open this client in a pop-out", on: { click: (e) => { e.preventDefault(); openClient(w.label, w.name || w.label); } } },
        h("b", { text: w.label }), w.name ? h("span", { className: "muted", text: "  " + w.name }) : null);
    };
    const clientTable = d.clients.length ? h("div", { style: "overflow:auto;max-height:22rem;" }, h("table", { className: "ap-table" },
      h("thead", null, h("tr", null, ["Client MAC", "IP(s)", "Seen as", "Mist count", "Sessions of this app", ""].map((t) => h("th", { style: CELL, text: t })))),
      h("tbody", null, d.clients.slice(0, 500).map((c) => {
        const w = m.who(c.mac);
        return h("tr", null,
          h("td", { style: CELL }, macCell(c.mac)),
          h("td", { className: "muted", style: CELL, text: w.ips.slice(0, 3).join(", ") }),
          h("td", { className: "muted", style: CELL, text: w.kind || c.source }),
          h("td", { style: CELL }, c.count ? h("div", { style: "display:flex;gap:.5rem;align-items:center;" },
            h("div", { style: "height:8px;width:6rem;background:var(--surface-2);border-radius:4px;overflow:hidden;" },
              h("span", { style: "display:block;height:100%;width:" + Math.max(2, (c.count / maxC) * 100) + "%;background:" + UP_COLOUR + ";" })),
            h("span", { className: "muted", style: "font-size:12px;" + NUMS, text: fmtInt(c.count) })) : h("span", { className: "subtle", text: c.source })),
          h("td", { style: CELL + NUMS, text: perMac.get(c.mac) ? fmtInt(perMac.get(c.mac)) : "no live session" }),
          h("td", { style: CELL }, h("button", { type: "button", className: "btn btn-s", text: "Open ▸", on: { click: () => openClient(w.label, w.name || w.label) } })));
      }))))
      : h("div", { className: "muted", style: EMPTY, text: "Mist named no client for this application in the window." });

    // Sessions
    const othersBox = h("input", { type: "checkbox", checked: state.others, style: "width:auto;min-height:auto;",
      on: { change: (e) => { state.others = e.target.checked; drawDetail(); } } });
    const list = state.others ? [...mine, ...others] : mine;
    const srxGws = m.gateways.filter((g) => g.kind === "SRX");
    const sessTable = list.length ? h("div", { style: "overflow:auto;max-height:30rem;" }, h("table", { className: "ap-table" },
      h("thead", null, h("tr", null, ["Client", "Client end", "Remote end", "Proto", "SRX application", "Policy", "NAT as", "Client → remote", "Reply", "Interfaces", "Gateway"]
        .map((t) => h("th", { style: CELL, text: t })))),
      h("tbody", null, list.slice(0, 500).map((x) => {
        const dead = x.fwdPkts > 0 && x.revPkts === 0;
        const other = x.appKey !== d.key;
        return h("tr", { style: dead ? "background:" + tint("crit", 8) + ";" : other ? "opacity:.7;" : "" },
          h("td", { style: CELL }, macCell(x.mac, x.src)),
          h("td", { style: CELL, text: x.src + ":" + x.srcPort }),
          h("td", { style: CELL, text: x.dst + ":" + x.dstPort }),
          h("td", { style: CELL, text: x.protocol }),
          h("td", { style: CELL }, x.app || h("span", { className: "subtle", text: "—" }),
            other ? h("span", { className: "pill", style: "margin-left:.3rem;", text: m.appName(x.appKey) }) : x.matchedBy === "port" ? h("span", { className: "pill", style: "margin-left:.3rem;", title: "Matched by the service on the destination port", text: "by port" }) : null),
          h("td", { style: CELL, text: x.policy }),
          h("td", { style: CELL, text: x.natSrc && x.natSrc !== x.src ? x.natSrc + ":" + x.natSrcPort : "" }),
          h("td", { style: CELL + NUMS, text: fmtInt(x.fwdPkts) + " pkts · " + fmtBytesShort(x.fwdBytes) }),
          h("td", { className: dead ? "crit" : "", style: CELL + NUMS + (dead ? "font-weight:600;" : ""), text: dead ? "no reply" : fmtInt(x.revPkts) + " pkts · " + fmtBytesShort(x.revBytes) }),
          h("td", { className: "muted", style: CELL, text: [x.inIf, x.outIf].filter(Boolean).join(" → ") }),
          h("td", { className: "muted", style: CELL, text: x.gateway }));
      }))),
      list.length > 500 ? h("div", { className: "muted", style: HINT, text: "First 500 of " + fmtInt(list.length) + " sessions; the .xlsx has them all." }) : null)
      : h("div", { className: "muted", style: EMPTY, text: !srxGws.length ? (m.gateways.length ? "The WAN edge here is an SSR: Mist does not let tools read its session table, so only the clients above are listed." : "No WAN edge at this site, so there is no session table to read.")
        : "No live SRX session matched this application." + (others.length && !state.others ? " Tick the box above to see these clients' other sessions." : "") });

    const deadN = mine.filter((x) => x.fwdPkts > 0 && x.revPkts === 0).length;
    clear(detailCard, head,
      h("div", { style: "display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:8px;margin-bottom:1rem;" },
        tile(fmtInt(d.clients.length), "Client MACs", "var(--accent)"),
        tile(fmtInt(mine.length), "Live SRX sessions", "#1f4e78"),
        tile(fmtInt(deadN), "Sessions without reply", deadN ? "var(--crit)" : "var(--subtle)"),
        tile(a.total ? fmtBytesShort(a.up) : "—", "Up (Mist tx)", UP_COLOUR),
        tile(a.total ? fmtBytesShort(a.down) : "—", "Down (Mist rx)", DOWN_COLOUR)),
      h("div", { className: "subtle", style: CAPS + "margin-bottom:.4rem;", text: "Client MACs that used " + a.app }),
      clientTable,
      h("div", { style: "display:flex;flex-wrap:wrap;gap:.6rem 1rem;align-items:center;margin:1.1rem 0 .5rem;" },
        h("span", { className: "subtle", style: CAPS, text: "Sessions" }),
        h("label", { style: "display:flex;gap:.4rem;align-items:center;font-size:13px;" }, othersBox,
          "Also show these clients' other sessions" + (others.length ? " (" + fmtInt(others.length) + ")" : ""))),
      sessTable,
      h("div", { className: "muted", style: HINT, text: [d.note,
        "Click a MAC to open that client's own flows, link, events and apps in a pop-out. The Mist count is Mist's per-client figure for the app. Sessions are matched to the application by the SRX's application name, else by the destination port's service."]
        .filter(Boolean).join("  ") }));
  }

  // Any client, by MAC, IP, username or hostname.
  const openIn = h("input", { type: "search", placeholder: "Open a client: MAC, IP, name…", style: "width:15rem;" });
  const openForm = h("form", { style: "display:flex;gap:.35rem;align-items:center;", on: { submit: (e) => {
    e.preventDefault();
    const q = openIn.value.trim();
    if (q) openClient(q, q);
  } } }, openIn, h("button", { type: "submit", className: "btn btn-s", text: "Open ▸" }));

  // ---- 3. where the sessions came from
  function gatewayCard() {
    if (!m.gateways.length) return card(step(4, "WAN edges"), h("div", { className: "muted", style: EMPTY, text: "No WAN edge at this site: applications come from the APs only." }));
    return card(step(4, "WAN edges"), h("div", { style: "display:flex;flex-wrap:wrap;gap:.5rem;align-items:stretch;" },
      m.gateways.map((g, i) => hopBox(i + 1, g.kind + " WAN edge", g.name, [g.model, g.note],
        g.mode === "error" ? "var(--crit)" : g.mode === "full" ? "var(--good)" : "var(--warn)"))));
  }

  function draw() {
    const real = m.apps.filter((a) => !a.other);
    const up = real.reduce((n, a) => n + a.up, 0), down = real.reduce((n, a) => n + a.down, 0);
    const dead = m.sessions.filter((x) => x.fwdPkts > 0 && x.revPkts === 0).length;
    const sick = real.filter((a) => a.degraded && a.degraded.degraded > 0).length;
    const tiles = [
      tile(fmtInt(real.length), "Applications", "var(--accent)"),
      tile(fmtInt(real.filter((a) => a.wan).length), "Seen on the WAN edge", "var(--accent)"),
      tile(fmtInt(real.filter((a) => a.wifi).length), "Seen on Wi-Fi", "var(--accent)"),
      tile(fmtBytesShort(up), "Up (Mist tx)", UP_COLOUR),
      tile(fmtBytesShort(down), "Down (Mist rx)", DOWN_COLOUR),
      tile(m.sessions.length ? fmtInt(m.sessions.length) : "—", "SRX sessions read", "#1f4e78"),
      tile(m.sessions.length ? fmtInt(m.sessions.length - m.unmatched.length) : "—", "Matched to an application", "#1f4e78"),
      tile(fmtInt(dead), "Sessions without reply", dead ? "var(--crit)" : "var(--subtle)"),
      tile(fmtInt(sick), "Apps degraded", sick ? "var(--warn)" : "var(--subtle)"),
    ];
    clear(view,
      h("div", { className: "card", style: PANEL },
        h("div", { className: "row", style: "flex-wrap:wrap;gap:.6rem;margin-bottom:.6rem;" },
          h("div", { style: "min-width:0;" },
            h("div", { style: TITLE + "margin:0;" }, "Client Flow Explorer  ", h("span", { className: "accent", text: m.siteName })),
            h("div", { className: "muted", style: "font-size:12px;", text: m.subtitle })),
          h("div", { style: "display:flex;gap:.5rem;flex-wrap:wrap;align-items:center;" },
            hooks.refresh ? h("label", { style: "display:flex;gap:.4rem;align-items:center;font-size:13px;margin-right:.3rem;", title: "Read the applications and sessions again every " + LIVE_SECS + " seconds" }, liveBox, "Live") : null,
            hooks.refresh ? h("button", { type: "button", className: "btn btn-s", text: "↻ Refresh", on: { click: refresh } }) : null,
            openForm,
            xlsxBtn, csvBtn)),
        h("div", { style: "margin-bottom:.6rem;" }, statusText),
        verdictBox(m.findings, "this site's application flows"),
        h("div", { style: "display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:8px;" }, tiles)),
      card(step(1, "Application categories"),
        h("div", { style: "display:flex;flex-wrap:wrap;gap:.6rem 1rem;align-items:center;margin-bottom:.6rem;" }, catFilterIn,
          h("span", { className: "muted", style: "font-size:12px;", text: ((n) => n + (n === 1 ? " category" : " categories"))(m.categories.filter((r) => r.name !== UNCATEGORIZED).length) })),
        catHost,
        catClientsHost,
        h("div", { className: "muted", style: HINT, text: m.hasCatalog
          ? "Click a category for the clients that used its applications; the applications below narrow to it. Categories are the WAN edge's own grouping (top-grouped-apps), else Mist's application list joined by name. Websites are filtered by URL category on a WAN edge, not by application, so web browsing of a category shows here only when Mist identifies it as an application."
          : "Mist returned no application or category list for this org, so every application is Uncategorized." })),
      card(step(2, "Applications at this site"),
        h("div", { style: "display:flex;flex-wrap:wrap;gap:.6rem 1rem;align-items:center;margin-bottom:.6rem;" }, filterIn,
          h("label", { style: "display:flex;gap:.4rem;align-items:center;font-size:13px;" }, wanBox, "WAN edge only"), catChip, appCount),
        appHost,
        h("div", { className: "muted", style: HINT, text: "Click an application for the client MACs that used it and its live sessions. Up and down are Mist's tx and rx bytes, from whichever of the APs or the WAN edge saw more of the app." })),
      detailCard,
      gatewayCard());
    drawCategories();
    drawCatClients();
    drawApps();
    drawDetail();
    drawStatus();
  }

  draw();
  clear(root, view);
  // The tiles go when the view does (a new run, or another tool).
  const watch = setInterval(() => { if (!view.isConnected) { clearInterval(watch); stopLive(); closeAllTiles(); } }, 2000);
  return { openClient };
}

/**
 * Draw the whole result into ctx.mount. Nothing downloads until a button is
 * pressed. `hooks.refresh()` returns a fresh model for live refresh.
 */
export function renderView(ctx, firstModel, hooks = {}) {
  const root = hooks.root || ctx.mount;
  let m = firstModel;
  const state = { filter: "", flaggedOnly: false, sort: "status", open: new Set(), full: false, redraw: null, prev: null,
    live: false, busy: false, updated: Date.now(), polls: 0, note: "" };
  const view = h("div", { style: "min-width:0;" });

  // ---- full screen: the browser's own, or a fixed overlay where that is refused
  let overlay = false;
  const fsBtn = h("button", { type: "button", className: "btn btn-s", text: "⤢ Full screen", title: "Show the flows on the whole screen (Esc to leave)" });
  const styleFull = (on) => {
    state.full = on;
    view.style.cssText = on ? "min-width:0;background:var(--bg);overflow:auto;padding:1rem 1.25rem 3rem;" + (overlay ? "position:fixed;inset:0;z-index:1000;" : "height:100%;") : "min-width:0;";
    fsBtn.textContent = on ? "✕ Exit full screen" : "⤢ Full screen";
    if (state.redraw) state.redraw();
  };
  const onKey = (e) => { if (e.key === "Escape" && overlay) { overlay = false; styleFull(false); } };
  fsBtn.addEventListener("click", async () => {
    if (state.full) {
      if (overlay) { overlay = false; styleFull(false); } else if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
      return;
    }
    try {
      if (!view.requestFullscreen) throw new Error("no fullscreen");
      await view.requestFullscreen();
    } catch {
      overlay = true;
      styleFull(true);
    }
  });

  // ---- live refresh
  let timer = null;
  const statusText = h("span", { className: "muted", style: "font-size:12px;" });
  const drawStatus = () => {
    statusText.textContent = [state.busy ? "refreshing…" : "read at " + new Date(state.updated).toLocaleTimeString(),
      state.live ? "live, every " + LIVE_SECS + " s" : "", state.note].filter(Boolean).join("  ·  ");
  };
  async function refresh() {
    if (state.busy || !hooks.refresh) return;
    state.busy = true; drawStatus();
    try {
      const before = new Map(m.convs.map((c) => [convKey(c), convLevel(c)]));
      const next = await hooks.refresh();
      if (!view.isConnected) return;
      state.prev = before;
      state.updated = Date.now(); state.polls += 1; state.note = "";
      m = next;
      draw();
    } catch (e) {
      state.note = "refresh failed: " + e.message;
    } finally {
      state.busy = false; drawStatus();
    }
  }
  const stopLive = () => { if (timer) clearInterval(timer); timer = null; };
  const liveBox = h("input", { type: "checkbox", style: "width:auto;min-height:auto;", on: { change: (e) => {
    state.live = e.target.checked;
    stopLive();
    if (state.live) {
      timer = setInterval(() => { if (!view.isConnected) { stopLive(); return; } refresh(); }, LIVE_SECS * 1000);
      refresh();
    }
    drawStatus();
  } } });
  const refreshBtn = h("button", { type: "button", className: "btn btn-s", text: "↻ Refresh", title: "Read the flows, sessions, events and calls again", on: { click: refresh } });

  // Listeners on the page go away with the view (a new run, or another tool).
  const onFs = () => {
    if (!view.isConnected) { document.removeEventListener("fullscreenchange", onFs); document.removeEventListener("keydown", onKey); stopLive(); return; }
    if (!overlay) styleFull(document.fullscreenElement === view);
  };
  document.addEventListener("fullscreenchange", onFs);
  document.addEventListener("keydown", onKey);

  // ---- downloads, only on request
  const xlsxBtn = h("button", { type: "button", className: "btn btn-s", text: "Download .xlsx", on: { click: async () => {
    try {
      const blob = await toBlob(ctx.xlsx.workbook(m.result.sheets));
      ctx.download(blob, m.result.filename);
      ctx.log("Saved " + m.result.filename, "ok");
    } catch (e) { state.note = "could not build the .xlsx (" + e.message + "); use Download .csv"; drawStatus(); }
  } } });
  const csvBtn = h("button", { type: "button", className: "btn btn-s", text: "Download .csv", title: "The conversations table", on: { click: () => {
    const cols = m.result.preview.columns;
    const text = ctx.toCsv(cols.map((c) => c.header), m.convRows.map((r) => cols.map((c) => r[c.key])));
    const name = m.result.filename.replace(/\.xlsx$/, "_conversations.csv");
    ctx.download(new Blob([text], { type: "text/csv" }), name);
    ctx.log("Saved " + name, "ok");
  } } });

  let tableCard = null;
  const pick = (ip) => { state.filter = ip; if (state.redraw) state.redraw(); if (tableCard) tableCard.scrollIntoView({ behavior: "smooth", block: "start" }); };

  function draw() {
    const keepScroll = state.full ? view.scrollTop : null;
    const totalUp = m.convs.reduce((n, c) => n + c.upBytes, 0);
    const totalDown = m.convs.reduce((n, c) => n + c.downBytes, 0);
    const broken = m.convs.filter((c) => convLevel(c) === "crit").length;
    const shortish = m.convs.filter((c) => convLevel(c) === "warn").length;
    const noReply = m.sessions.filter((s) => s.fwdPkts > 0 && s.revPkts === 0).length;
    const degraded = m.gwApps.filter((r) => r.client !== "" && r.degraded).length;
    const essDown = m.essentials.filter((e) => e.status === "fail" || e.status === "partial").length;
    const fails = failureEvents(m.events, m.now, m.winS);
    const badEvents = fails.client.length, pathDowns = fails.path.length;
    const fresh = state.prev ? m.convs.filter((c) => !state.prev.has(convKey(c))).length : null;
    // No flow source at all (no switch flow records, no SRX session table, e.g. a
    // client behind an SSR): show "—", not 0, which would read as "no traffic".
    const noSource = noFlowSource(m);
    const appUp = m.clientApps.reduce((n, r) => n + numOr0(r.up), 0), appDown = m.clientApps.reduce((n, r) => n + numOr0(r.down), 0);
    const dash = (v) => (noSource ? "—" : v);
    const tiles = [
      noSource ? tile("—", m.gateways.length ? "No switch flow records, and SSR sessions are not readable" : "No switch flow records and no WAN edge", "var(--warn)") : null,
      tile(dash(fmtInt(m.flows.length)), "Flows in the past " + m.winKey, "#1f4e78"),
      tile(dash(fmtInt(m.convs.length)), fresh === null ? "Conversations" : "Conversations (" + fresh + " new)", "var(--accent)"),
      tile(dash(fmtInt(remoteHosts(m.convs).length)), "Remote hosts", "var(--accent)"),
      noSource && m.clientApps.length
        ? tile(fmtBytesShort(appUp), "Sent by the client (Mist app data)", UP_COLOUR)
        : tile(dash(fmtBytesShort(totalUp)), "Sent by the client (est.)", UP_COLOUR),
      noSource && m.clientApps.length
        ? tile(fmtBytesShort(appDown), "Received by the client (Mist app data)", DOWN_COLOUR)
        : tile(dash(fmtBytesShort(totalDown)), "Received by the client (est.)", DOWN_COLOUR),
      m.clientApps.length || noSource ? tile(m.clientApps.length ? fmtInt(m.clientApps.length) : "—", "Applications used (Mist app data)", "var(--accent)") : null,
      tile(dash(fmtInt(broken)), "No reply / failed TCP", !noSource && broken ? "var(--crit)" : "var(--subtle)"),
      tile(dash(fmtInt(shortish)), "Many short TCP flows", !noSource && shortish ? "var(--warn)" : "var(--subtle)"),
      tile(dash(fmtInt(essDown)), "Essential services not answering", !noSource && essDown ? "var(--crit)" : "var(--subtle)"),
      tile(fmtInt(badEvents), "Client failure events", badEvents ? "var(--warn)" : "var(--subtle)"),
      m.gateways.length ? tile(fmtInt(pathDowns), "WAN path downs (gateway, not this client)", pathDowns ? "var(--warn)" : "var(--subtle)") : null,
      tile(m.sessions.length ? fmtInt(noReply) + " / " + fmtInt(m.sessions.length) : "—", "SRX sessions without reply", noReply ? "var(--crit)" : "var(--subtle)"),
      tile(fmtInt(degraded), "Client apps degraded on the WAN edge", degraded ? "var(--warn)" : "var(--subtle)"),
      tile(fmtInt(m.calls.length), "Teams / Zoom calls", "var(--occ-site)"),
    ];

    // The path the traffic takes.
    const hops = [];
    let n = 1;
    const c = m.client;
    const linkLv = worstLevel([...m.link.wifi, ...m.link.ports.flatMap((p) => p.rows)]);
    hops.push(hopBox(n++, c.kind, c.name, [c.mac, c.ip, c.vlans && "VLAN " + c.vlans, c.username && "User " + c.username],
      linkLv === "crit" ? "var(--crit)" : linkLv === "warn" ? "var(--warn)" : "var(--accent)"));
    if (c.ap) hops.push(arrow(), hopBox(n++, "Access point", c.ap, [c.ssid && "SSID " + c.ssid], "var(--good)"));
    for (const p of m.points) {
      hops.push(arrow(), hopBox(n++, "Switch", p.name, [p.ports && "Port " + p.ports, p.error ? "Flow records: " + p.error : p.probe ? { none: "no flow records collected", old: "no recent flow records", "other-clients": "records, none for this client" }[p.probe.state] : plural(p.flows, "flow record"), p.via],
        p.error || (p.probe && p.probe.state === "none") ? "var(--crit)" : p.flows ? "var(--good)" : "var(--warn)"));
    }
    for (const g of m.gateways) hops.push(arrow(), hopBox(n++, g.kind + " WAN edge", g.name, [g.model, g.note], g.level));
    hops.push(arrow(), hopBox(n++, "Remote", plural(remoteHosts(m.convs).length, "host"), [plural(m.convs.length, "conversation")], broken ? "var(--crit)" : "var(--subtle)"));

    const services = serviceTotals(m.convs).slice(0, 12);
    tableCard = card(step(8, "Conversations"), conversationTable(m, ctx, state),
      h("div", { className: "muted", style: HINT, text: "Click a row for its individual flows. \"Only this client fails\" and \"fails for everyone\" come from asking the same switch about other clients' flows to that destination. Bytes are estimates where the switch sampled (sFlow); sampled conversations are never flagged, since sampling can miss a reply." }));

    clear(view,
      h("div", { className: "card", style: PANEL },
        h("div", { className: "row", style: "flex-wrap:wrap;gap:.6rem;margin-bottom:.6rem;" },
          h("div", { style: "min-width:0;" },
            h("div", { style: TITLE + "margin:0;" }, "Client Flow Explorer  ", h("span", { className: "accent", text: c.name })),
            h("div", { className: "muted", style: "font-size:12px;", text: m.subtitle })),
          h("div", { style: "display:flex;gap:.5rem;flex-wrap:wrap;align-items:center;" },
            hooks.refresh ? h("label", { style: "display:flex;gap:.4rem;align-items:center;font-size:13px;margin-right:.3rem;", title: "Read the flows again every " + LIVE_SECS + " seconds and mark what is new" }, liveBox, "Live") : null,
            hooks.refresh ? refreshBtn : null, fsBtn, xlsxBtn, csvBtn)),
        h("div", { style: "margin-bottom:.6rem;" }, statusText),
        verdictBox(m.findings),
        h("div", { style: "display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:8px;" }, tiles)),
      card(step(1, "Path the client's traffic takes"),
        h("div", { style: "display:flex;flex-wrap:wrap;gap:.5rem;align-items:stretch;" }, hops)),
      card(step(2, "The client's own link"), linkPanel(m)),
      card(step(3, "Essential services"), essentialsPanel(m),
        h("div", { className: "muted", style: HINT, text: "Worked out from the client's own flows: did its DNS, DHCP, NTP, Kerberos, LDAP and RADIUS traffic get replies? Hover a box for the detail." })),
      card(step(4, "Flow map"), flowMap(m, pick)),
      card(step(5, "Flows over time"), legend(),
        h("div", { className: "muted", style: "font-size:12px;margin:-.2rem 0 .5rem;" },
          h("span", { style: "color:var(--crit);", text: "◆ " }), "failure event   ", h("span", { style: "color:var(--good);", text: "◆ " }), "success event   ",
          h("span", { className: "muted", text: "◆ " }), "other event (roam, DHCP…)   ", h("span", { style: "color:var(--occ-site);", text: "▬ " }), "call"),
        timeline(m, pick)),
      h("div", { style: "display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,26rem),1fr));gap:0 1rem;" },
        card(step(6, "Traffic by service"), services.length ? barList(services, (r) => r.name, (r) => plural(r.convs, "conv")) : h("div", { className: "muted", style: EMPTY, text: "No flows." })),
        card(step(7, "Applications"),
          h("div", { className: "subtle", style: CAPS + "margin-bottom:.4rem;", text: "This client, as Mist identified them" }),
          m.clientApps.length ? barList(m.clientApps.slice(0, 12), (r) => r.name)
            : h("div", { className: "muted", style: EMPTY, text: "Mist has no application breakdown for this client." }),
          m.clientApps.length ? h("div", { className: "muted", style: HINT, text: "↑ is Mist's tx_bytes and ↓ its rx_bytes for the application. \"Unknown\" is traffic Mist could not identify." }) : null,
          h("div", { className: "subtle", style: CAPS + "margin:.9rem 0 .4rem;", text: "Through the WAN edge (SSR / SRX)" }),
          wanAppsPanel(m)),
        card(step("7b", m.usage.matched ? "WAN policies and ports for network \"" + m.usage.network + "\"" : "WAN policies and ports, all networks"), usagePanel(m))),
      tableCard,
      card(step(9, "Teams / Zoom calls"), callsPanel(m, ctx)),
      card(step(10, "SRX sessions"), sessionTable(m)),
      h("details", { className: "card", style: PANEL, open: !m.flows.length },
        h("summary", { style: "cursor:pointer;font-weight:600;", text: "Where the tool looked, and " + plural(m.events.length, "client event") }),
        h("div", { style: "overflow:auto;margin-top:.6rem;" }, h("table", { className: "ap-table" },
          h("thead", null, h("tr", null, ["Switch", "Port(s)", "Why", "Flow records", "Result"].map((t) => h("th", { style: CELL, text: t })))),
          h("tbody", null, m.points.map((p) => h("tr", null,
            h("td", { style: CELL, text: p.name }), h("td", { style: CELL, text: p.ports }), h("td", { className: "muted", style: CELL, text: p.via }),
            h("td", { style: CELL + NUMS, text: fmtInt(p.flows) }), h("td", { className: p.error ? "crit" : p.probe ? "warn" : "good", style: "overflow-wrap:anywhere;min-width:16rem;", text: p.error || (p.probe ? p.probe.text : "OK") })))))),
        m.events.length ? h("div", { style: "overflow:auto;max-height:18rem;margin-top:.8rem;" }, h("table", { className: "ap-table" },
          h("thead", null, h("tr", null, ["Time", "Source", "Event", "Detail"].map((t) => h("th", { style: CELL, text: t })))),
          h("tbody", null, m.events.slice().reverse().slice(0, 200).map((e) => h("tr", null,
            h("td", { style: CELL + NUMS, text: ctx.fmtTime(e.t) }), h("td", { style: CELL, text: e.source }),
            h("td", { className: e.level === "crit" ? "crit" : e.level === "good" ? "good" : "", style: CELL, text: e.type }),
            h("td", { className: "muted", style: "overflow-wrap:anywhere;", text: e.text })))))) : null,
        h("div", { className: "muted", style: HINT, text: "SSR session tables, ping and traceroute are not shown: Mist streams their output on a live channel that tools cannot open. SSR is covered through its application visibility and application-health SLE." })));
    drawStatus();
    if (keepScroll !== null) view.scrollTop = keepScroll;
  }

  draw();
  clear(root, view);
}

export default {
  id: "client-flows",
  name: "Client Flow Explorer",
  description:
    "The application flows of a site: every application seen by the APs and the SSR or SRX WAN edge, with bytes each way "
    + "and health. Pick one to list its live SRX sessions and the client MACs that used it; click a MAC to open that "
    + "client's own flows, link, events and calls in a pop-out. Sessions with no reply and degraded apps are flagged in red.",
  tag: "Mist API · device CLI",
  level: "Site · Client",
  notice: "Shows client identity (MAC, hostname, IP, username) and who it talks to. Treat the export as personal data.",
  needs: { mistToken: true, org: true },
  scope: "site",
  params: [
    {
      id: "client",
      label: "Open a client too (optional)",
      placeholder: "aa:bb:cc:dd:ee:ff, 10.1.2.3, jsmith or LAPTOP-42",
      hint: "MAC, IP address, username or hostname: opens that client in a pop-out over the site view. With \"All sites in the org\" ticked, the tool shows only this client and finds its site.",
    },
    {
      id: "window",
      type: "select",
      label: "Flows from the past",
      options: [
        { value: "15m", label: "15 minutes" },
        { value: "1h", label: "1 hour" },
        { value: "6h", label: "6 hours" },
        { value: "1d", label: "1 day" },
      ],
      default: "1h",
    },
    {
      id: "srx",
      type: "checkbox",
      label: "Read live sessions from SRX gateways",
      default: true,
      hint: "Runs read-only `show security flow session` through Mist's remote shell. Needs an admin-level token.",
    },
    {
      id: "maxSessions", type: "number", label: "Most SRX sessions to read per gateway", default: DEFAULT_MAX_SESSIONS,
      hint: "A busier SRX is read per client instead, for the clients of the application you pick.",
    },
    { id: "remoteIp", label: "Client pop-outs: only to / from this IP (optional)", placeholder: "e.g. 52.112.0.10" },
    { id: "remotePort", type: "number", label: "Client pop-outs: only this remote port (optional)", hint: "e.g. 443 for HTTPS, 3478 for Teams media." },
    {
      id: "protocol",
      type: "select",
      label: "Client pop-outs: protocol",
      options: [
        { value: "", label: "Any" }, { value: "tcp", label: "TCP" },
        { value: "udp", label: "UDP" }, { value: "icmp", label: "ICMP" },
      ],
      default: "",
    },
    {
      id: "everySwitch",
      type: "checkbox",
      label: "Client pop-outs: look on every switch at the site",
      default: false,
      hint: "Off: only the switch the client (or its AP) is plugged into. On: also distribution and core switches.",
    },
    { id: "maxFlows", type: "number", label: "Client pop-outs: most flow records per switch", default: DEFAULT_MAX_FLOWS },
  ],

  async run(ctx) { return runTool(ctx); },
};

// ---- One client: its flows, sessions, link, events and apps ------------------
//
// Opened from the site view as a pop-out tile, or run on its own (tests, and
// "All sites" with a client given). Returns { result, model, refresh }.
async function clientRun(ctx, P) {
    const q = classifyQuery(P.client);
    const winKey = WINDOWS[P.window] ? P.window : "1h";
    const winS = WINDOWS[winKey];
    const lookback = winS > 86400 ? "7d" : "1d";
    const maxFlows = Math.max(100, Math.min(50000, Number(P.maxFlows) || DEFAULT_MAX_FLOWS));
    const remoteIp = String(P.remoteIp || "").trim();
    const remotePort = Number(P.remotePort) || null;
    const protocol = String(P.protocol || "").toLowerCase();
    const scope = await ctx.targetSites();
    const inScope = new Set(scope.sites.map((s) => s.id));
    const siteName = (id) => scope.orgSites.find((s) => s.id === id)?.name || id;
    let quiet = false;                     // live refreshes do not write to the activity log
    const say = (m, kind) => { if (!quiet) ctx.log(m, kind); };
    const soft = async (label, fn) => {
      try { return await fn(); } catch (e) { say(`${label}: ${e.message}`, "info"); return null; }
    };
    const notes = [];

    // ---- 1. Who is it? ---------------------------------------------------------
    ctx.status("Finding the client…");
    const org = `/orgs/${ctx.orgId}`;
    const byKind = (wl, wd, wn, nc) => ({ wl, wd, wn, nc });
    const p = q.kind === "mac"
      ? byKind({ mac: q.value }, { mac: q.value }, { mac: q.value }, { mac: q.value })
      : q.kind === "ip"
        ? byKind({ ip: q.value }, { ip: q.value }, { ip: q.value }, null)
        : byKind({ text: q.value }, { text: q.value }, { hostname: q.value }, { username: q.value });
    const common = { duration: lookback, limit: 100 };
    const [wl, wd, wn, nc, nc2] = await Promise.all([
      soft("Wireless client search", () => ctx.mistGet(`${org}/clients/search`, { ...p.wl, ...common })),
      soft("Wired client search", () => ctx.mistGet(`${org}/wired_clients/search`, { ...p.wd, ...common })),
      soft("WAN client search", () => ctx.mistGet(`${org}/wan_clients/search`, { ...p.wn, ...common })),
      p.nc ? soft("NAC client search", () => ctx.mistGet(`${org}/nac_clients/search`, { ...p.nc, ...common })) : null,
      q.kind === "text" ? soft("NAC hostname search", () => ctx.mistGet(`${org}/nac_clients/search`, { hostname: q.value, ...common })) : null,
    ]);
    let ids = mergeIdentities({
      wireless: resultsOf(wl), wired: resultsOf(wd), wan: resultsOf(wn), nac: [...resultsOf(nc), ...resultsOf(nc2)],
    }).filter((i) => !i.siteId || inScope.has(i.siteId));
    // A MAC means that one client, whatever else a search hands back.
    if (q.kind === "mac" && ids.some((i) => i.mac === q.value)) ids = ids.filter((i) => i.mac === q.value);

    if (!ids.length) {
      if (q.kind !== "ip") throw new Error(`No client matching "${q.value}" was seen in ${scope.label} in the past ${lookback === "7d" ? "7 days" : "day"}.`);
      if (scope.all) throw new Error(`No client record has IP ${q.value}. Pick its site (untick "All sites in the org") to search the switches for that address anyway.`);
      ids = [{ mac: "", siteId: scope.sites[0].id, kinds: new Set(["ip only"]), ips: new Set([q.value]), vlans: new Set(),
        hostname: "", username: "", ssid: "", ap: "", lastSeen: 0, ports: [] }];
      notes.push(`No client record has IP ${q.value}; searched the site's switches for the address alone.`);
    }
    if (q.kind === "ip") for (const i of ids) i.ips.add(q.value);
    for (const i of ids) if (!i.siteId) i.siteId = scope.sites.length === 1 ? scope.sites[0].id : "";
    ids = ids.filter((i) => i.siteId);
    if (ids.length > MAX_CLIENTS) {
      notes.push(`${ids.length} clients matched "${q.value}"; the ${MAX_CLIENTS} seen most recently are shown.`);
      ids = ids.slice(0, MAX_CLIENTS);
    }
    if (!ids.length) throw new Error("The matching client has no site in scope.");
    ctx.log(`${ids.length} client(s): ${ids.map((i) => `${i.mac ? formatMac(i.mac) : "?"} [${[...i.ips].join(", ") || "no IP"}]`).join("; ")}`, "ok");
    const first = ids[0];
    const allIps = new Set(ids.flatMap((i) => [...i.ips]));
    const who = first.hostname || first.username || (first.mac ? formatMac(first.mac) : q.value);

    // ---- 2. Where does its traffic pass? --------------------------------------
    const siteIds = [...new Set(ids.map((i) => i.siteId))];
    const devices = new Map();   // siteId -> stats/devices rows
    await Promise.all(siteIds.map(async (s) => {
      devices.set(s, (await soft(`Device stats at ${siteName(s)}`, () => ctx.getAll(`/sites/${s}/stats/devices`, { type: "all" }))) || []);
    }));
    const switchesAt = (s) => devices.get(s).filter((d) => d.type === "switch");
    const gatewaysAt = (s) => devices.get(s).filter((d) => d.type === "gateway");
    const devName = (s, mac) => devices.get(s).find((d) => hexMac(d.mac) === mac)?.name || formatMac(mac);
    const swName = (mac) => devName(siteIds.find((s) => devices.get(s).some((d) => hexMac(d.mac) === mac)) || siteIds[0], mac);

    const points = new Map();   // `${site}|${switchMac}` -> observation point
    const addPoint = (siteId, switchMac, port, via) => {
      const key = `${siteId}|${switchMac}`;
      const pt = points.get(key) || { siteId, switchMac, ports: new Set(), via: new Set(), flows: 0, error: "" };
      if (port) pt.ports.add(port);
      pt.via.add(via);
      points.set(key, pt);
    };
    for (const i of ids) {
      for (const pt of i.ports) addPoint(i.siteId, pt.switchMac, pt.port, "client's switch port");
      if (i.ap) {
        const ap = devices.get(i.siteId).find((d) => hexMac(d.mac) === i.ap);
        const lldp = ap?.lldp_stat || arr(ap?.lldp_stats)[0] || {};
        let up = hexMac(lldp.chassis_id);
        const known = switchesAt(i.siteId).map((d) => hexMac(d.mac));
        if (!known.includes(up)) {
          const w = await soft("AP uplink lookup", () => ctx.mistGet(`/sites/${i.siteId}/wired_clients/search`, { mac: i.ap, limit: 10 }));
          const hit = resultsOf(w).flatMap((r) => arr(r.device_mac_port))[0];
          up = hit ? hexMac(hit.device_mac) : "";
          if (up) addPoint(i.siteId, up, hit.port_id, `uplink of AP ${devName(i.siteId, i.ap)}`);
        } else {
          addPoint(i.siteId, up, lldp.port_id || "", `uplink of AP ${devName(i.siteId, i.ap)}`);
        }
        if (!up) notes.push(`Could not tell which switch AP ${devName(i.siteId, i.ap)} is plugged into.`);
      }
    }
    // Ports worth a health check: the client's own, or its AP's uplink.
    const edgePorts = [...points.values()].flatMap((pt) => [...pt.ports].map((port) => ({ siteId: pt.siteId, switchMac: pt.switchMac, port })))
      .slice(0, MAX_LINK_PORTS);
    if (P.everySwitch || !points.size) {
      if (!points.size && !P.everySwitch) notes.push("The client's switch was not found, so every switch at the site was searched.");
      for (const s of siteIds) for (const d of switchesAt(s)) addPoint(s, hexMac(d.mac), "", "every switch at the site");
    }

    // ---- 3. The parts a live refresh reads again ---------------------------------
    const live = { now: 0, flows: [], convs: [], sessions: [], srxNotes: [], events: [], calls: [] };
    const peers = new Map();        // convKey -> peerVerdict, kept between refreshes
    const hostNames = new Map();    // remote IP -> name Mist knows it by
    const lookedUp = new Set();
    for (const s of siteIds) for (const d of devices.get(s)) if (d.ip && d.name) hostNames.set(String(d.ip), `${d.name} (${d.type})`);

    async function flowPages(siteId, switchMac, prm, cap) {
      const path = `/sites/${siteId}/devices/${mistDeviceId(switchMac)}/flow_records/search`;
      const out = [];
      for (let page = 0; page < 100 && out.length < cap; page += 1) {
        const res = await ctx.mistGet(path, prm);
        // mistGet answers a 404 with null rather than throwing.
        if ((res === null || res === undefined) && page === 0) throw new Error("flow records are not available on this switch (404)");
        const batch = resultsOf(res);
        out.push(...batch);
        if (!batch.length || !res?.search_after || (Number.isFinite(res.total) && out.length >= res.total)) break;
        prm.search_after = res.search_after;
      }
      return out;
    }

    async function readFlows() {
      const now = Math.floor(Date.now() / 1000);
      const raw = [];
      const jobs = [];
      for (const pt of points.values()) {
        pt.flows = 0; pt.error = "";
        const ipsHere = [...new Set(ids.filter((i) => i.siteId === pt.siteId).flatMap((i) => [...i.ips]))];
        for (const ip of ipsHere) {
          for (const asSrc of [true, false]) {
            jobs.push(async () => {
              if (ctx.signal.aborted) return;
              const prm = { start: now - winS, end: now, limit: PAGE, sort: "-timestamp" };
              prm[asSrc ? "src_ip" : "dst_ip"] = ip;
              if (remoteIp) prm[asSrc ? "dst_ip" : "src_ip"] = remoteIp;
              if (remotePort) prm[asSrc ? "dst_port" : "src_port"] = remotePort;
              if (protocol) prm.protocol = protocol;
              try {
                const got = await flowPages(pt.siteId, pt.switchMac, prm, maxFlows);
                for (const r of got) raw.push({ ...r, device_mac: r.device_mac || pt.switchMac });
                pt.flows += got.length;
              } catch (e) {
                pt.error = e.message;
              }
            });
          }
        }
      }
      let done = 0;
      await ctx.pool(ctx.POOL_LIMIT, jobs.map((j) => async () => { await j(); if (!quiet) ctx.progress(++done, jobs.length, "Flow records"); }));
      for (const pt of points.values()) if (pt.error) say(`Flow records on ${devName(pt.siteId, pt.switchMac)}: ${pt.error}`, "err");
      // A switch that answered with nothing: does it have any flow records at all?
      const empty = [...points.values()].filter((pt) => !pt.error && !pt.flows);
      for (const pt of points.values()) if (pt.flows || pt.error) pt.probe = null;
      await ctx.pool(ctx.POOL_LIMIT, empty.slice(0, MAX_EMPTY_PROBES).map((pt) => async () => {
        if (ctx.signal.aborted) return;
        const path = `/sites/${pt.siteId}/devices/${mistDeviceId(pt.switchMac)}/flow_records/search`;
        try {
          const inWin = await ctx.mistGet(path, { start: now - winS, end: now, limit: 100, sort: "-timestamp" });
          const day = resultsOf(inWin).length || winS >= 86400 ? null : await ctx.mistGet(path, { start: now - 86400, end: now, limit: 20, sort: "-timestamp" });
          pt.probe = diagnoseEmpty(inWin, day, allIps, winKey);
          say(`${devName(pt.siteId, pt.switchMac)}: ${pt.probe.text}`, "info");
        } catch (e) {
          pt.probe = null;
          say(`Flow record check on ${devName(pt.siteId, pt.switchMac)}: ${e.message}`, "info");
        }
      }));
      live.now = now;
      live.flows = dedupeFlows(raw.map((r) => orientFlow(r, allIps)).filter(Boolean));
      live.convs = conversations(live.flows);
      say(`${live.flows.length} flow(s) in ${live.convs.length} conversation(s)`, live.flows.length ? "ok" : "info");
    }

    async function readSessions() {
      const sessions = [], srxNotes = [];
      if (!P.srx) return;
      for (const s of siteIds) {
        for (const gw of gatewaysAt(s)) {
          const name = gw.name || formatMac(gw.mac);
          if (!/srx/i.test(String(gw.model || ""))) {
            srxNotes.push(`${name} (${gw.model || "gateway"}): not an SRX, so no session table (SSR sessions are not readable by tools); see WAN Edge Apps.`);
            continue;
          }
          const ips = [...new Set(ids.filter((i) => i.siteId === s).flatMap((i) => [...i.ips]))]
            .filter((ip) => /^[0-9a-f.:]+$/i.test(ip)).slice(0, MAX_SRX_IPS);
          for (const ip of ips) {
            for (const dir of ["source-prefix", "destination-prefix"]) {
              try {
                const json = await ctx.junosShow(s, gw.mac, `show security flow session ${dir} ${ip}`);
                for (const x of srxSessions(json)) {
                  if (remoteIp && x.src !== remoteIp && x.dst !== remoteIp) continue;
                  sessions.push({ gateway: name, ...x });
                }
              } catch (e) {
                srxNotes.push(`${name}: ${e.message}`);
                break;
              }
            }
          }
        }
      }
      const seenSess = new Set();
      for (let k = sessions.length - 1; k >= 0; k -= 1) {
        const key = `${sessions[k].gateway}|${sessions[k].id}`;
        if (seenSess.has(key)) sessions.splice(k, 1); else seenSess.add(key);
      }
      live.sessions = sessions; live.srxNotes = srxNotes;
      if (sessions.length) say(`${sessions.length} SRX session(s)`, "ok");
    }

    // "Is it just this client?" For each dead destination, do other clients on
    // the same switch reach it?
    async function readPeers() {
      const dead = live.convs.filter((c) => convLevel(c) === "crit" && !c.clientIsServer && !peers.has(convKey(c))).slice(0, MAX_PEER_CHECKS);
      const usable = [...points.values()].filter((pt) => !pt.error).slice(0, 2);
      if (!dead.length || !usable.length) return;
      if (!quiet) ctx.status("Checking whether other clients reach the failing destinations…");
      await ctx.pool(ctx.POOL_LIMIT, dead.map((c) => async () => {
        if (ctx.signal.aborted) return;
        const recs = [];
        try {
          for (const pt of usable) {
            const base = { start: live.now - winS, end: live.now, limit: 200, sort: "-timestamp", protocol: c.protocol };
            recs.push(...await flowPages(pt.siteId, pt.switchMac, { ...base, dst_ip: c.remoteIp, ...(c.servicePort ? { dst_port: c.servicePort } : {}) }, 200));
            recs.push(...await flowPages(pt.siteId, pt.switchMac, { ...base, src_ip: c.remoteIp, ...(c.servicePort ? { src_port: c.servicePort } : {}) }, 200));
          }
          peers.set(convKey(c), peerVerdict(recs, allIps, c.remoteIp));
        } catch (e) {
          say(`Other-client check for ${c.remoteIp}: ${e.message}`, "info");
        }
      }));
    }

    // Names for internal remote hosts: Mist devices by their IP, then clients.
    async function readNames() {
      const want = remoteHosts(live.convs).map((r) => r.ip)
        .filter((ip) => ipScope(ip) === "internal" && !hostNames.has(ip) && !lookedUp.has(ip)).slice(0, MAX_NAME_LOOKUPS);
      await ctx.pool(ctx.POOL_LIMIT, want.map((ip) => async () => {
        if (ctx.signal.aborted) return;
        lookedUp.add(ip);
        for (const s of siteIds) {
          const [a, b] = await Promise.all([
            soft("Name lookup", () => ctx.mistGet(`/sites/${s}/wired_clients/search`, { ip, limit: 1 })),
            soft("Name lookup", () => ctx.mistGet(`/sites/${s}/clients/search`, { ip, limit: 1 })),
          ]);
          const w = resultsOf(a)[0], c = resultsOf(b)[0];
          const name = w?.dhcp_hostname || c?.last_hostname || arr(c?.hostname)[0] || "";
          if (name) { hostNames.set(ip, name); break; }
        }
      }));
    }

    // Events and calls of the first matching client, and the WAN edge's path
    // events, over the same window.
    async function readEvents() {
      const s = first.siteId, t0 = live.now - Math.max(winS, 3600), win = { start: t0, end: live.now };
      const m = first.mac;
      const [we, ne, ge, calls, ...paths] = await Promise.all([
        m && first.kinds.has("wireless") ? soft("Client events", () => ctx.mistGet(`/sites/${s}/clients/${m}/events`, { ...win, limit: 500 })) : null,
        m ? soft("NAC events", () => ctx.mistGet(`/sites/${s}/nac_clients/events/search`, { mac: m, ...win, limit: 200 })) : null,
        m && first.kinds.has("wan") ? soft("WAN client events", () => ctx.mistGet(`/sites/${s}/wan_clients/events/search`, { mac: m, ...win, limit: 200 })) : null,
        m ? soft("Calls", () => ctx.mistGet(`/sites/${s}/stats/calls/search`, { mac: m, ...win, limit: 50 })) : null,
        ...gatewaysAt(s).slice(0, 2).map((gw) => soft("Service path events", () => ctx.mistGet(`/sites/${s}/services/events/search`, { mac: hexMac(gw.mac), ...win, limit: 200 }))),
      ]);
      live.events = mergeEvents({ wireless: resultsOf(we), nac: resultsOf(ne), wan: resultsOf(ge), path: paths.flatMap(resultsOf) });
      const old = new Map(live.calls.map((c) => [c.key, c]));
      const list = resultsOf(calls).map((c) => ({
        key: `${c.meeting_id || ""}|${c.start_time || ""}`, app: c.app || "", meetingId: c.meeting_id || "",
        start: numOr0(c.start_time), end: numOr0(c.end_time), audio: c.audio_quality ?? "", video: c.video_quality ?? "",
        share: c.screen_share_quality ?? "", rating: c.rating ?? "", leave: c.leave_reason || "", provider: c.service_provider || "",
        wired: c.wired === true ? "Wired" : c.wired === false ? "Wi-Fi" : "", factors: null,
      })).sort((a, b) => b.start - a.start);
      for (const c of list) if (old.get(c.key)?.factors) c.factors = old.get(c.key).factors;
      for (const c of list.filter((x) => !x.factors && x.meetingId).slice(0, MAX_CALL_DETAILS)) {
        const res = await soft("Call troubleshooting", () => ctx.mistGet(`/sites/${s}/stats/calls/client/${m}/troubleshoot`,
          { meeting_id: c.meetingId, ...win }));
        c.factors = callFactors(res);
      }
      live.calls = list;
    }

    await readFlows();
    await readSessions();
    await readPeers();
    await readNames();
    await readEvents();

    // ---- 4. Link health: is the client's own link the problem? -------------------
    ctx.status("Reading the client's link…");
    const link = { wifi: [], ports: [] };
    if (first.kinds.has("wireless") && first.mac) {
      link.wifi = wifiHealth(await soft("Client Wi-Fi stats", () => ctx.mistGet(`/sites/${first.siteId}/stats/clients/${first.mac}`)));
    }
    for (const ep of edgePorts) {
      const res = await soft("Port stats", () => ctx.mistGet(`/sites/${ep.siteId}/stats/ports/search`, { mac: ep.switchMac, port_id: ep.port, limit: 1 }));
      const rows = portHealth(resultsOf(res)[0]);
      if (rows.length) link.ports.push({ name: `${devName(ep.siteId, ep.switchMac)} ${ep.port}`, rows });
    }

    // ---- 5. WAN edge applications and path usage (SSR and SRX) -----------------
    const gwApps = [];
    const gwNotes = [];
    const usage = { network: first.network || "", matched: false, rows: [] };
    const tStart = live.now - Math.max(winS, 3600);
    for (const s of siteIds) {
      const gws = gatewaysAt(s);
      if (!gws.length || ctx.signal.aborted) continue;
      const nameOf = (gw) => gw.name || formatMac(gw.mac);
      const label = gws.map(nameOf).join(", ");
      const kind = [...new Set(gws.map((gw) => (/srx/i.test(String(gw.model || "")) ? "SRX" : "SSR")))].join(" / ");
      const macsHere = new Set(ids.filter((i) => i.siteId === s && i.mac).map((i) => i.mac));
      ctx.status(`Applications through ${label}…`);
      let found = null;
      if (!macsHere.size) gwNotes.push(`${label}: Mist lists WAN edge applications per client MAC, and this client was found by IP only.`);
      else {
        try { found = await gatewayAppsForClient(ctx, s, macsHere); }
        catch (e) { gwNotes.push(`${label}: application visibility unavailable (${e.message}).`); }
      }
      // The application SLE's name differs between releases: ask the gateway which it has.
      const degraded = new Map();
      for (const gw of gws.slice(0, 2)) {
        const id = gw.id || mistDeviceId(gw.mac);
        const list = await soft(`SLE list on ${nameOf(gw)}`, () => ctx.mistGet(`/sites/${s}/sle/gateway/${id}/metrics`));
        const metric = [...arr(list?.enabled), ...arr(list?.supported)].map(String).find((x) => /application/i.test(x));
        if (metric) {
          const sle = await soft(`Application health on ${nameOf(gw)}`, () => ctx.mistGet(
            `/sites/${s}/sle/gateway/${id}/metric/${encodeURIComponent(metric)}/impacted-applications`, { start: tStart, end: live.now }));
          for (const a of impactedApps(sle)) degraded.set(a.app.toLowerCase(), a);
        }
        // Which policies and WAN ports the WAN edge used, per network.
        const wu = await soft(`WAN path usage on ${nameOf(gw)}`, () => ctx.mistGet(`/sites/${s}/wan_usages/search`, { mac: hexMac(gw.mac), duration: lookback, limit: 1000 }));
        for (const u of wanUsage(resultsOf(wu))) usage.rows.push({ gateway: nameOf(gw), ...u });
      }
      if (found) {
        if (found.of > found.checked) gwNotes.push(`${label}: the client was looked for in the ${found.checked} busiest of ${found.of} WAN edge apps.`);
        for (const a of found.apps) {
          const d = degraded.get(a.app.toLowerCase());
          gwApps.push({ gateway: label, kind, app: a.app, client: a.clientCount, gw: a.siteCount,
            ips: [...macsHere].map(formatMac).join(", "), degraded: d ? `${d.pct}% of ${d.total}` : "",
            __style: d && d.pct >= 10 ? "red" : d && d.pct > 0 ? "yellow" : undefined });
        }
      }
      for (const d of degraded.values()) {
        if (!gwApps.some((r) => r.gateway === label && r.app.toLowerCase() === d.app.toLowerCase()) && d.degraded > 0) {
          gwApps.push({ gateway: label, kind, app: d.name || d.app, client: "", gw: "", ips: "(not seen from this client)",
            degraded: `${d.pct}% of ${d.total}`, __style: "yellow" });
        }
      }
    }
    // Keep the client's own network when the WAN edge knows it; otherwise show them all.
    const mineUsage = usage.network ? usage.rows.filter((u) => u.tenant === usage.network) : [];
    if (mineUsage.length) { usage.rows = mineUsage; usage.matched = true; }
    if (gwApps.length) ctx.log(`${gwApps.filter((r) => r.client !== "").length} app(s) seen from the client on the WAN edge`, "ok");

    // ---- 6. Application insights (wireless) -----------------------------------
    const apps = [];
    // Any client Mist knows by MAC: the insight answers for wired and WAN edge clients too.
    const wirelessIds = ids.filter((i) => i.mac).slice(0, 2);
    if (wirelessIds.length) {
      const catalog = await soft("Insight metric list", () => ctx.mistGet("/const/insight_metrics"));
      const entries = Array.isArray(catalog) ? catalog.map((m) => [m?.key || m?.name, m]) : Object.entries(catalog || {});
      const metrics = entries
        .filter(([k, m]) => k && APP_METRIC_RE.test(k) && (!m?.scopes || arr(m.scopes).map(String).includes("client")))
        .map(([k]) => String(k)).filter((k) => k !== "top-app-by-bytes").slice(0, MAX_APP_METRICS - 1);
      metrics.unshift("top-app-by-bytes");       // confirmed live: rows of app, rx_bytes, tx_bytes, total_bytes
      for (const i of wirelessIds) {
        for (const m of metrics) {
          const res = await soft(`Insight ${m}`, () => ctx.mistGet(`/sites/${i.siteId}/insights/client/${i.mac}/${encodeURIComponent(m)}`,
            { duration: lookback }));
          for (const r of appRows(m, res)) apps.push({ client: formatMac(i.mac), ...r });
        }
      }
    }

    // ---- 7. Findings, sheets and the model the view draws ---------------------------
    const PEER_TEXT = { "only-this-client": "only this client fails", everyone: "fails for everyone", "no-one-else": "no other client tried" };
    function build() {
      const { flows, convs, sessions, srxNotes, events, calls, now } = live;
      const findings = [];
      const add = (sev, check, detail) => findings.push({ sev, check, detail, __style: sev === "Problem" ? "red" : sev === "Check" ? "yellow" : sev === "OK" ? "green" : undefined });
      const sevOf = (lv) => (lv === "crit" ? "Problem" : lv === "warn" ? "Check" : "OK");
      const failed = [...points.values()].filter((pt) => pt.error);
      const searched = [...points.values()].filter((pt) => !pt.error);
      if (!points.size) add("Check", "Where to look", "No switch was found for this client.");
      else if (!searched.length) add("Problem", "Flow records", `None of the ${points.size} switch(es) answered: ${failed[0].error}. Flow records need a manageable switch with flow collection on.`);
      else if (flows.length) add("OK", "Flow records", `${flows.length} flow(s) from ${searched.length} switch(es) in the past ${winKey}.`);
      else {
        const probed = searched.filter((pt) => pt.probe);
        if (!probed.length) add("Check", "Flow records", `No flows for this client in the past ${winKey} on ${searched.length} switch(es), and the tool could not check why.`);
        for (const pt of probed) add(pt.probe.state === "none" ? "Problem" : "Check", `No flows on ${devName(pt.siteId, pt.switchMac)}`, pt.probe.text);
        if (probed.length && probed.every((pt) => pt.probe.state === "none") && !P.everySwitch) {
          add("Info", "Next step", "Tick \"Look on every switch at the site\" to find a switch that does collect flow records. Without any, only the SRX sessions, WAN edge apps, link health, events and calls below apply.");
        }
      }

      if (link.wifi.length) {
        const lv = worstLevel(link.wifi);
        add(sevOf(lv), "Wi-Fi link", link.wifi.filter((r) => lv && lv !== "good" ? r.level === lv : ["RSSI", "SNR", "Tx retries"].includes(r.label))
          .map((r) => `${r.label} ${r.value}`).join(", ") + (lv === "crit" ? ": a poor radio link, look here before blaming the app." : ""));
      }
      for (const pp of link.ports) {
        const lv = worstLevel(pp.rows);
        if (lv === "crit" || lv === "warn") add(sevOf(lv), "Switch port", `${pp.name}: ${pp.rows.filter((r) => r.level === lv).map((r) => `${r.label} ${r.value}`).join(", ")}`);
        else add("OK", "Switch port", `${pp.name}: ${pp.rows.filter((r) => ["Link", "Speed", "Duplex"].includes(r.label)).map((r) => r.value).join(" · ")}, no errors.`);
      }

      const essentials = essentialServices(convs);
      for (const e of essentials) {
        if (e.status === "fail") add("Problem", `${e.name} not answering`, `${e.detail} Without it, ${e.why}.`);
        else if (e.status === "partial") add("Check", `${e.name} partly answering`, e.detail);
      }
      const okEss = essentials.filter((e) => e.status === "ok").map((e) => e.name);
      if (okEss.length) add("OK", "Essential services", `${okEss.join(", ")} answered.`);

      const bad = convs.filter((c) => c.flags.includes("No return traffic"));
      const shortT = convs.filter((c) => c.flags.some((f) => /TCP/.test(f)));
      const withPeer = (c) => `${c.remoteIp}:${c.servicePort}/${c.protocol}` + (peers.has(convKey(c)) ? ` (${PEER_TEXT[peers.get(convKey(c)).verdict]})` : "");
      if (bad.length) add("Problem", "No return traffic", bad.slice(0, 5).map(withPeer).join(", ") + (bad.length > 5 ? ` and ${bad.length - 5} more` : ""));
      if (shortT.length) add("Problem", "Failed TCP connections", shortT.slice(0, 5).map(withPeer).join(", ") + (shortT.length > 5 ? ` and ${shortT.length - 5} more` : ""));
      const verdicts = [...peers.values()];
      const onlyMe = verdicts.filter((v) => v.verdict === "only-this-client").length, all = verdicts.filter((v) => v.verdict === "everyone").length;
      if (onlyMe) add("Problem", "Only this client", `${onlyMe} failing destination(s) answer other clients on the same switch: look at this client (firewall, VLAN, policy, its own stack).`);
      if (all) add("Check", "Fails for everyone", `${all} failing destination(s) answer no client on this switch: look at the server or the path to it, not this client.`);
      if (flows.length && !bad.length && !shortT.length) add("OK", "Conversations", "Every conversation has traffic both ways.");
      if (flows.some((f) => f.sampling !== null && f.sampling < 100)) add("Info", "Sampling", `Some flows were sampled (as low as ${Math.min(...flows.filter((f) => f.sampling !== null).map((f) => f.sampling))}%). Bytes are scaled up, and broken-flow flags are not raised for sampled conversations.`);

      const fails = failureEvents(events, now, winS);
      const badEvents = fails.client;
      if (badEvents.length) {
        const types = [...new Set(badEvents.map((e) => e.type))].slice(0, 4).join(", ");
        add("Check", "Client events", `${badEvents.length} failure event(s) in the window: ${types}. See them on the timeline against the flows.`);
      }
      if (fails.path.length) {
        const ports = [...new Set(fails.path.map((e) => e.text.split(" · ")[0]).filter(Boolean))].slice(0, 4).join(", ");
        add("Check", "WAN edge paths", `${fails.path.length} WAN path down event(s) on the gateway in the window${ports ? " (" + ports + ")" : ""}. They affect every client behind it, not only this one; see them on the timeline.`);
      }
      const noReply = sessions.filter((s) => s.fwdPkts > 0 && s.revPkts === 0);
      if (sessions.length) add(noReply.length ? "Problem" : "OK", "SRX sessions",
        noReply.length ? `${noReply.length} of ${sessions.length} session(s) have no reply packets: ${noReply.slice(0, 5).map((s) => `${s.dst}:${s.dstPort}`).join(", ")}`
          : `${sessions.length} live session(s), all with replies.`);
      const clientApps = gwApps.filter((r) => r.client !== "");
      const sick = clientApps.filter((r) => r.degraded);
      if (clientApps.length) add(sick.length ? "Problem" : "OK", "WAN edge applications",
        sick.length ? `The client uses ${sick.length} app(s) the WAN edge saw degraded: ${sick.slice(0, 5).map((r) => `${r.app} (${r.degraded} on ${r.gateway})`).join(", ")}`
          : `${clientApps.length} app(s) through the WAN edge, none degraded: ${clientApps.slice(0, 6).map((r) => r.app).join(", ")}`);
      const badCalls = calls.filter((c) => /error|fail|drop|timeout/i.test(c.leave));
      if (badCalls.length) add("Problem", "Calls", `${badCalls.length} of ${calls.length} Teams/Zoom call(s) ended with "${[...new Set(badCalls.map((c) => c.leave))].join(", ")}".`);
      else if (calls.length) add("Info", "Calls", `${calls.length} Teams/Zoom call(s) in the window; see the Calls panel.`);
      const clientTop = apps.filter((r) => r.metric === "top-app-by-bytes" && r.app).sort((a, b) => numOr0(b.value) - numOr0(a.value));
      if (clientTop.length) add("Info", "Applications", `Mist identified ${clientTop.length} application(s) for this client; the busiest: ${clientTop.slice(0, 4).map((r) => `${r.app} (${fmtBytesShort(r.value)})`).join(", ")}.`);
      if (usage.rows.length && usage.matched) add("Info", "WAN policies", `The client's network "${usage.network}" uses ${[...new Set(usage.rows.map((u) => u.policy))].join(", ")} over ${[...new Set(usage.rows.flatMap((u) => u.ports.split(", ")))].join(", ")}.`);
      for (const n of gwNotes) add("Info", "WAN edge", n);
      for (const n of srxNotes) add("Info", "SRX", n);
      for (const n of notes) add("Info", "Note", n);

      // Sheets
      const scopeLabel = { internal: "Internal", internet: "Internet", multicast: "Broadcast / multicast" };
      const clientRows = ids.map((i) => ({
        site: siteName(i.siteId), mac: i.mac ? formatMac(i.mac) : "", ips: [...i.ips].join(", "),
        kind: [...i.kinds].join(", "), hostname: i.hostname, username: i.username, ssid: i.ssid,
        ap: i.ap ? devName(i.siteId, i.ap) : "", vlans: [...i.vlans].join(", "),
        ports: i.ports.map((pp) => `${devName(i.siteId, pp.switchMac)} ${pp.port}`).join(", "),
        lastSeen: i.lastSeen ? ctx.fmtTime(i.lastSeen) : "",
      }));
      const pointRows = [...points.values()].map((pt) => ({
        site: siteName(pt.siteId), switch: devName(pt.siteId, pt.switchMac), mac: formatMac(pt.switchMac),
        ports: [...pt.ports].join(", "), via: [...pt.via].join("; "), flows: pt.flows,
        result: pt.error ? `Error: ${pt.error}` : pt.probe ? pt.probe.text : "OK", __style: pt.error || pt.probe?.state === "none" ? "red" : pt.probe ? "yellow" : undefined,
      }));
      const convRows = convs.map((c) => ({
        flags: c.flags.join("; "), others: peers.has(convKey(c)) ? PEER_TEXT[peers.get(convKey(c)).verdict] : "",
        protocol: c.protocol, remote: c.remoteIp, name: hostNames.get(c.remoteIp) || "", scope: scopeLabel[ipScope(c.remoteIp)],
        port: c.servicePort || "", service: c.service, role: c.clientIsServer ? "Client is server" : "Client initiates",
        flows: c.flows, up: fmtBytesShort(c.upBytes), down: fmtBytesShort(c.downBytes),
        upPkts: c.upPkts, downPkts: c.downPkts, avg: fmtBps(c.avgBps), active: c.active,
        first: c.first ? ctx.fmtTime(c.first) : "", last: c.last ? ctx.fmtTime(c.last) : "",
        sampled: c.sampled ? "Yes" : "", seenAt: [...c.switches].map(swName).join(", "),
        __style: c.flags.length ? (convLevel(c) === "crit" ? "red" : "yellow") : undefined,
      }));
      const flowRows = flows.slice().sort((a, b) => b.end - a.end).map((f) => ({
        time: f.start ? ctx.fmtTime(f.start) : "", dir: f.out ? "Out" : "In", protocol: f.protocol,
        local: `${f.localIp}:${f.localPort}`, remote: `${f.remoteIp}:${f.remotePort}`,
        service: serviceName(f.protocol, serverSide(f).servicePort), bytes: f.estBytes, pkts: f.estPkts,
        duration: f.duration, bps: f.duration ? Math.round((f.estBytes * 8) / f.duration) : "",
        state: f.state, sampling: f.sampling ?? "", seenAt: [...(f.seenAt || [f.switchMac])].map(swName).join(", "),
      }));
      const sessRows = sessions.map((s) => ({
        gateway: s.gateway, id: s.id, policy: s.policy, app: s.app, protocol: s.protocol,
        client: `${s.src}:${s.srcPort}`, remote: `${s.dst}:${s.dstPort}`,
        nat: s.natSrc && s.natSrc !== s.src ? `${s.natSrc}:${s.natSrcPort}` : "",
        fwd: `${s.fwdPkts} pkts / ${fmtBytesShort(s.fwdBytes)}`, rev: `${s.revPkts} pkts / ${fmtBytesShort(s.revBytes)}`,
        ifs: [s.inIf, s.outIf].filter(Boolean).join(" → "), timeout: s.timeout,
        __style: s.fwdPkts > 0 && s.revPkts === 0 ? "red" : undefined,
      }));
      const lvStyle = (lv) => (lv === "crit" ? "red" : lv === "warn" ? "yellow" : lv === "good" ? "green" : undefined);
      const linkRows = [
        ...link.wifi.map((r) => ({ where: "Wi-Fi", what: r.label, value: r.value, __style: lvStyle(r.level) })),
        ...link.ports.flatMap((pp) => pp.rows.map((r) => ({ where: pp.name, what: r.label, value: r.value, __style: lvStyle(r.level) }))),
      ];
      const essRows = essentials.map((e) => ({ name: e.name, status: { ok: "Answering", fail: "Not answering", partial: "Partly answering", unknown: "Unknown (sampled)", none: "Not used" }[e.status],
        servers: e.servers.join(", "), flows: e.flows, detail: e.detail, __style: e.status === "fail" ? "red" : e.status === "partial" ? "yellow" : e.status === "ok" ? "green" : undefined }));
      const eventRows = events.map((e) => ({ time: ctx.fmtTime(e.t), source: e.source, type: e.type, text: e.text, __style: e.level === "crit" ? "red" : undefined }));
      const callRows = calls.map((c) => ({ app: c.app, start: c.start ? ctx.fmtTime(c.start) : "", mins: c.end > c.start ? Math.round((c.end - c.start) / 60) : "",
        audio: c.audio, video: c.video, share: c.share, rating: c.rating, leave: c.leave, provider: c.provider, wired: c.wired,
        factors: (c.factors || []).map((f) => `${f.name} [${f.group}] ${f.value}`).join("; ") }));

      const C = (header, key, width) => ({ header, key, ...(width ? { width } : {}) });
      const convCols = [C("Flags", "flags", 30), C("Other clients", "others", 22), C("Proto", "protocol"), C("Remote IP", "remote", 18),
        C("Remote name", "name", 22), C("Scope", "scope"), C("Port", "port"),
        C("Service", "service", 14), C("Role", "role", 16), C("Flows", "flows"), C("Up (est.)", "up"), C("Down (est.)", "down"),
        C("Up pkts", "upPkts"), C("Down pkts", "downPkts"), C("Avg rate", "avg"), C("Active", "active"),
        C("First seen", "first", 20), C("Last seen", "last", 20), C("Sampled", "sampled"), C("Seen at", "seenAt", 24)];
      const sheets = [
        ctx.xlsx.sheet("Findings", [C("Result", "sev", 10), C("Check", "check", 24), C("Detail", "detail", 100)], findings),
        ctx.xlsx.sheet("Client", [C("Site", "site"), C("MAC", "mac"), C("IP(s)", "ips", 24), C("Seen as", "kind"),
          C("Hostname", "hostname"), C("Username", "username"), C("SSID", "ssid"), C("AP", "ap"), C("VLAN(s)", "vlans"),
          C("Switch ports", "ports", 30), C("Last seen", "lastSeen", 20)], clientRows),
        ctx.xlsx.sheet("Link Health", [C("Where", "where", 26), C("What", "what", 16), C("Value", "value", 20)], linkRows),
        ctx.xlsx.sheet("Essential Services", [C("Service", "name"), C("Status", "status", 18), C("Servers", "servers", 30), C("Flows", "flows"), C("Detail", "detail", 70)], essRows),
        ctx.xlsx.sheet("Switches Searched", [C("Site", "site"), C("Switch", "switch", 20), C("MAC", "mac"), C("Port(s)", "ports"),
          C("Why", "via", 34), C("Flow records", "flows"), C("Result", "result", 40)], pointRows),
        ctx.xlsx.sheet("Conversations", convCols, convRows),
        ctx.xlsx.sheet("Flows", [C("Start", "time", 20), C("Dir", "dir"), C("Proto", "protocol"), C("Client end", "local", 22),
          C("Remote end", "remote", 22), C("Service", "service"), C("Bytes (est.)", "bytes"), C("Packets (est.)", "pkts"),
          C("Duration s", "duration"), C("Avg bps", "bps"), C("State", "state"), C("Sampling %", "sampling"), C("Seen at", "seenAt", 24)], flowRows),
        ctx.xlsx.sheet("Client Events", [C("Time", "time", 20), C("Source", "source"), C("Event", "type", 36), C("Detail", "text", 70)], eventRows),
      ];
      if (calls.length) {
        sheets.push(ctx.xlsx.sheet("Calls", [C("App", "app"), C("Start", "start", 20), C("Minutes", "mins"), C("Rating", "rating"), C("Left because", "leave", 20),
          C("Connection", "wired"), C("Provider", "provider", 20), C("Audio", "audio"), C("Video", "video"),
          C("Screen share", "share"), C("Largest factors (Mist)", "factors", 80)], callRows));
      }
      if (P.srx) {
        sheets.push(ctx.xlsx.sheet("SRX Sessions", [C("Gateway", "gateway"), C("Session", "id"), C("Policy", "policy", 18),
          C("Application", "app", 16), C("Proto", "protocol"), C("Client end", "client", 22), C("Remote end", "remote", 22),
          C("NAT as", "nat", 22), C("Client → remote", "fwd", 20), C("Reply", "rev", 20), C("Interfaces", "ifs", 22),
          C("Timeout", "timeout")], sessRows));
      }
      if (gwApps.length || siteIds.some((s) => gatewaysAt(s).length)) {
        sheets.push(ctx.xlsx.sheet("WAN Edge Apps", [C("Gateway", "gateway", 18), C("Type", "kind"), C("Application", "app", 22),
          C("Client count", "client"), C("Site count", "gw"), C("Client MAC(s)", "ips", 24),
          C("Degraded (app health SLE)", "degraded", 22)], gwApps));
        sheets.push(ctx.xlsx.sheet("WAN Path Usage", [C("Gateway", "gateway", 18), C("Network", "tenant", 20), C("Policy", "policy", 26),
          C("WAN port(s)", "ports", 34), C("Path", "paths"), C("Weight", "weight")], usage.rows));
      }
      if (apps.length) {
        sheets.push(ctx.xlsx.sheet("Applications", [C("Client", "client"), C("Metric", "metric", 22), C("Application", "app", 22),
          C("Value", "value"), C("As returned by Mist", "detail", 80)], apps));
      }
      sheets.push(ctx.xlsx.sheet("Info", [C("Field", "k", 24), C("Value", "v", 80)], [
        { k: "Searched for", v: `${q.value} (${q.kind})` },
        { k: "Window", v: `past ${winKey}, read at ${ctx.fmtTime(now)}` },
        { k: "Filters", v: [remoteIp && `remote IP ${remoteIp}`, remotePort && `remote port ${remotePort}`, protocol].filter(Boolean).join(", ") || "none" },
        { k: "Flow source", v: "Switch flow records (sFlow), both directions; bytes scaled by the sampling rate." },
        { k: "Other clients", v: "For a destination that does not answer, the same switch is asked whether other clients' flows to it get replies." },
        { k: "Call factors", v: "The largest values in Mist's call troubleshooting reply, summed over the call; their meaning is Mist's and is not verified." },
        { k: "WAN edge apps", v: "stats/apps/count: the site's WAN edge apps (wired=true), then the clients of each (distinct=wcid), matched on the client's MAC. Mist ignores client IP and MAC filters on this call. 'count' is whatever Mist counts per app." },
        { k: "Client applications", v: "insights/client/{mac}/top-app-by-bytes: applications Mist identified for the client, with rx and tx bytes as Mist reports them." },
        { k: "Not covered", v: "SSR per-session tables, ping and traceroute (Mist streams their output on a live channel tools cannot open)." },
      ], { autofilter: false }));

      const problems = findings.filter((f) => f.sev === "Problem").length;
      const result = {
        summary: `${who}: ${flows.length} flow(s), ${convs.length} conversation(s) on ${searched.length} switch(es)`
          + `${sessions.length ? `, ${sessions.length} SRX session(s)` : ""}. ${problems ? `${problems} problem(s) found.` : "No problems found."}`,
        filename: ctx.stampedName("mist_client_flows", who, "xlsx"),
        sheets,
        preview: { title: `Conversations — ${who}`, columns: convCols, rows: convRows.slice(0, 200) },
      };
      const kindLabel = first.kinds.has("wireless") ? "Wireless client" : first.kinds.has("wired") ? "Wired client"
        : first.kinds.has("wan") ? "WAN edge client" : "Client";
      const model = {
        result, convRows, flows, convs, sessions, gwApps, apps, findings, srxNotes, winKey, winS, now,
        link, essentials, events, calls, peers, hostNames, peerText: PEER_TEXT, usage,
        clientApps: clientTop.map((r) => ({ name: r.app, up: r.tx, down: r.rx, total: numOr0(r.value) })),
        gwCount: siteIds.reduce((nn, s) => nn + gatewaysAt(s).length, 0),
        swName,
        subtitle: [ids.length > 1 ? `${ids.length} matching clients` : "", [...new Set(ids.map((i) => siteName(i.siteId)))].join(", "),
          `past ${winKey}`, [remoteIp && `to/from ${remoteIp}`, remotePort && `port ${remotePort}`, protocol].filter(Boolean).join(" ")]
          .filter(Boolean).join("  ·  "),
        client: {
          name: who, kind: kindLabel,
          mac: first.mac ? formatMac(first.mac) : "", ip: [...allIps].join(", "),
          vlans: [...first.vlans].join(", "), username: first.username,
          ap: first.ap ? devName(first.siteId, first.ap) : "", ssid: first.ssid,
        },
        points: [...points.values()].map((pt) => ({
          name: devName(pt.siteId, pt.switchMac), ports: [...pt.ports].join(", "), via: [...pt.via].join("; "),
          flows: pt.flows, error: pt.error, probe: pt.probe || null,
        })),
        gateways: siteIds.flatMap((s) => gatewaysAt(s).map((g) => {
          const name = g.name || formatMac(g.mac);
          const srx = /srx/i.test(String(g.model || ""));
          const dead = sessions.some((x) => x.gateway === name && x.fwdPkts > 0 && x.revPkts === 0);
          const here = (r) => r.gateway.split(", ").includes(name);
          const sickApp = gwApps.some((r) => here(r) && r.client !== "" && r.degraded);
          const nSess = sessions.filter((x) => x.gateway === name).length;
          return { name, kind: srx ? "SRX" : "SSR", model: g.model || "",
            note: srx ? (nSess ? plural(nSess, "session") : "") : plural(gwApps.filter((r) => here(r) && r.client !== "").length, "app") + " from client",
            level: dead ? "var(--crit)" : sickApp ? "var(--warn)" : "var(--good)" };
        })),
      };
      return { result, model };
    }

    const built = build();
    say(`Client ${who}: done.`, "ok");
    return {
      ...built,
      // Live refresh reads the flows, sessions, events and calls again; the
      // client's identity, link health and WAN edge apps stay as first read.
      refresh: async () => {
        quiet = true;
        try {
          await readFlows(); await readSessions(); await readPeers(); await readNames(); await readEvents();
        } finally { quiet = false; }
        return build().model;
      },
    };
}

// ---- What a run does ----------------------------------------------------------
//
// One site picked: the site's applications, their sessions and their clients,
// each client opening in a pop-out tile (the Client box, if filled, opens one
// straight away). "All sites" with a client given: that client on its own, as
// before. Without a page (tests) the plain result comes back.
async function runTool(ctx) {
  const P = ctx.params || {};
  const page = !!ctx.mount && typeof document !== "undefined";
  if (page) { ctx.mount.replaceChildren(); closeAllTiles(); }   // drop the last run's view and tiles
  const client = String(P.client || "").trim();
  const scope = await ctx.targetSites();
  const oneSite = scope.sites.length === 1;
  if (!oneSite || (!page && client)) {
    if (!client) throw new Error("Pick one site: applications are listed per site. To find one client anywhere in the org, enter it in Client and keep \"All sites\" ticked.");
    const c = await clientRun(ctx, P);
    if (!page) return c.result;
    renderView(ctx, c.model, { refresh: c.refresh });
    return { rendered: true, summary: c.result.summary };
  }
  const site = await siteRun(ctx, P, scope.sites[0]);
  if (!page) return (await site.exportResult()).result;
  const view = renderSiteView(ctx, site.model, {
    refresh: site.refresh,
    exportResult: site.exportResult,
    openClient: (query, title) => openClientTile(ctx, P, query, title),
  });
  if (client) view.openClient(client, client);
  return { rendered: true, summary: site.result.summary };
}

/**
 * The site's applications and sessions. Returns { result, model, refresh,
 * exportResult }; model.clientsOf(appKey) and model.sessionsOf(appKey) read
 * the per-application detail when an application is picked.
 */
async function siteRun(ctx, P, site) {
  const s = site.id, siteLabel = site.name || s;
  const winKey = WINDOWS[P.window] ? P.window : "1h";
  const winS = WINDOWS[winKey];
  const lookback = winS > 86400 ? "7d" : "1d";
  const maxSess = Math.max(100, Math.min(50000, Number(P.maxSessions) || DEFAULT_MAX_SESSIONS));
  let quiet = false;
  const say = (m, kind) => { if (!quiet) ctx.log(m, kind); };
  const soft = async (label, fn) => {
    try { return await fn(); } catch (e) { say(`${label}: ${e.message}`, "info"); return null; }
  };
  const notes = [];

  // ---- Who is at the site, and what the WAN edges are (read once) -------------
  ctx.status(`Reading ${siteLabel}…`);
  const devices = (await soft("Device stats", () => ctx.getAll(`/sites/${s}/stats/devices`, { type: "all" }))) || [];
  const gateways = devices.filter((d) => d.type === "gateway");
  const gwName = (gw) => gw.name || formatMac(gw.mac);
  const isSrx = (gw) => /srx/i.test(String(gw.model || ""));
  const common = { duration: lookback, limit: 1000 };
  const [wl, wd, wn] = await Promise.all([
    soft("Wireless clients", () => ctx.mistGet(`/sites/${s}/clients/search`, common)),
    soft("Wired clients", () => ctx.mistGet(`/sites/${s}/wired_clients/search`, common)),
    soft("WAN edge clients", () => ctx.mistGet(`/sites/${s}/wan_clients/search`, common)),
  ]);
  const ids = mergeIdentities({ wireless: resultsOf(wl), wired: resultsOf(wd), wan: resultsOf(wn) });
  const byMac = new Map(ids.map((i) => [i.mac, i]));
  const ipIndex = ipMacIndex(ids);
  say(`${ids.length} client(s) known at ${siteLabel}, ${gateways.length} WAN edge(s)`, "ok");
  const who = (mac) => {
    const i = byMac.get(hexMac(mac));
    return { mac: hexMac(mac), label: formatMac(mac), name: i?.hostname || i?.username || "", ips: i ? [...i.ips] : [],
      kind: i ? [...i.kinds].join(", ") : "" };
  };

  // ---- Mist's application and category lists (read once) ----------------------
  const [catList, appList] = await Promise.all([
    soft("Application categories", () => ctx.mistGet("/const/app_categories")),
    soft("Application list", () => ctx.mistGet("/const/applications")),
  ]);
  const catIdx = appCategoryIndex(catList, appList);

  // ---- The parts a refresh reads again ---------------------------------------
  const live = { now: 0, apps: [], sessions: [], byApp: new Map(), unmatched: [], gw: [] };
  let clientCache = new Map();     // appKey -> Promise<[{ mac, count }]>
  let lookupCache = new Map();     // client IP -> Promise<sessions> (busy SRX, per-client reads)

  async function readApps() {
    const now = Math.floor(Date.now() / 1000);
    const win = { start: now - Math.max(winS, 3600), end: now };
    const gw = gateways[0];
    const [siteIns, gwIns, gwGrouped, wiredC, wirelessC] = await Promise.all([
      soft("Site applications", () => ctx.mistGet(`/sites/${s}/insights/top-app-by-bytes`, win)),
      // Mist answers this for any device with the site's WAN edge apps, so one gateway is enough.
      gw ? soft("WAN edge applications", () => ctx.mistGet(`/sites/${s}/insights/device/${hexMac(gw.mac)}/top-app-by-bytes`, win)) : null,
      gw ? soft("WAN edge app categories", () => ctx.mistGet(`/sites/${s}/insights/device/${hexMac(gw.mac)}/top-grouped-apps`, win)) : null,
      gw ? soft("WAN edge app counts", () => ctx.mistGet(`/sites/${s}/stats/apps/count`, { distinct: "app", wired: true, limit: 1000, ...win })) : null,
      // Leave "wired" out for the AP side: live, wired=false answers with the WAN edge's apps, same as wired=true.
      soft("Wi-Fi app counts", () => ctx.mistGet(`/sites/${s}/stats/apps/count`, { distinct: "app", limit: 1000, ...win })),
    ]);
    // Application health: the SLE's name differs between releases, so ask each gateway.
    const degraded = new Map();
    for (const g of gateways.slice(0, 2)) {
      const id = g.id || mistDeviceId(g.mac);
      const list = await soft(`SLE list on ${gwName(g)}`, () => ctx.mistGet(`/sites/${s}/sle/gateway/${id}/metrics`));
      const metric = [...arr(list?.enabled), ...arr(list?.supported)].map(String).find((x) => /application/i.test(x));
      if (!metric) continue;
      const sle = await soft(`Application health on ${gwName(g)}`, () => ctx.mistGet(
        `/sites/${s}/sle/gateway/${id}/metric/${encodeURIComponent(metric)}/impacted-applications`, win));
      for (const a of impactedApps(sle)) {
        for (const k of [normAppName(a.app), normAppName(a.name)]) if (k && !degraded.has(k)) degraded.set(k, a);
      }
    }
    const toMap = (res) => new Map(countRows(res, "app").map((r) => [r.value, r.count]));
    live.apps = mergeSiteApps(resultsOf(siteIns), resultsOf(gwIns), { wired: toMap(wiredC), wireless: toMap(wirelessC) }, degraded);
    catIdx.grouped = groupedCategoryMap(gwGrouped);
    for (const a of live.apps) { const c = categoryOf(a.app, catIdx); a.category = c.name; a.categoryVia = c.via; }
    live.now = now;
    clientCache = new Map();
    say(`${live.apps.length} application(s) at ${siteLabel}`, live.apps.length ? "ok" : "info");
  }

  async function readSessions() {
    const sessions = [], gw = [];
    for (const g of gateways) {
      const name = gwName(g);
      if (!isSrx(g)) { gw.push({ name, model: g.model || "", kind: "SSR", mode: "none", read: 0, note: "SSR: Mist does not let tools read its session table; its clients per application are listed." }); continue; }
      if (!P.srx) { gw.push({ name, model: g.model || "", kind: "SRX", mode: "off", read: 0, note: "Session reading is turned off." }); continue; }
      if (!quiet) ctx.status(`Reading the session table on ${name}…`);
      try {
        const total = sessionCount(await ctx.junosShow(s, g.mac, "show security flow session summary").catch(() => null));
        if (total !== null && total > maxSess) {
          gw.push({ name, mac: g.mac, model: g.model || "", kind: "SRX", mode: "per-client", read: 0, total,
            note: `${fmtInt(total)} live sessions, more than the ${fmtInt(maxSess)} limit: sessions are read for an application's clients when it is picked.` });
          continue;
        }
        const list = srxSessions(await ctx.junosShow(s, g.mac, "show security flow session"));
        const kept = list.slice(0, maxSess);
        for (const x of kept) sessions.push({ gateway: name, ...x });
        gw.push({ name, mac: g.mac, model: g.model || "", kind: "SRX", mode: "full", read: kept.length, total: total ?? list.length,
          note: list.length > kept.length ? `First ${fmtInt(kept.length)} of ${fmtInt(list.length)} sessions.` : `${fmtInt(kept.length)} live session(s).` });
      } catch (e) {
        gw.push({ name, model: g.model || "", kind: "SRX", mode: "error", read: 0, note: `Could not read sessions: ${e.message}` });
      }
    }
    for (const x of sessions) x.mac = ipIndex.get(String(x.src)) || "";
    const m = matchSessionsToApps(sessions, live.apps);
    live.sessions = sessions; live.byApp = m.byApp; live.unmatched = m.unmatched; live.gw = gw;
    lookupCache = new Map();
    if (sessions.length) say(`${sessions.length} SRX session(s), ${sessions.length - m.unmatched.length} matched to an application`, "ok");
  }

  // Client MACs of one application. Mist groups an app's counts by client (wcid).
  function clientsOf(key) {
    if (!clientCache.has(key)) {
      clientCache.set(key, (async () => {
        if (key === UNMATCHED) {
          const n = new Map();
          for (const x of live.unmatched) if (x.mac) n.set(x.mac, (n.get(x.mac) || 0) + 1);
          return [...n.entries()].map(([mac, count]) => ({ mac, count, source: "SRX sessions" }));
        }
        const a = live.apps.find((r) => r.key === key);
        if (!a) return [];
        const win = { start: live.now - Math.max(winS, 3600), end: live.now };
        const got = new Map();
        for (const q of clientQueries(a, gateways.length > 0)) {
          // Ask over the view's window; if that is empty, without one (Mist's default), as the live probes did.
          let res = await soft(`Clients of ${q.app}`, () => ctx.mistGet(`/sites/${s}/stats/apps/count`, { distinct: "wcid", ...q.params, limit: MAX_APP_CLIENTS, ...win }));
          if (!countRows(res, "mac").length) res = await soft(`Clients of ${q.app}`, () => ctx.mistGet(`/sites/${s}/stats/apps/count`, { distinct: "wcid", ...q.params, limit: MAX_APP_CLIENTS }));
          const wired = q.wan;
          for (const r of countRows(res, "mac")) {
            const mac = hexMac(r.value);
            if (mac.length !== 12) continue;
            const prev = got.get(mac) || { mac, count: 0, source: "" };
            prev.count += r.count;
            prev.source = [prev.source, wired ? "WAN edge" : "Wi-Fi"].filter(Boolean).join(" + ");
            got.set(mac, prev);
          }
        }
        // Clients seen in this app's SRX sessions but not named by Mist still count.
        for (const x of live.byApp.get(key) || []) if (x.mac && !got.has(x.mac)) got.set(x.mac, { mac: x.mac, count: 0, source: "SRX sessions" });
        return [...got.values()].sort((p, q) => q.count - p.count);
      })());
    }
    return clientCache.get(key);
  }

  // Client MACs of a whole category: its apps' client lists merged (busiest apps first).
  async function clientsOfCategory(name) {
    const apps = categoryRows(live.apps).find((r) => r.name === name)?.apps.slice(0, MAX_CATEGORY_APPS) || [];
    const perApp = [];
    await ctx.pool(Math.min(4, ctx.POOL_LIMIT || 4), apps.map((a) => async () => {
      if (ctx.signal?.aborted) return;
      perApp.push({ app: a.app, clients: await clientsOf(a.key) });
    }));
    return { clients: mergeCategoryClients(perApp), apps: apps.length, of: categoryRows(live.apps).find((r) => r.name === name)?.apps.length || 0 };
  }

  // Sessions of one application. On a busy SRX they are read client by client.
  async function sessionsOf(key) {
    const out = [...(key === UNMATCHED ? live.unmatched : live.byApp.get(key) || [])];
    const busy = live.gw.filter((g) => g.mode === "per-client");
    if (!busy.length || key === UNMATCHED) return { sessions: out, note: "" };
    const clients = (await clientsOf(key)).slice(0, MAX_LOOKUP_CLIENTS);
    const ips = [...new Set(clients.flatMap((c) => (byMac.get(c.mac) ? [...byMac.get(c.mac).ips] : []).slice(0, MAX_SRX_IPS)))]
      .filter((ip) => /^[0-9a-f.:]+$/i.test(ip));
    for (const g of busy) {
      for (const ip of ips) {
        const k = `${g.name}|${ip}`;
        if (!lookupCache.has(k)) {
          lookupCache.set(k, ctx.junosShow(s, g.mac, `show security flow session source-prefix ${ip}`)
            .then((json) => srxSessions(json).map((x) => ({ gateway: g.name, ...x, mac: ipIndex.get(String(x.src)) || "" })))
            .catch(() => []));
        }
      }
    }
    const read = (await Promise.all(busy.flatMap((g) => ips.map((ip) => lookupCache.get(`${g.name}|${ip}`))))).flat();
    // Every session of these clients comes back, tagged with its application:
    // the view shows this app's, and the clients' other sessions on request.
    matchSessionsToApps(read, live.apps);
    const seen = new Set(out.map((x) => `${x.gateway}|${x.id}`));
    for (const x of read) if (!seen.has(`${x.gateway}|${x.id}`)) { seen.add(`${x.gateway}|${x.id}`); out.push(x); }
    return { sessions: out, note: `On ${busy.map((g) => g.name).join(", ")}, sessions were read for ${ips.length} address(es) of this application's ${Math.min(clients.length, MAX_LOOKUP_CLIENTS)} busiest client(s).` };
  }

  await readApps();
  await readSessions();

  function findingsOf() {
    const { apps, sessions, unmatched, gw } = live;
    const findings = [];
    const add = (sev, check, detail) => findings.push({ sev, check, detail, __style: sev === "Problem" ? "red" : sev === "Check" ? "yellow" : sev === "OK" ? "green" : undefined });
    if (!apps.length) add("Check", "Applications", `Mist reported no application data for ${siteLabel} in the past ${winKey}. Application visibility comes from APs and WAN edges; switches do not report it.`);
    else add("Info", "Applications", `${apps.length} application(s); the busiest: ${apps.slice(0, 5).map((a) => `${a.app} (${fmtBytesShort(a.total)})`).join(", ")}.`);
    const sick = apps.filter((a) => a.degraded && a.degraded.degraded > 0);
    if (sick.length) add(sick.some((a) => a.degraded.pct >= 10) ? "Problem" : "Check", "Application health", `The WAN edge rated ${sick.length} app(s) degraded: ${sick.slice(0, 6).map((a) => `${a.app} ${a.degraded.pct}%`).join(", ")}.`);
    else if (gateways.length) add("OK", "Application health", "No application rated degraded by the WAN edge.");
    const dead = sessions.filter((x) => x.fwdPkts > 0 && x.revPkts === 0);
    if (sessions.length) {
      add(dead.length ? "Check" : "OK", "SRX sessions", dead.length
        ? `${dead.length} of ${sessions.length} live session(s) have no reply packets yet; the most common destinations: ${topCounts(dead.map((x) => `${x.dst}:${x.dstPort}`), 5)}.`
        : `${sessions.length} live session(s), all with replies.`);
      add("Info", "Matching", `${sessions.length - unmatched.length} of ${sessions.length} session(s) matched to an application by name or port; the rest are under "Other / unmatched SRX sessions".`);
    }
    for (const g of gw) if (g.mode === "error" || g.mode === "per-client" || g.mode === "none") add(g.mode === "error" ? "Check" : "Info", g.name, g.note);
    if (!gateways.length) add("Info", "WAN edge", "No WAN edge at this site: applications come from the APs only, and there are no sessions to list.");
    for (const n of notes) add("Info", "Note", n);
    return findings;
  }

  const C = (header, key, width) => ({ header, key, ...(width ? { width } : {}) });
  const catCols = [C("Category", "name", 26), C("Applications", "n"), C("Up (Mist tx)", "up"), C("Down (Mist rx)", "down"), C("Total", "total"), C("Apps degraded", "degraded"), C("Its applications", "apps", 100)];
  const catSheetRows = () => categoryRows(live.apps).map((r) => ({ name: r.name, n: r.apps.length, up: fmtBytesShort(r.up), down: fmtBytesShort(r.down),
    total: fmtBytesShort(r.total), degraded: r.degraded || "", apps: r.apps.map((a) => a.app).join(", ") }));
  const appCols = [C("Application", "app", 24), C("Category", "category", 20), C("Seen on", "seen", 14), C("Up (Mist tx)", "up"), C("Down (Mist rx)", "down"), C("Total", "total"),
    C("Clients", "clients"), C("WAN edge count", "wiredCount"), C("Wi-Fi count", "wirelessCount"), C("WAN sessions active / new", "wanSess", 16),
    C("SRX sessions", "srx"), C("Policies", "policies", 28), C("Networks", "networks", 20), C("Degraded (app health SLE)", "degraded", 20)];
  const appSheetRows = () => live.apps.map((a) => ({
    app: a.app, category: a.category || "", seen: [a.wifi && "Wi-Fi", a.wan && "WAN edge"].filter(Boolean).join(", "),
    up: fmtBytesShort(a.up), down: fmtBytesShort(a.down), total: fmtBytesShort(a.total), clients: a.clients || "",
    wiredCount: a.wiredCount || "", wirelessCount: a.wirelessCount || "", wanSess: a.wan ? `${a.activeSess} / ${a.newSess}` : "",
    srx: (live.byApp.get(a.key) || []).length || "", policies: a.policies.join(", "), networks: a.networks.join(", "),
    degraded: a.degraded ? `${a.degraded.pct}% of ${a.degraded.total}` : "",
    __style: a.degraded && a.degraded.pct >= 10 ? "red" : a.degraded && a.degraded.degraded > 0 ? "yellow" : undefined,
  }));
  const appName = (key) => (key === UNMATCHED ? "(unmatched)" : live.apps.find((a) => a.key === key)?.app || key);
  const sessRow = (x) => {
    const c = x.mac ? who(x.mac) : null;
    return {
      app: appName(x.appKey), by: x.matchedBy, srxApp: x.app, gateway: x.gateway, id: x.id, policy: x.policy, protocol: x.protocol,
      mac: c ? c.label : "", name: c ? c.name : "", client: `${x.src}:${x.srcPort}`, remote: `${x.dst}:${x.dstPort}`,
      nat: x.natSrc && x.natSrc !== x.src ? `${x.natSrc}:${x.natSrcPort}` : "",
      fwd: `${x.fwdPkts} pkts / ${fmtBytesShort(x.fwdBytes)}`, rev: `${x.revPkts} pkts / ${fmtBytesShort(x.revBytes)}`,
      ifs: [x.inIf, x.outIf].filter(Boolean).join(" → "), timeout: x.timeout,
      __style: x.fwdPkts > 0 && x.revPkts === 0 ? "red" : undefined,
    };
  };
  const sessCols = [C("Application", "app", 22), C("Matched by", "by", 14), C("SRX application", "srxApp", 18), C("Client MAC", "mac", 18), C("Client name", "name", 20),
    C("Client end", "client", 22), C("Remote end", "remote", 22), C("Proto", "protocol"), C("Policy", "policy", 18), C("NAT as", "nat", 22),
    C("Client → remote", "fwd", 20), C("Reply", "rev", 20), C("Interfaces", "ifs", 22), C("Timeout", "timeout"), C("Gateway", "gateway", 16), C("Session", "id")];

  function resultOf(clientRows, catClients) {
    const findings = findingsOf();
    const sheets = [
      ctx.xlsx.sheet("Findings", [C("Result", "sev", 10), C("Check", "check", 24), C("Detail", "detail", 100)], findings),
      ctx.xlsx.sheet("Categories", catCols, catSheetRows()),
      ctx.xlsx.sheet("Applications", appCols, appSheetRows()),
      ctx.xlsx.sheet("Sessions by App", sessCols, live.sessions.slice().sort((p, q) => appName(p.appKey).localeCompare(appName(q.appKey))).map(sessRow)),
    ];
    if (clientRows) {
      sheets.push(ctx.xlsx.sheet("Clients by App", [C("Application", "app", 24), C("Client MAC", "mac", 18), C("Name", "name", 22), C("IP(s)", "ips", 24),
        C("Seen as", "kind", 16), C("Mist count", "count"), C("From", "source", 16), C("SRX sessions", "srx")], clientRows));
    }
    if (catClients) {
      sheets.push(ctx.xlsx.sheet("Category Clients", [C("Category", "cat", 22), C("Client MAC", "mac", 18), C("Name", "name", 22), C("IP(s)", "ips", 24),
        C("Seen as", "kind", 16), C("Apps of the category", "apps", 50), C("Mist count (sum)", "count")], catClients));
    }
    sheets.push(ctx.xlsx.sheet("Info", [C("Field", "k", 24), C("Value", "v", 90)], [
      { k: "Site", v: siteLabel },
      { k: "Window", v: `past ${winKey}, read at ${ctx.fmtTime(live.now)}` },
      { k: "Applications", v: "insights/top-app-by-bytes (APs) and insights/device/{gateway}/top-app-by-bytes (WAN edge), plus stats/apps/count?distinct=app (wired=true for the WAN edge, false for Wi-Fi). Up and down are Mist's tx_bytes and rx_bytes." },
      { k: "Categories", v: "The WAN edge's own grouping (insights/device/{gateway}/top-grouped-apps) first; for apps it does not group, the application name is looked up in /const/applications, then in the signatures of /const/app_categories. Names found nowhere are Uncategorized." },
      { k: "Clients per app", v: "stats/apps/count?distinct=wcid&app=…: the client MACs Mist grouped the app under, with its count (what it counts is Mist's)." },
      { k: "Sessions", v: `SRX: show security flow session (up to ${fmtInt(maxSess)} per gateway; above that, read per client of the picked app). Matched to an application by the SRX's application name, else by the service on the destination port. Client MAC from the source IP via Mist's client records.` },
      { k: "Gateways", v: live.gw.map((g) => `${g.name} (${g.kind}): ${g.note}`).join("  ") || "none" },
      { k: "Not covered", v: "SSR session tables (Mist streams them on a live channel tools cannot open), switch-only sites." },
      ...(clientRows ? [] : [{ k: "Clients by App", v: "Not in this file: press Download in the view to include it." }]),
    ], { autofilter: false }));
    const problems = findings.filter((f) => f.sev === "Problem").length;
    return {
      summary: `${siteLabel}: ${live.apps.length} application(s), ${live.sessions.length} SRX session(s) in the past ${winKey}. ${problems ? `${problems} problem(s) found.` : "No problems found."}`,
      filename: ctx.stampedName("mist_site_app_flows", siteLabel, "xlsx"),
      sheets,
      preview: { title: `Applications — ${siteLabel}`, columns: appCols, rows: appSheetRows().slice(0, 200) },
      findings,
    };
  }

  // The .xlsx with the clients of the busiest applications too.
  async function exportResult(opts = {}) {
    const top = [...live.apps.slice(0, MAX_EXPORT_APPS).map((a) => a.key), ...(live.unmatched.length ? [UNMATCHED] : [])];
    const rows = [];
    await ctx.pool(ctx.POOL_LIMIT, top.map((key) => async () => {
      if (ctx.signal?.aborted) return;
      for (const c of await clientsOf(key)) {
        const w = who(c.mac);
        rows.push({ app: appName(key), mac: w.label, name: w.name, ips: w.ips.join(", "), kind: w.kind, count: c.count, source: c.source,
          srx: (key === UNMATCHED ? live.unmatched : live.byApp.get(key) || []).filter((x) => x.mac === c.mac).length || "" });
      }
    }));
    const order = new Map(top.map((k, i) => [appName(k), i]));
    rows.sort((p, q) => (order.get(p.app) ?? 1e9) - (order.get(q.app) ?? 1e9) || q.count - p.count);
    let catClients = null;
    if (opts.category) {
      const got = await clientsOfCategory(opts.category);
      catClients = got.clients.map((c) => { const w = who(c.mac); return { cat: opts.category, mac: w.label, name: w.name, ips: w.ips.join(", "), kind: w.kind, apps: c.apps.join(", "), count: c.count }; });
    }
    const result = resultOf(rows, catClients);
    return { result, model: modelOf(result) };
  }

  function modelOf(result) {
    const unmatchedRow = live.unmatched.length ? [{ key: UNMATCHED, app: "Other / unmatched SRX sessions", wifi: false, wan: true, up: 0, down: 0, total: 0,
      clients: new Set(live.unmatched.map((x) => x.mac).filter(Boolean)).size, ips: 0, activeSess: 0, newSess: 0, policies: [], networks: [],
      services: [...new Set(live.unmatched.map((x) => x.app).filter(Boolean))].slice(0, 8), wiredCount: 0, wirelessCount: 0, degraded: null, other: true }] : [];
    return {
      result, siteName: siteLabel, winKey, winS, now: live.now,
      apps: [...live.apps, ...unmatchedRow], sessions: live.sessions, byApp: live.byApp, unmatched: live.unmatched, gateways: live.gw,
      findings: result.findings, appSheetRows: appSheetRows(), appCols, sessRow, who, appName,
      subtitle: [siteLabel, `past ${winKey}`, `${ids.length} known clients`, live.gw.length ? live.gw.map((g) => `${g.name} (${g.kind})`).join(", ") : "no WAN edge"].join("  ·  "),
      clientsOf, sessionsOf, clientsOfCategory, categories: categoryRows(live.apps), hasCatalog: catIdx.byName.size + catIdx.bySig.size + (catIdx.grouped?.size || 0) > 0,
    };
  }

  const result = resultOf(null);
  ctx.log("Done.", "ok");
  return {
    result, model: modelOf(result), exportResult,
    refresh: async () => {
      quiet = true;
      try { await readApps(); await readSessions(); } finally { quiet = false; }
      return modelOf(resultOf(null));
    },
  };
}

/** "a (3), b (2)": the most common values. */
function topCounts(list, n) {
  const c = new Map();
  for (const v of list) c.set(v, (c.get(v) || 0) + 1);
  return [...c.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([v, k]) => (k > 1 ? `${v} (${k})` : v)).join(", ");
}
