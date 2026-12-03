// oui-device-finder.js — OUI Device Finder, a built-in Mist Provision Box tool (read-only).
//
// Finds every wired device whose MAC address starts with one or more OUIs
// (e.g. 00:04:5f:11:22:33 -> OUI 00:04:5f) at one site or every site, and
// lists the switch and port each one is on, with the port's description,
// profile (and what the profile sets), PoE state and draw, LLDP neighbour and
// STP state.
//
// Sources (all GET, nothing is changed in Mist):
//   /sites/{site}/wired_clients/search   MACs learned on switch ports over the lookback
//   /sites/{site}/stats/ports/search     port state, speed, PoE, LLDP neighbour, STP, errors
//   /sites/{site}/stats/devices          switch names, models, VC members, PoE budget
//   /sites/{site}/devices?type=switch    device-level port_config / port_usages
//   /sites/{site}/setting/derived        site + template port_usages and switch rules
// A port whose LLDP neighbour MAC has the OUI is reported too (Source "LLDP").
//
// Field names read with fallbacks because they are not yet checked on live
// hardware: poe_priority, module_stat[].poe, wired_clients last_* / hostname.

import {
  norm_mac, norm_port, first, harvestPortConfig, fpcFromPort, fmtSpeedDuplex, portStatus,
} from "../lib/switchports.js";

// ---- Pure helpers (exported for tests) -----------------------------------------------------

/** aa:bb:cc:dd:ee:ff style, for any run of hex digits. */
export const fmtHex = (h) => String(h || "").match(/.{1,2}/g)?.join(":") || "";

/**
 * The OUI prefixes to search for, as lowercase hex. Accepts OUIs or full MACs
 * in any format (00:04:5f, 00-04-5F, 00045f, 0004.5f11.2233), separated by
 * commas, spaces, semicolons or new lines. A full MAC (12 digits) is cut to its
 * 6-digit OUI; 7–11 digits are kept as given (MA-M / MA-S blocks).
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
  if (bad.length) {
    throw new Error(`Not an OUI or MAC: ${bad.join(", ")}. Enter at least 6 hex digits, e.g. 00:04:5f.`);
  }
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
 * (switch MAC, port) pairs a wired client was seen on. device_mac[] and
 * port_id[] are parallel when their lengths match; otherwise the last_* pair
 * (when present) is the trusted one, then every combination. `latest` marks
 * the pair matching last_device_mac / last_port_id, or the only pair.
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
  if (lastDev && lastPort && !pairs.some(([d, p]) => d === lastDev && p === lastPort)) {
    pairs.push([lastDev, lastPort]);
  }
  const seen = new Set();
  const out = [];
  for (const [switchMac, port] of pairs) {
    const k = `${switchMac}|${port}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({
      switchMac, port,
      latest: pairs.length === 1 || (switchMac === lastDev && port === lastPort),
    });
  }
  return out;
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

const num = (v) => (v === null || v === undefined || v === "" || Number.isNaN(Number(v)) ? null : Number(v));
const round1 = (v) => (v === null ? "" : Math.round(v * 10) / 10);
const yesNo = (v) => (v === true ? "yes" : v === false ? "no" : "");

/** What a profile (port usage) sets, from the merged usage definitions. */
export function profileSettings(def) {
  const d = def && typeof def === "object" ? def : {};
  const nets = Array.isArray(d.networks) ? d.networks.join(", ") : (d.networks || "");
  return {
    mode: d.mode || "",
    native: d.port_network || "",
    allowed: d.all_networks ? "all" : nets,
    voip: d.voip_network || "",
    auth: d.port_auth || "",
    poeDisabled: d.poe_disabled,
    stp: d.stp_edge === true ? "edge" : "",
    description: d.description || "",
  };
}

/**
 * Index one site's switches: every MAC (switch, VC, member) -> the switch
 * record, plus FPC -> member for VC port attribution and PoE budget.
 */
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
      const poe = mod.poe && typeof mod.poe === "object" ? mod.poe : {};
      const entry = {
        fpc, mac: norm_mac(mod.mac), serial: mod.serial || "", model: mod.model || "",
        role: mod.vc_role || "",
        poeMax: num(first(poe, ["max_power", "power_max", "budget"], null)),
        poeUsed: num(first(poe, ["power_draw", "power_used", "draw"], null)),
      };
      if (fpc !== null) members.set(fpc, entry);
    }
    const sw = {
      mac, id: st.id || cfg.id || "", name: st.name || cfg.name || st.hostname || mac,
      model: st.model || cfg.model || "", role: cfg.role || st.role || "",
      version: st.version || "", cfg, members,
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
  // A switch with config but no stats (offline) still gets a name.
  for (const [mac, cfg] of cfgByMac) {
    if (byMac.has(mac)) continue;
    const sw = { mac, id: cfg.id || "", name: cfg.name || mac, model: cfg.model || "", role: cfg.role || "",
      version: "", cfg, members: new Map(), vc: false };
    switches.push(sw);
    byMac.set(mac, sw);
  }
  return { switches, byMac };
}

