// Wired 802.1X Supplicants - a built-in Mist Provision Box tool (read-only).
// Finds and catalogues every 802.1X (dot1x) supplicant seen on a wired switch
// port, for one site or every site in the org. Read-only.
//
// Data sources (all GET):
//   /sites/{site_id}/wired_clients/search   wired clients with auth_method/auth_state
//   /orgs/{org_id}/inventory?type=switch    switch names and models, keyed by MAC
//   /orgs/{org_id}/nac_clients/search       optional: Mist Access Assurance detail
//                                           (EAP type, certificate, NAC rule)

const norm = (mac) => String(mac || "").toLowerCase().replace(/[^0-9a-f]/g, "");

// Mist returns some wired-client fields as arrays (port_id, vlan, device_mac,
// username) and also keeps last_* scalars. Take the best single value.
function pick(obj, ...keys) {
  for (const k of keys) {
    let v = obj?.[k];
    if (Array.isArray(v)) v = v.filter((x) => x !== null && x !== undefined && x !== "")[0];
    if (v !== null && v !== undefined && v !== "") return v;
  }
  return "";
}

function joinAll(obj, ...keys) {
  const out = new Set();
  for (const k of keys) {
    const v = obj?.[k];
    if (Array.isArray(v)) v.forEach((x) => x !== null && x !== undefined && x !== "" && out.add(String(x)));
    else if (v !== null && v !== undefined && v !== "") out.add(String(v));
  }
  return [...out].join(", ");
}

export function classify(c) {
  const method = String(pick(c, "auth_method", "last_auth_method") || "").toLowerCase();
  const user = String(pick(c, "last_username", "username") || "");
  if (/dot1x|802\.?1x|eap|peap|ttls|tls/.test(method)) return "dot1x";
  if (/mab|mac/.test(method)) return "mab";
  // No method reported, but an identity that is not the client's own MAC: a supplicant.
  if (!method && user && norm(user) !== norm(c.mac)) return "dot1x (inferred)";
  return method || "";
}

export function stateOf(c) {
  const s = String(pick(c, "auth_state", "last_auth_state") || "").toLowerCase();
  if (!s) return { text: "", ok: null };
  if (/unauth|fail|reject|deny|denied|held|timeout/.test(s)) return { text: s, ok: false };
  if (/auth|success|accept|permit/.test(s)) return { text: s, ok: true };
  return { text: s, ok: null };
}