/**
 * Port config per switch: device-level entries over the matching rule's, each
 * resolved against the merged port_usages. key `${switchMac}|${port}` ->
 * { ...record, source: "device" | "rule: <name>" }.
 */
export function sitePortConfigs(switches, derived) {
  const out = new Map();
  const usages = new Map();
  for (const sw of switches) {
    const merged = { ...(derived?.port_usages || {}), ...(sw.cfg?.port_usages || {}) };
    usages.set(sw.mac, merged);
    const rule = matchingRule(derived, { name: sw.cfg?.name || sw.name, model: sw.cfg?.model || sw.model,
      role: sw.cfg?.role || sw.role });
    const ruleMap = new Map();
    if (rule?.port_config) harvestPortConfig({ port_config: rule.port_config, port_usages: merged }, sw.mac, ruleMap);
    for (const [k, v] of ruleMap) out.set(k, { ...v, source: `rule: ${rule.name || "switch rule"}` });
    const devMap = new Map();
    if (sw.cfg?.port_config) harvestPortConfig({ port_config: sw.cfg.port_config, port_usages: merged }, sw.mac, devMap);
    for (const [k, v] of devMap) out.set(k, { ...v, source: "device" });
  }
  return { configs: out, usages };
}

export const DEVICE_COLUMNS = [
  { header: "Site", key: "site", width: 20 },
  { header: "MAC", key: "mac", width: 18 },
  { header: "OUI", key: "oui", width: 10 },
  { header: "Manufacturer", key: "maker", width: 18 },
  { header: "Hostname", key: "hostname", width: 20 },
  { header: "IP", key: "ip", width: 16 },
  { header: "Client VLAN", key: "vlan", width: 10 },
  { header: "Last Seen", key: "lastSeen", width: 19 },
  { header: "Latest Port", key: "latest", width: 8 },
  { header: "Source", key: "source", width: 14 },
  { header: "Switch", key: "switch", width: 22 },
  { header: "Switch Model", key: "model", width: 14 },
  { header: "Switch MAC", key: "switchMac", width: 18 },
  { header: "VC Member", key: "member", width: 10 },
  { header: "Port", key: "port", width: 12 },
  { header: "Port Description", key: "desc", width: 28 },
  { header: "Port Profile", key: "profile", width: 18 },
  { header: "Profile From", key: "profileFrom", width: 16 },
  { header: "Mode", key: "mode", width: 8 },
  { header: "Native VLAN / Network", key: "native", width: 16 },
  { header: "Allowed VLANs", key: "allowed", width: 22, wrap: true },
  { header: "Voice VLAN", key: "voip", width: 12 },
  { header: "Port Auth", key: "auth", width: 10 },
  { header: "Auth State", key: "authState", width: 12 },
  { header: "Port Status", key: "status", width: 10 },
  { header: "Speed/Duplex", key: "speed", width: 12 },
  { header: "PoE On", key: "poeOn", width: 7 },
  { header: "PoE Mode", key: "poeMode", width: 10 },
  { header: "PoE Disabled (config)", key: "poeDisabled", width: 10 },
  { header: "PoE Draw (W)", key: "poeDraw", width: 9 },
  { header: "PoE Priority", key: "poePri", width: 9 },
  { header: "Switch PoE Used / Max (W)", key: "poeBudget", width: 14 },
  { header: "LLDP Neighbor", key: "lldpName", width: 20 },
  { header: "LLDP Neighbor Port", key: "lldpPort", width: 16 },
  { header: "LLDP Neighbor MAC", key: "lldpMac", width: 18 },
  { header: "STP State", key: "stp", width: 12 },
  { header: "RX / TX Errors", key: "errors", width: 10 },
  { header: "Other MACs on Port", key: "others", width: 8 },
  { header: "Note", key: "note", width: 30, wrap: true },
];

/**
 * One site's device rows. `clients` are all wired clients (for the per-port
 * MAC count); only those matching `prefixes` become rows.
 */