export default {
  id: "wired-dot1x-supplicants",
  name: "Wired 802.1X Supplicants",
  description:
    "Finds every 802.1X (dot1x) supplicant on any wired switch port and catalogues it by switch, port, VLAN, identity and auth state.",
  tag: "Mist API",
  notice:
    "Contains PII: user identities, MAC and IP addresses of authenticated users and devices. Handle the export accordingly.",
  needs: { mistToken: true, org: true },
  scope: "site",
  params: [
    {
      id: "duration",
      type: "select",
      label: "Look back",
      default: "1d",
      options: [
        { value: "1h", label: "Last hour" },
        { value: "1d", label: "Last 24 hours" },
        { value: "7d", label: "Last 7 days" },
      ],
      hint: "How far back to search wired client sessions.",
    },
    {
      id: "includeFailed",
      type: "checkbox",
      label: "Include failed / unauthenticated dot1x attempts",
      default: true,
    },
    {
      id: "includeMab",
      type: "checkbox",
      label: "Also list MAB (MAC-auth) clients",
      default: false,
      hint: "MAB is not a supplicant; off by default.",
    },
    {
      id: "nacEnrich",
      type: "checkbox",
      label: "Add Mist Access Assurance detail (EAP type, certificate, NAC rule)",
      default: true,
      hint: "Skipped quietly if the org does not use Mist Access Assurance.",
    },
  ],

  async run(ctx) {
    const p = ctx.params;
    const scope = await ctx.targetSites();
    const siteName = Object.fromEntries(scope.orgSites.map((s) => [s.id, s.name]));
    const siteIds = new Set(scope.sites.map((s) => s.id));
    ctx.log(`Searching wired 802.1X supplicants on ${scope.label} (look back ${p.duration})`);

    // ---- Switch inventory: MAC -> name/model ----
    ctx.status("Loading switch inventory…");
    const switches = new Map();
    try {
      const inv = await ctx.getAll(`/orgs/${ctx.orgId}/inventory`, { type: "switch" });
      for (const d of inv) {
        if (d.mac) switches.set(norm(d.mac), { name: d.name || "", model: d.model || "", serial: d.serial || "" });
      }
      ctx.log(`${switches.size} switches in inventory`, "ok");
    } catch (e) {
      ctx.log(`Could not load switch inventory (${e.message}); switch names will be blank`, "err");
    }

    // ---- Optional NAC (Mist Access Assurance) detail: client MAC -> latest record ----
    const nac = new Map();
    if (p.nacEnrich) {
      ctx.status("Loading Access Assurance clients…");
      try {
        const rows = await ctx.searchAll(`/orgs/${ctx.orgId}/nac_clients/search`, {
          type: "wired",
          duration: p.duration,
          limit: 1000,
        });
        for (const r of rows) {
          if (r.site_id && !siteIds.has(r.site_id)) continue;
          const k = norm(r.mac);
          if (!k) continue;
          const ts = Number(r.last_seen || r.timestamp || 0);
          const prev = nac.get(k);
          if (!prev || ts > prev.__ts) nac.set(k, { ...r, __ts: ts });
        }
        ctx.log(`${nac.size} wired Access Assurance clients`, "ok");
      } catch (e) {
        ctx.log(`Access Assurance detail not available (${e.message})`, "info");
      }
    }

    // ---- Wired clients per site ----
    const found = new Map(); // key: client|switch|port -> row
    let done = 0;
    let scanned = 0;
    let skippedNonSwitch = 0;
    const errors = [];

    await ctx.pool(
      ctx.POOL_LIMIT,
      scope.sites.map((site) => async () => {
        if (ctx.signal.aborted) return;
        try {
          const clients = await ctx.searchAll(`/sites/${site.id}/wired_clients/search`, {
            duration: p.duration,
            limit: 1000,
          });
          scanned += clients.length;
          for (const c of clients) {
            const kind = classify(c);
            const isDot1x = kind.startsWith("dot1x");
            if (!isDot1x && !(p.includeMab && kind === "mab")) continue;

            const st = stateOf(c);
            if (!p.includeFailed && st.ok === false) continue;

            const devMac = norm(pick(c, "last_device_mac", "device_mac"));
            const sw = switches.get(devMac);
            if (switches.size && devMac && !sw) {
              skippedNonSwitch++; // seen on a gateway or other non-switch device
              continue;
            }

            const mac = norm(c.mac);
            const port = String(pick(c, "last_port_id", "port_id"));
            const ts = Number(pick(c, "timestamp", "last_seen") || 0);
            const key = `${mac}|${devMac}|${port}`;
            const prev = found.get(key);
            if (prev && prev.__ts >= ts) continue;

            const n = nac.get(mac) || {};
            const identity = pick(c, "last_username", "username") || pick(n, "username", "last_username");
            const row = {
              __ts: ts,
              __state: st.ok === false ? "failed" : st.ok === null ? "other" : "ok",
              site: siteName[c.site_id || site.id] || site.name,
              switch: sw?.name || "",
              model: sw?.model || "",
              switch_mac: devMac ? ctx.fmtMac(devMac) : "",
              port,
              vlan: String(pick(c, "last_vlan", "vlan")),
              client_mac: mac ? ctx.fmtMac(mac) : "",
              identity: String(identity || ""),
              method: kind,
              state: st.text,
              eap_type: String(pick(n, "auth_type", "last_auth_type") || ""),
              nac_rule: String(pick(n, "nacrule_name", "last_nacrule_name") || ""),
              cert_cn: String(pick(n, "cert_cn", "cert_subject") || ""),
              ip: joinAll(c, "last_ip", "ip"),
              hostname: String(pick(c, "last_hostname", "hostname", "dhcp_hostname") || ""),
              manufacturer: String(pick(c, "manufacture", "manufacturer") || ""),
              last_seen: ts ? ctx.fmtTime(ts) : "",
            };
            found.set(key, row);
          }
        } catch (e) {
          errors.push([site.name, e.message]);
          ctx.log(`${site.name}: ${e.message}`, "err");
        } finally {
          done++;
          ctx.progress(done, scope.sites.length, site.name);
        }
      })
    );

    if (ctx.signal.aborted) throw new Error("Cancelled");

    const rows = [...found.values()].sort(
      (a, b) =>
        a.site.localeCompare(b.site) ||
        (a.switch || a.switch_mac).localeCompare(b.switch || b.switch_mac) ||
        a.port.localeCompare(b.port, undefined, { numeric: true }) ||
        a.client_mac.localeCompare(b.client_mac)
    );
    rows.forEach((r) => delete r.__ts);

    // ---- Supplicants per port: flag ports with more than one ----
    const byPort = new Map(); // site|switch|port -> rows
    for (const r of rows) {
      const k = `${r.site}|${r.switch_mac}|${r.port}`;
      if (!byPort.has(k)) byPort.set(k, []);
      byPort.get(k).push(r);
    }
    const multiPortRows = [];
    for (const group of byPort.values()) {
      for (const r of group) {
        r.port_count = group.length;
        // Failed stays red; otherwise a shared port is blue; unclear state is yellow.
        if (r.__state === "failed") r.__style = "red";
        else if (group.length > 1) r.__style = "blue";
        else if (r.__state === "other") r.__style = "yellow";
      }
      if (group.length > 1) {
        const g = group[0];
        multiPortRows.push({
          site: g.site,
          switch: g.switch,
          switch_mac: g.switch_mac,
          port: g.port,
          count: group.length,
          authenticated: group.filter((r) => r.__state === "ok").length,
          failed: group.filter((r) => r.__state === "failed").length,
          vlans: [...new Set(group.map((r) => r.vlan).filter(Boolean))].join(", "),
          macs: group.map((r) => r.client_mac).join("\n"),
          identities: group.map((r) => r.identity || "(none)").join("\n"),
          manufacturers: group.map((r) => r.manufacturer || "?").join("\n"),
        });
      }
    }
    multiPortRows.sort((a, b) => b.count - a.count || a.site.localeCompare(b.site));

    ctx.log(`Scanned ${scanned} wired client records; ${rows.length} supplicant entries`, "ok");
    if (multiPortRows.length) ctx.log(`${multiPortRows.length} port(s) have more than one supplicant`, "info");
    if (skippedNonSwitch) ctx.log(`${skippedNonSwitch} records were on non-switch devices and were left out`);

    // ---- Per-switch rollup ----
    const bySwitch = new Map();
    for (const r of rows) {
      const k = `${r.site}|${r.switch_mac}`;
      const s =
        bySwitch.get(k) ||
        { site: r.site, switch: r.switch, model: r.model, switch_mac: r.switch_mac, ports: new Set(), multi: new Set(), total: 0, ok: 0, failed: 0, other: 0 };
      s.ports.add(r.port);
      if (r.port_count > 1) s.multi.add(r.port);
      s.total++;
      s[r.__state]++;
      bySwitch.set(k, s);
    }
    const switchRows = [...bySwitch.values()].map((s) => ({ ...s, ports: s.ports.size, multi: s.multi.size }));
    const failed = rows.filter((r) => r.__state === "failed").length;
    rows.forEach((r) => delete r.__state);

    const columns = [
      { header: "Site", key: "site" },
      { header: "Switch", key: "switch" },
      { header: "Model", key: "model" },
      { header: "Switch MAC", key: "switch_mac" },
      { header: "Port", key: "port" },
      { header: "Supplicants on Port", key: "port_count" },
      { header: "VLAN", key: "vlan" },
      { header: "Client MAC", key: "client_mac" },
      { header: "Identity / Username", key: "identity", width: 32 },
      { header: "Auth Method", key: "method" },
      { header: "Auth State", key: "state" },
      { header: "EAP Type", key: "eap_type" },
      { header: "NAC Rule", key: "nac_rule" },
      { header: "Cert CN", key: "cert_cn", width: 30 },
      { header: "IP", key: "ip" },
      { header: "Hostname", key: "hostname" },
      { header: "Manufacturer", key: "manufacturer" },
      { header: "Last Seen", key: "last_seen" },
    ];
    const switchCols = [
      { header: "Site", key: "site" },
      { header: "Switch", key: "switch" },
      { header: "Model", key: "model" },
      { header: "Switch MAC", key: "switch_mac" },
      { header: "Ports with supplicants", key: "ports" },
      { header: "Ports with 2+ supplicants", key: "multi" },
      { header: "Supplicants", key: "total" },
      { header: "Authenticated", key: "ok" },
      { header: "Failed", key: "failed" },
      { header: "Other state", key: "other" },
    ];
    const multiCols = [
      { header: "Site", key: "site" },
      { header: "Switch", key: "switch" },
      { header: "Switch MAC", key: "switch_mac" },
      { header: "Port", key: "port" },
      { header: "Supplicants", key: "count" },
      { header: "Authenticated", key: "authenticated" },
      { header: "Failed", key: "failed" },
      { header: "VLANs", key: "vlans" },
      { header: "Client MACs", key: "macs", width: 20, wrap: true },
      { header: "Identities", key: "identities", width: 32, wrap: true },
      { header: "Manufacturers", key: "manufacturers", width: 24, wrap: true },
    ];

    const summary =
      `${rows.length} supplicant${rows.length === 1 ? "" : "s"} on ${switchRows.length} switch` +
      `${switchRows.length === 1 ? "" : "es"} across ${scope.label}` +
      (failed ? ` (${failed} failed)` : "") +
      (multiPortRows.length ? `; ${multiPortRows.length} port(s) with more than one supplicant` : "") +
      (errors.length ? `. ${errors.length} site(s) failed to load` : "");

    const info = [
      ["Org", ctx.orgName],
      ["Scope", scope.label],
      ["Look back", p.duration],
      ["Include failed attempts", p.includeFailed ? "yes" : "no"],
      ["Include MAB", p.includeMab ? "yes" : "no"],
      ["Access Assurance detail", p.nacEnrich ? (nac.size ? `yes (${nac.size} clients)` : "requested, none found") : "no"],
      ["Wired client records scanned", scanned],
      ["Ports with more than one supplicant", multiPortRows.length],
      ["Row colours", "red = failed, blue = shares a port with another supplicant, yellow = unclear state"],
      ["Left out (non-switch device)", skippedNonSwitch],
      ["Generated", new Date().toLocaleString()],
      ...errors.map(([s, m]) => [`Error: ${s}`, m]),
    ];

    return {
      summary,
      filename: ctx.stampedName("mist_wired_dot1x_supplicants", scope.fileLabel, "xlsx"),
      sheets: [
        ctx.xlsx.sheet("Supplicants", columns, rows, { tabColor: "1F4E78" }),
        ctx.xlsx.sheet("Multi-Supplicant Ports", multiCols, multiPortRows, { tabColor: "2F75B5" }),
        ctx.xlsx.sheet("By Switch", switchCols, switchRows, { tabColor: "548235" }),
        ctx.xlsx.sheet("Info", [{ header: "Field" }, { header: "Value" }], info, { autofilter: false, freeze: null }),
      ],
      preview: { title: "Supplicants", columns, rows },
    };
  },
};