export function buildDeviceRows({ siteName, prefixes, clients, ports, devStats, devConfigs, derived,
  includeLldp = true, fmtTime = (t) => (t ? new Date(Number(t) * 1000).toISOString().replace("T", " ").slice(0, 19) : "") }) {
  const { switches, byMac } = indexSiteSwitches(devStats, devConfigs);
  const { configs, usages } = sitePortConfigs(switches, derived);
  const canon = (mac) => byMac.get(norm_mac(mac))?.mac || norm_mac(mac);

  const statByKey = new Map();
  for (const p of ports || []) {
    const k = `${canon(p?.mac || p?.device_mac)}|${norm_port(p?.port_id)}`;
    statByKey.set(k, { ...(statByKey.get(k) || {}), ...p });
  }

  // Every MAC seen per port, any vendor.
  const macsOnPort = new Map();
  const found = new Map(); // `${mac}|${switch}|${port}` -> entry
  for (const c of clients || []) {
    const mac = norm_mac(c?.mac);
    if (!mac) continue;
    const oui = matchOui(mac, prefixes);
    for (const pr of clientPortPairs(c)) {
      const key = `${canon(pr.switchMac)}|${pr.port}`;
      if (!macsOnPort.has(key)) macsOnPort.set(key, new Set());
      macsOnPort.get(key).add(mac);
      if (!oui) continue;
      found.set(`${mac}|${key}`, { mac, oui, key, client: c, latest: pr.latest, sources: new Set(["Wired client"]) });
    }
  }
  if (includeLldp) {
    for (const [key, p] of statByKey) {
      const nmac = norm_mac(p.neighbor_mac);
      const oui = matchOui(nmac, prefixes);
      if (!oui) continue;
      const k = `${nmac}|${key}`;
      const e = found.get(k) || { mac: nmac, oui, key, client: null, latest: true, sources: new Set() };
      e.sources.add("LLDP");
      found.set(k, e);
      if (!macsOnPort.has(key)) macsOnPort.set(key, new Set());
      macsOnPort.get(key).add(nmac);
    }
  }

  const rows = [];
  for (const e of found.values()) {
    const [swMac, port] = [e.key.slice(0, e.key.indexOf("|")), e.key.slice(e.key.indexOf("|") + 1)];
    const sw = byMac.get(swMac) || { mac: swMac, name: swMac, model: "", members: new Map(), vc: false };
    const fpc = fpcFromPort(port);
    const member = fpc !== null ? sw.members.get(fpc) : null;
    const p = statByKey.get(e.key) || {};
    const cfg = configs.get(`${sw.mac}|${port}`) || {};
    const profile = first(p, ["port_usage", "usage"]) || cfg.usage || "";
    const def = usages.get(sw.mac)?.[profile];
    const set = profileSettings(def);
    const c = e.client || {};

    const up = p.up === undefined ? null : p.up;
    const disabled = p.disabled ?? cfg.disabled;
    const draw = num(first(p, ["power_draw", "poe_power_draw", "poe_power"], null));
    const budget = member && (member.poeMax !== null || member.poeUsed !== null)
      ? `${member.poeUsed === null ? "?" : round1(member.poeUsed)} / ${member.poeMax === null ? "?" : round1(member.poeMax)}`
      : "";
    const others = Math.max(0, (macsOnPort.get(e.key)?.size || 1) - 1);
    const poeDisabled = cfg.poe_disabled ?? set.poeDisabled;
    const notes = [];
    if (disabled === true) notes.push("port is disabled");
    else if (up === false) notes.push("port is down now (stale entry)");
    if (!Object.keys(p).length) notes.push("no port stats for this port");
    if (others) notes.push(`${others} other MAC(s) on this port`);
    if (poeDisabled === true && p.poe_on) notes.push("PoE disabled in config but on");

    const rx = num(p.rx_errors);
    const tx = num(p.tx_errors);
    rows.push({
      site: siteName,
      mac: fmtHex(e.mac),
      oui: fmtHex(e.oui),
      maker: first(c, ["manufacture", "manufacturer", "vendor"]) || "",
      hostname: uniq([...arr(c.hostname), ...arr(c.last_hostname), ...arr(c.dhcp_hostname)]).join(", "),
      ip: uniq([...arr(c.last_ip), ...arr(c.ip)]).join(", "),
      vlan: uniq([...arr(c.last_vlan), ...arr(c.vlan)]).join(", "),
      lastSeen: fmtTime(first(c, ["timestamp", "last_seen"], null)),
      latest: yesNo(e.latest),
      source: [...e.sources].sort().reverse().join(" + "),
      switch: sw.name,
      model: member?.model || sw.model,
      switchMac: fmtHex(member?.mac || sw.mac),
      member: sw.vc && fpc !== null ? `FPC ${fpc}${member?.role ? ` (${member.role})` : ""}` : "",
      port,
      desc: first(p, ["port_desc", "description", "desc"]) || cfg.description || set.description || "",
      profile,
      profileFrom: cfg.usage && cfg.usage === profile ? cfg.source : (profile ? "port stats" : ""),
      mode: set.mode || cfg.mode || "",
      native: set.native || cfg.port_network || "",
      allowed: set.allowed || cfg.networks || "",
      voip: set.voip,
      auth: set.auth || cfg.port_auth || "",
      authState: first(p, ["auth_state"]) || first(c, ["auth_state"]) || "",
      status: portStatus(up, disabled),
      speed: fmtSpeedDuplex(p.speed, p.full_duplex, p.duplex),
      poeOn: yesNo(p.poe_on),
      poeMode: first(p, ["poe_mode"]) || "",
      poeDisabled: yesNo(poeDisabled),
      poeDraw: round1(draw),
      poePri: first(p, ["poe_priority", "poe_prio"]) || "",
      poeBudget: budget,
      lldpName: first(p, ["neighbor_system_name"]) || "",
      lldpPort: first(p, ["neighbor_port_desc", "neighbor_port_id"]) || "",
      lldpMac: p.neighbor_mac ? fmtHex(norm_mac(p.neighbor_mac)) : "",
      stp: first(p, ["stp_state"]) || "",
      errors: rx === null && tx === null ? "" : `${rx ?? 0} / ${tx ?? 0}`,
      others,
      note: notes.join("; "),
      __draw: draw,
      __swKey: `${siteName}|${sw.mac}|${fpc ?? ""}`,
      __budget: budget,
      __style: disabled === true || up === false ? "red"
        : others ? "yellow"
          : !e.sources.has("Wired client") ? "blue" : undefined,
    });
  }
  rows.sort((a, b) => a.switch.localeCompare(b.switch) || comparePorts(a.port, b.port) || a.mac.localeCompare(b.mac));
  return rows;
}

/** Per switch (or VC member): device count and PoE draw on those ports. */
export function bySwitchRows(rows) {
  const m = new Map();
  for (const r of rows) {
    const k = r.__swKey;
    const e = m.get(k) || { site: r.site, switch: r.switch, member: r.member, model: r.model, switchMac: r.switchMac,
      devices: new Set(), ports: new Set(), draw: 0, budget: r.__budget };
    e.devices.add(r.mac);
    if (!e.ports.has(r.port)) {
      e.ports.add(r.port);
      e.draw += r.__draw || 0;
    }
    m.set(k, e);
  }
  return [...m.values()]
    .map((e) => ({ ...e, devices: e.devices.size, ports: e.ports.size, draw: round1(e.draw) }))
    .sort((a, b) => a.site.localeCompare(b.site) || a.switch.localeCompare(b.switch) || a.member.localeCompare(b.member));
}

// ---- The tool ------------------------------------------------------------------------------

const DURATION_S = { "1h": 3600, "1d": 86400, "7d": 604800 };

export default {
  id: "oui-device-finder",
  name: "OUI Device Finder",
  description: "Read-only. Finds every wired device whose MAC starts with the OUIs you enter, at one site or "
    + "every site, and lists the switch and port each is on, with the port description, port profile and "
    + "VLANs, PoE state and draw, LLDP neighbour and STP state.",
  tag: "Mist API",
  needs: { mistToken: true, org: true },
  scope: "site",
  params: [
    { id: "ouis", label: "OUI(s) or MAC(s)", type: "textarea", full: true, default: "",
      hint: "One or more, any format: 00:04:5f, 00-04-5F, 00045f, or a full MAC (its first 6 digits are used). "
        + "Separate with commas or new lines." },
    { id: "duration", label: "Look back", type: "select", default: "1d",
      options: [
        { value: "1h", label: "Last hour" },
        { value: "1d", label: "Last day" },
        { value: "7d", label: "Last 7 days" },
      ],
      hint: "How far back Mist's wired client list goes. A longer window also shows devices since unplugged." },
    { id: "includeLldp", label: "Also match LLDP neighbour MACs on switch ports", type: "checkbox", default: true },
  ],

  async run(ctx) {
    const { log, params } = ctx;
    const prefixes = parseOuis(params.ouis);
    const duration = DURATION_S[params.duration] ? params.duration : "1d";
    const includeLldp = params.includeLldp !== false;
    const ouiTxt = prefixes.map(fmtHex).join(", ");
    log(`Searching for OUI ${ouiTxt} (look back ${duration})`, "info");

    const scope = await ctx.targetSites();
    log(`Scope: ${scope.label}`, "info");
    const sites = scope.sites;
    const failed = [];
    const all = [];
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
        const [clients, ports, devStats, devConfigs, derived] = await Promise.all([
          wiredClients(site.id),
          ctx.searchAll(`/sites/${site.id}/stats/ports/search`, { device_type: "switch", limit: 1000 })
            .catch((e) => { log(`${name}: port stats unavailable (${e.message})`, "err"); return []; }),
          ctx.getAll(`/sites/${site.id}/stats/devices`, { type: "switch" })
            .catch((e) => { log(`${name}: switch stats unavailable (${e.message})`, "err"); return []; }),
          ctx.getAll(`/sites/${site.id}/devices`, { type: "switch" })
            .catch((e) => { log(`${name}: switch config unavailable (${e.message})`, "err"); return []; }),
          ctx.mistGet(`/sites/${site.id}/setting/derived`)
            .catch((e) => { log(`${name}: site settings unavailable (${e.message}); inherited profiles limited`, "info"); return {}; }),
        ]);
        const rows = buildDeviceRows({ siteName: name, prefixes, clients, ports, devStats, devConfigs,
          derived: derived || {}, includeLldp, fmtTime: ctx.fmtTime });
        all.push(...rows);
        log(`${name}: ${rows.length} match(es) among ${clients.length} wired client(s), ${devStats.length} switch(es)`,
          rows.length ? "ok" : "info");
      } catch (e) {
        failed.push({ site: name, error: e.message });
        log(`${name}: ${e.message}`, "err");
      }
      ctx.progress(++done, sites.length, name);
    }));
    if (ctx.signal?.aborted) throw new Error("Cancelled.");

    all.sort((a, b) => a.site.localeCompare(b.site) || a.switch.localeCompare(b.switch)
      || comparePorts(a.port, b.port) || a.mac.localeCompare(b.mac));
    const devices = new Set(all.map((r) => r.mac)).size;
    const swRows = bySwitchRows(all);
    const switchCount = new Set(all.map((r) => `${r.site}|${r.switch}`)).size;

    const swColumns = [
      { header: "Site", key: "site", width: 20 },
      { header: "Switch", key: "switch", width: 22 },
      { header: "VC Member", key: "member", width: 14 },
      { header: "Model", key: "model", width: 14 },
      { header: "Switch MAC", key: "switchMac", width: 18 },
      { header: "Devices", key: "devices", width: 9 },
      { header: "Ports", key: "ports", width: 8 },
      { header: "PoE Draw on These Ports (W)", key: "draw", width: 14 },
      { header: "Switch PoE Used / Max (W)", key: "budget", width: 16 },
    ];
    const sumColumns = [{ header: "Item", key: "k", width: 28 }, { header: "Value", key: "v", width: 60, wrap: true }];
    const sum = [
      { k: "Org", v: ctx.orgName || "" },
      { k: "Scope", v: scope.label },
      { k: "OUI(s)", v: ouiTxt },
      { k: "Look back", v: duration },
      { k: "LLDP neighbours matched", v: includeLldp ? "yes" : "no" },
      { k: "Sites searched", v: sites.length },
      { k: "Devices found (distinct MACs)", v: devices },
      { k: "Rows (device x port)", v: all.length },
      { k: "Switches with matches", v: switchCount },
      { k: "Devices on ports down/disabled now", v: all.filter((r) => r.__style === "red").length },
      { k: "Rows on shared ports", v: all.filter((r) => r.others > 0).length },
      { k: "Row colours", v: "red: port down or disabled now; yellow: other MACs on the port; blue: LLDP only" },
      ...failed.map((f) => ({ k: `Failed: ${f.site}`, v: f.error, __style: "red" })),
    ];

    const summary = `${devices} device(s) with OUI ${ouiTxt} across ${switchCount} switch(es)`
      + (failed.length ? `; ${failed.length} site(s) failed` : "");
    log(summary, failed.length ? "err" : "ok");
    return {
      summary,
      filename: ctx.stampedName("mist_oui_devices", scope.fileLabel, "xlsx"),
      sheets: [
        ctx.xlsx.sheet("Devices", DEVICE_COLUMNS, all),
        ctx.xlsx.sheet("By Switch", swColumns, swRows),
        ctx.xlsx.sheet("Summary", sumColumns, sum, { autofilter: false }),
      ],
      preview: { title: `Devices with OUI ${ouiTxt}`, columns: DEVICE_COLUMNS, rows: all },
    };
  },
};
