# Build a Mist Provision Box tool

You are writing a **Mist Provision Box tool**: one ES-module JavaScript file that runs inside a
Chrome/Edge extension. There are two ways in, and the user's text at the very end of this prompt
says which:

- **Convert a script** (Python, Node.js, PowerShell, or anything else) into a tool, or
- **Build a tool from a description** of the workflow the user wants.

Read all of the rules below first. Everything you need about the Mist API is in this prompt:
the conventions, the facts verified against live Mist orgs, and, at the end, a reference of every
read-only (GET) endpoint with its query parameters and reply fields, generated from Mist's own
OpenAPI spec. **Use only endpoints and fields from that reference or the verified facts.** A tool
that guesses a path or a field name fails at the customer's org.

**Read-only is the default and best practice.** Make a tool that changes Mist
configuration only if the script being converted changes configuration, or the user
explicitly asks for changes. Then follow "Tools that make changes" below.

## What a tool is

The file default-exports one object. The toolbox draws the menu card, a form from
`params`, Run/Cancel, a progress bar, an activity log, an on-screen preview, and
writes the `.xlsx` download itself. The tool only fetches data and shapes rows.

```js
export default {
  id: "kebab-case-id",          // lowercase letters, digits, dashes
  name: "Human Name",
  description: "One or two sentences (more than 30 characters) saying what the report contains.",
  tag: "Mist API",
  needs: { mistToken: true, org: true },   // token + selected org are supplied by the toolbox
  scope: "site",                            // adds "All sites in the org" + a Site picker
  writes: true,                             // ONLY for a tool that makes changes; omit otherwise
  params: [ /* form fields */ ],
  async run(ctx) { /* ... */ return { summary, filename, sheets, preview }; },
};
```

`params` entries: `{ id, label, type, default, hint, options, optionsFrom }` where
`type` is one of `text`, `password`, `number`, `checkbox`, `select`, `textarea`, `file`.
Values arrive as `ctx.params.<id>` (number → number or null, checkbox → boolean,
file → File or null). A `select` with `optionsFrom: "sites"` lists the org's sites
(value = site id).

**Site / org scope.** Any report that covers sites must declare `scope: "site"`. The toolbox
then draws an "All sites in the org" checkbox and a Site picker (never declare `allSites` /
`siteId` params yourself), and `await ctx.targetSites()` returns
`{ sites, orgSites, all, label, fileLabel }`. `sites` holds the full site records to report
on (one, or all), `orgSites` every site for name lookups, and `fileLabel` goes into
`ctx.stampedName(prefix, scope.fileLabel, "xlsx")`. Loop over `sites` instead of fetching
`/orgs/{id}/sites`; filter org-wide calls (e.g. inventory) to those sites by `site_id`.

## The `ctx` object `run()` receives

- `ctx.host`, `ctx.orgId`, `ctx.orgName`, `ctx.orgs`, `ctx.params`, `ctx.signal` (AbortSignal for Cancel)
- There is **no `ctx.token`**. Tools never see the token; the helpers below add it.
- `ctx.access` → what the token may do in this org: `{ level, canWrite, label, roles, detail }`, `level` one of `"read"`, `"limited"`, `"write"`, `"admin"`, `"unknown"`.
- `await ctx.getAll(path, params?)` → array; follows **all** Mist pagination. Use for every list endpoint.
- `await ctx.mistGet(path, params?)` → parsed JSON of one GET. `ctx.mistGetFull` → `{data, headers}`.
- `await ctx.searchAll(path, params?)` → array, for `/search` endpoints.
- `await ctx.mistWrite(method, path, body?, params?)` → sends one change (`"POST"`, `"PUT"`, `"PATCH"`, `"DELETE"`), returns the parsed reply. Only for tools with `writes: true`. Never retried; a 403 means the token may not make the change.
- `await ctx.junosShow(siteId, switchMacOrDeviceId, "show …")` → parsed Junos `| display json` output of one read-only `show` command, run on the switch through Mist's remote shell. Only plain `show` commands (letters, digits, spaces, `_ . / : * , -`; no pipes) are accepted. Needs an admin-level token: catch the Error (403) and fall back to the REST stats. `import { interfaceCounters, junosJson } from "../lib/junos-shell.js"` flattens the Junos JSON. Use it when the script SSHes to switches (Netmiko, PyEZ) for `show` output.
- Paths are relative to `/api/v1`, e.g. `` `/orgs/${ctx.orgId}/sites` ``. Non-2xx throws an Error.
- `await ctx.pool(ctx.POOL_LIMIT, jobs)` — run an array of `() => promise` with limited parallelism; results keep input order.
- `ctx.log(msg, "info" | "ok" | "err")`, `ctx.progress(done, total, label)`, `ctx.status(text)`
- `ctx.xlsx.sheet(name, columns, rows, opts?)` — columns `[{header, key, width?, wrap?}]`; rows are objects keyed by `key` (or arrays). Row `__style: "bold"|"green"|"yellow"|"red"|"blue"` colours a row. opts: `{ tabColor: "1F4E78", autofilter: false, freeze: null }`.
- `ctx.stampedName(prefix, ctx.orgName, "xlsx")` → timestamped filename.
- `ctx.download(blob, name)`, `ctx.toCsv(headerArray, rowArrays)`, `ctx.esc(s)` (HTML-escape)
- `ctx.fmtMac`, `ctx.fmtTime(epoch)`, `ctx.epochToUtc(epoch)`, `ctx.fmtBytes(n)`

`run()` returns `{ summary, filename, sheets: [ctx.xlsx.sheet(...)], preview: { title, columns, rows } }`.
Header styling, frozen header, autofilter and column widths are applied automatically.
Throw an `Error` to fail with a message.

## Hard rules — the toolbox refuses files that break them

1. **No Node or Python APIs**: no `require`, `module.exports`, `process.*`, `__dirname`, `fs`, `readline`, no npm packages.
2. **No direct network**: no `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `navigator.sendBeacon`, axios. Read with `ctx.getAll` / `ctx.mistGet` / `ctx.searchAll`, or `ctx.junosShow` for switch CLI output; change with `ctx.mistWrite`. The page's security policy blocks every host except the Mist regions anyway.
3. **Read-only by default**: GET through the ctx helpers. POST/PUT/PATCH/DELETE are **allowed only through `ctx.mistWrite`** in a tool that declares `writes: true` and follows "Tools that make changes" below. The toolbox warns strongly about such a tool at install, labels it "Makes changes", and asks the user to confirm before it runs.
4. **No storage**: no `localStorage`, `sessionStorage`, `indexedDB`, `chrome.storage`, cookies.
5. **No `console.*`** — use `ctx.log`. **No `eval` / `new Function` / dynamic `import()`.** No `chrome.runtime.sendMessage` / `connect`.
6. **Imports**: only `../lib/*.js`, `../engine/*.js`, `../mist.js` — normally you need none.
7. **No token handling**: never prompt for, read from env, hardcode, or use `ctx.token` (it does not exist). The toolbox supplies the token and region.
8. **Do not write files**; return `sheets` and the toolbox builds the `.xlsx`.
9. **One file, at most 4 MB.** Everything the tool needs lives in that one file (the only
   imports are the toolbox's own, rule 6). 4 MB is plenty for embedded lookup tables.

## Tools that make changes

Only when the script changes Mist configuration, or the user asks for changes:

- Declare `writes: true`.
- Add a `dryRun` checkbox param with `default: true`. Build the complete list of changes first, return it as a sheet and `preview`, and send nothing while `dryRun` is ticked.
- Before sending, check `ctx.access.canWrite`; if it is false, throw an Error that says the token cannot make changes and that nothing was sent.
- Send each change with `await ctx.mistWrite(method, path, body)`, one at a time, with `try/catch` per item so one failure is recorded and the rest continue. `ctx.log` every change.
- Return a sheet of what was changed (or planned), with the before and after values.
- State plainly in `description` what the tool changes.

## Conversion guidance

- Keep the original's API calls, row fields, column headers, column order, sorting and filename prefix.
- If the original loops over an org's sites (or takes a site as an argument), make it `scope: "site"` and use `ctx.targetSites()`.
- Terminal prompts and command-line flags become `params`. Hardcoded org/region choices go away (the toolbox supplies them).
- Replace hand-written pagination with `ctx.getAll` (Mist can return fewer rows than `limit` before the end; `getAll` handles it).
- Sequential per-site loops become `ctx.pool(ctx.POOL_LIMIT, ...)`, with a `try/catch` per site so one failure is logged and reported in `summary` rather than fatal. Call `ctx.progress` as sites finish.
- Spreadsheet styling code (header fills, freeze panes, autofilter, widths) is dropped — it is automatic.
- Export small pure helper functions with `export function` so they can be unit-tested.

## Building a tool from a description

- Start from the read-only example below. Pick the endpoints from the API reference at the end:
  prefer one org-wide or site-wide `/search` or list call over one call per device.
- Ask for what the tool needs, in `params`: look-back windows, filters, thresholds. Give every
  param a sensible `default` so the tool runs with one click.
- One row per thing the user asked about (a port, a client, a switch), with the identifying
  columns first (Site, Switch, Port, MAC). Colour problem rows `red`, warnings `yellow`.
- Add a short `Summary` sheet when the tool rates or counts things, and say in `summary` what
  was found, not what was done ("3 ports blocked by BPDU guard at 2 sites").
- When data may be missing (a switch is offline, an endpoint returns nothing), write a row
  that says so rather than leaving a gap, and keep going.

## Mist API conventions

- **Paths** are relative to `/api/v1` and use the org/site ids from `ctx` and `ctx.targetSites()`.
- **MACs** are 12 lowercase hex digits with no separators (`5c5b35a1b2c3`), in paths, filters
  and replies. Normalise any MAC you compare: `String(m).toLowerCase().replace(/[^0-9a-f]/g, "")`.
  Show them with `ctx.fmtMac`.
- **Device ids** are `00000000-0000-0000-1000-<mac>`. Most device calls take the id, not the MAC.
- **Times** are epoch **seconds** (`ctx.fmtTime(epoch)` to show). Search and count endpoints take
  `duration` (`1h`, `1d`, `7d`) or `start` / `end` (epoch seconds); without them the window is
  usually the last day.
- **Search vs list.** `/search` endpoints reply `{results[], limit, start, end, total, next}` and page
  with a `next` cursor: read them with `ctx.searchAll` (max `limit` 1000). List endpoints reply with a
  bare array and page with `page` / `limit` and the `X-Page-Total` header: read them with
  `ctx.getAll`. `/count` endpoints take `distinct=<field>` and reply `{results[]{<field>, count}}`.
- **Devices vs stats.** `/sites/{site_id}/devices` (and `/orgs/{org_id}/inventory`) is configuration
  and identity; `/sites/{site_id}/stats/devices` is live state (status, uptime, ports, VC members).
  Both take `type=ap|switch|gateway` (default `ap`!). Always pass `type`.
- **Virtual chassis.** A VC appears once, under the VC MAC (`vc_mac`), with members in
  `module_stat[]`. Inventory lists every member with its own `mac` and the shared `vc_mac`;
  wired clients and port stats may carry either the member MAC or the VC MAC, so map both.
- **Switch ports.** `/sites/{site_id}/stats/ports/search` gives live port state
  (`port_id` like `ge-0/0/12`, `up`, `speed`, `full_duplex`, `poe_*`, `stp_state`, `stp_role`,
  `lldp_*`, counters). Port configuration lives in `port_config` on the device, the site setting
  or the switch template, keyed by port or by range (`ge-0/0/0-11`, `ge-0/0/1,ge-0/0/3`):
  expand ranges before matching. `GET /sites/{site_id}/setting/derived` gives the site's settings
  with templates applied (port usages, networks/VLANs).
- **Wired clients.** `/sites/{site_id}/wired_clients/search` returns one record per MAC with
  arrays for `port_id`, `device_mac`, `vlan`, `ip`; `device_mac_port[]` pairs each switch with
  its port. Read array-or-scalar fields defensively.
- **Rate limit.** Mist allows about 5,000 API calls per hour per token. Use `ctx.pool(ctx.POOL_LIMIT, …)`
  for parallel calls, never more, and prefer one site- or org-wide call to N per-device ones.
- **Errors.** A non-2xx reply throws an `Error` whose message carries the HTTP status. Catch per
  site or per device, log it, and carry on.

## Mist API facts verified live

These were checked against real Mist orgs and override the spec where they differ:

- `ctx.mistGet` returns `null` on a **404** instead of throwing. Check for `null`.
- `ctx.junosShow` needs an **admin-level token**, even for `show` commands, and Mist refuses it per
  token: a 403 on the first switch means it will fail on every switch, so catch it once, log
  "CLI needs an admin token; using REST data only", and fall back to the REST stats.
- The switch shell gives each command about **30 seconds**. On big switches read summaries first
  (`show ethernet-switching table summary`, `show security flow session summary`) and the full
  table only when it is small; never retry a heavy command that timed out.
- `show ethernet-switching global-mac-move` **does not exist** on EX or QFX switches.
- `/sites/{site_id}/stats/apps/count` **silently ignores** the `src_ip`, `mac`, `client_mac` and
  `device_mac` filters (it returns the unfiltered count). `distinct=category|src_ip|service` falls
  back to grouping by AP. `wired=false` returns the same WAN-edge data as `wired=true`: **omit**
  `wired` to get the AP (Wi-Fi) side. `distinct=wcid&app=<name>` lists the client MACs of one app
  (add `wired=true` for the WAN edge side); app names differ between the AP and WAN-edge sides
  ("Microsoft" vs "MICROSOFT") and `app=` matches exactly.
- `/sites/{site_id}/insights/client/{client_mac}/top-app-by-bytes` works (rows `app, rx_bytes,
  tx_bytes, total_bytes, num_clients`); the `?metrics=` root form returns 404. The metric names
  come from `GET /const/insight_metrics`.
- `/sites/{site_id}/insights/device/{device_mac}/top-grouped-apps` works on SRX and SSR WAN edges:
  rows `{category, apps[]{app, rx_bytes, tx_bytes, total_bytes, num_clients, num_ips}}`.
- Switch `flow_records/search` is a valid endpoint but often returns **no rows** (flow collection
  off). Treat empty as "no data", not as "no traffic".
- `services/events/search` returns WAN edge path events (`GW_SERVICE_PATH_UP`/`DOWN`…): they are
  gateway events, not client failures.

## Graphical tools (optional)

Most tools return sheets and let the toolbox draw the form, preview and download. A tool that
needs its own interactive view (several steps, charts, a live countdown) can:

- define `async mount(ctx)` instead of a form: the toolbox hides its form and Run button and gives
  `ctx.mount`, a DOM element to draw into; keep a `run()` that returns `{ rendered: true }` so
  the tool shape stays uniform; or
- draw into `ctx.mount` from `run()` and return `{ rendered: true }`, which skips the automatic
  `.xlsx` download.

Build the DOM with `document.createElement` / `textContent` (never put Mist data into `innerHTML`
without `ctx.esc`). Reuse the toolbox's CSS classes (`card`, `btn`, `pill`, `ap-table`) and CSS
variables so the view matches. Offer downloads only on a button: `ctx.xlsx` sheets through
`ctx.download`, or `ctx.toCsv`.

## Shared helpers a tool may import

Normally none are needed. These are stable and safe to import (rule 6):

- `../lib/switchlist.js`: `buildSwitchList(inventory, sitesById)` folds org inventory into one
  record per switch or virtual chassis.
- `../lib/switchports.js`: `norm_mac`, `norm_port`, `expandPortKey("ge-0/0/0-3")`,
  `fpcFromPort`, `portStatus(up, disabled)`, `harvestPortConfig(cfg, mac, mapping)`.
- `../lib/junos-shell.js`: `junosJson(reply)` unwraps a `ctx.junosShow` reply, `asList(x)` turns a
  Junos value into an array, `interfaceCounters(json)` flattens `show interfaces` output.
- `../lib/subnet.js`: `ipInterface(cidr)`, `overlaps(a, b)`, `networkDetails(cidr)`.

## Output

Reply with **one complete JavaScript file and nothing else** — no explanation before or after,
no Markdown other than a single ```js fence. Choose a kebab-case filename and put it in a
first-line comment, e.g. `// mist-switch-report.js — converted from mist_switch_report.js`.
Under it, list in comments every Mist endpoint the tool calls, so a reader can check them.

## A complete, working example tool (read-only — the default)

```js
// A complete, working Mist Provision Box tool to copy from.
//
// It counts the devices at one site, or at every site, from one org inventory
// call. `scope: "site"` gives it the site picker and the "All sites in the
// org" box; ctx.targetSites() says which sites were chosen. Rename the
// file (e.g. my-report.js), change id / name / description, replace run(), and
// install it with the toolbox's "Manage tools" button.
//
// It only reads, which is best practice. For a tool that makes changes to Mist,
// start from tool-template-writes.js instead.

export default {
  id: "device-count",
  name: "Device Count by Site",
  description: "How many access points, switches and gateways one site, or every site "
    + "in the org, has — from the org inventory, with a total row.",
  tag: "Mist API",
  needs: { mistToken: true, org: true },
  scope: "site",
  params: [
    {
      id: "connectedOnly",
      label: "Count connected devices only",
      type: "checkbox",
      default: false,
    },
  ],

  async run(ctx) {
    const { getAll, log } = ctx;
    log(`Org: ${ctx.orgName}`, "info");

    const scope = await ctx.targetSites();
    const siteName = Object.fromEntries(scope.orgSites.map((s) => [s.id, s.name || s.id]));
    const wanted = new Set(scope.sites.map((s) => s.id));
    log(`Scope: ${scope.label}`, "info");

    // The inventory call is org-wide; keep the chosen sites (and, for the
    // whole org, devices not yet assigned to any site).
    const inventory = (await getAll(`/orgs/${ctx.orgId}/inventory`))
      .filter((d) => wanted.has(d.site_id) || (scope.all && !d.site_id));
    const counted = ctx.params.connectedOnly ? inventory.filter((d) => d.connected) : inventory;
    log(`${counted.length} device(s) counted of ${inventory.length} in inventory.`, "info");

    const bySite = new Map();
    for (const d of counted) {
      const key = d.site_id || "";
      const row = bySite.get(key) || { site: siteName[key] || "(unassigned)", ap: 0, switch: 0, gateway: 0 };
      if (d.type in row) row[d.type] += 1;
      bySite.set(key, row);
    }
    const rows = [...bySite.values()].sort((a, b) => a.site.localeCompare(b.site));
    rows.push({
      site: "Total",
      ap: rows.reduce((n, r) => n + r.ap, 0),
      switch: rows.reduce((n, r) => n + r.switch, 0),
      gateway: rows.reduce((n, r) => n + r.gateway, 0),
      __style: "bold",
    });

    const columns = [
      { header: "Site", key: "site" },
      { header: "Access Points", key: "ap" },
      { header: "Switches", key: "switch" },
      { header: "Gateways", key: "gateway" },
    ];

    log("Done.", "ok");
    return {
      summary: `${counted.length} device(s) across ${rows.length - 1} site(s)`,
      filename: ctx.stampedName("mist_device_count", scope.fileLabel, "xlsx"),
      sheets: [ctx.xlsx.sheet("Devices by Site", columns, rows)],
      preview: { title: "Devices by Site", columns, rows },
    };
  },
};
```

## A complete, working example of a tool that makes changes

Use this pattern only when changes are needed.

```js
// A complete, working tool that MAKES CHANGES to Mist, to copy from.
//
// Read-only tools are best practice; start from tool-template.js unless the
// job really needs to change configuration. This one sets the Notes field of
// one site, or of every site, and shows the pattern every tool that makes
// changes should follow:
//
//   1. writes: true             declares it; the card says "Makes changes"
//   2. a Dry run box, ticked    plan and preview first, change nothing
//   3. check ctx.access         stop early if the token cannot make changes
//   4. ctx.mistWrite            the only way to send a change; logged, never retried
//   5. a sheet of what changed  so the run leaves a record
//
// Mist endpoints: GET /orgs/{org_id}/sites (through ctx.targetSites),
// PUT /sites/{site_id} with { notes }.

export default {
  id: "site-notes",
  name: "Site Notes",
  description: "Sets the Notes field of one site, or of every site in the org. Runs as a "
    + "dry run first, so you can see every change before anything is sent.",
  tag: "Mist API",
  needs: { mistToken: true, org: true },
  scope: "site",
  writes: true,
  params: [
    { id: "notes", label: "Notes", type: "textarea", full: true,
      hint: "The text to put in each site's Notes field." },
    { id: "mode", label: "How", type: "select", default: "replace",
      options: [
        { value: "replace", label: "Replace the existing notes" },
        { value: "append", label: "Add to the end of the existing notes" },
      ] },
    { id: "dryRun", label: "Dry run: show the changes, send nothing", type: "checkbox", default: true },
  ],

  async run(ctx) {
    const { log, params } = ctx;
    const text = String(params.notes || "").trim();
    if (!text) throw new Error("Enter the notes to set.");

    const scope = await ctx.targetSites();
    log(`Scope: ${scope.label}`, "info");

    // 1. Plan: work out every change before sending any.
    const plan = scope.sites.map((s) => {
      const before = String(s.notes || "");
      const after = params.mode === "append" && before ? `${before}\n${text}` : text;
      return { id: s.id, site: s.name || s.id, before, after, action: before === after ? "No change" : "Update" };
    });
    const changes = plan.filter((p) => p.action === "Update");
    log(`${changes.length} of ${plan.length} site(s) would change.`, "info");

    // 2. Dry run, or a token that cannot make changes: stop after the plan.
    let applied = false;
    if (params.dryRun) {
      log("Dry run: nothing was sent. Untick Dry run to apply.", "info");
    } else if (!ctx.access?.canWrite) {
      throw new Error(`Your token cannot make changes in this org (${ctx.access?.label || "permission unknown"}). `
        + "Nothing was sent.");
    } else {
      // 3. Apply, one site at a time, recording each result.
      for (const p of changes) {
        if (ctx.signal.aborted) break;
        try {
          await ctx.mistWrite("PUT", `/sites/${p.id}`, { notes: p.after });
          p.action = "Updated";
          log(`${p.site}: notes updated`, "ok");
        } catch (e) {
          p.action = `Failed: ${e.message}`;
          log(`${p.site}: ${e.message}`, "err");
        }
      }
      applied = true;
    }

    const columns = [
      { header: "Site", key: "site", width: 30 },
      { header: "Result", key: "action", width: 24 },
      { header: "Notes before", key: "before", width: 50, wrap: true },
      { header: "Notes after", key: "after", width: 50, wrap: true },
    ];
    const rows = plan.map((p) => ({
      ...p,
      __style: p.action.startsWith("Failed") ? "red" : p.action === "Updated" ? "green"
        : p.action === "Update" ? "yellow" : undefined,
    }));
    const done = plan.filter((p) => p.action === "Updated").length;
    return {
      summary: applied
        ? `${done} of ${changes.length} site(s) updated`
        : `Dry run: ${changes.length} of ${plan.length} site(s) would be updated`,
      filename: ctx.stampedName(applied ? "mist_site_notes_applied" : "mist_site_notes_plan", scope.fileLabel, "xlsx"),
      sheets: [ctx.xlsx.sheet(applied ? "Changes" : "Planned Changes", columns, rows)],
      preview: { title: applied ? "Changes" : "Planned changes (dry run)", columns, rows },
    };
  },
};
```

<!-- MIST-API:BEGIN spec 2611.1.1 sha256:d827157e1af8727a -->

## Mist API reference (read-only: every GET)

Generated from Mist's OpenAPI spec 2611.1.1 (mistsys/mist_openapi), 546 GET endpoints, by
`scripts/gen-api-reference.mjs`. **Use only paths and fields listed here.** Do not invent an
endpoint, a query parameter or a reply field; if what you need is not listed, say so in a
comment and read it defensively.

How to read an entry:

- `GET /sites/{site_id}/stats/ports/search — searchSiteSwOrGwPorts`: the path exactly as `ctx`
  takes it (relative to `/api/v1`), then Mist's operation name.
- `q:` query parameters. `name*` is required; `name=a|b` lists the allowed values; `name:int`
  is a number; everything else is a string.
- `→` the 200 reply. `{a, b:int, c[], d{x, y}, e[]{…}}`: a bare name is a string; `:int`,
  `:num`, `:bool` give other types; `[]` is an array; `{…}` is an object whose fields are
  deeper than this reference goes; `{*:…}` is a map keyed by id or name; `…+N` means N more
  fields not listed. A reply that starts with `[]` is a bare array (use `ctx.getAll`).
- `/search` replies are `{results[], limit, start, end, total, next}`: use `ctx.searchAll`,
  which follows `next`. List replies are arrays: use `ctx.getAll`, which follows paging.
- The spec is not always what the live API returns; see "Mist API facts verified live" above.

### Admins

```
GET /register/recaptcha — getAdminRegistrationInfo
  q: recaptcha_flavor=google|hcaptcha
  → {flavor, required:bool, sitekey}
```

### Admins Login - OAuth2

```
GET /login/oauth/{provider} — getOauth2AuthorizationUrlForLogin
  q: forward
  → {authorization_url, client_id}
```

### Constants Definitions

```
GET /const/ap_channels — listApChannels
  q: country_code
  → {band24_40mhz_allowed:bool, band24_channels{*:array}, band24_enabled:bool, band5_channels{*:array}, band5_enabled:bool, band6_channels{*:array}, band6_enabled:bool, certified:bool, code:int, dfs_ok:bool, key, name, uses}
GET /const/ap_esl_versions — listApLEslVersions
  → []{esl_version, model}
GET /const/ap_led_status — listApLedDefinition
  → []{code, description, key, name}
GET /const/app_categories — listAppCategoryDefinitions
  → []{display, filters{srx[], ssr[]}, includes[], key}
GET /const/app_subcategories — listAppSubCategoryDefinitions
  → []{display, key, traffic_type}
GET /const/applications — listApplications
  q: device_type=ap|gateway
  → []{app_id:bool, app_image_url, app_probe:bool, category, group, key, name, signature_based:bool, ssr_app_id:bool}
GET /const/countries — listCountryCodes
  q: extend:bool
  → []{alpha2, certified:bool, name, numeric:num}
GET /const/fingerprint_types — listFingerprintTypes
  → {family[], mfg[], model[], os[]}
GET /const/gateway_applications — listGatewayApplications
  → []{app_id:bool, key, name, ssr_app_id:bool}
GET /const/insight_metrics — listInsightMetrics
  → {*:{ctype[], description, example{}, intervals{*:{interval:int, max_age:int}}, keys{}, params{*:{required:bool}}, report_durations{*:{duration:int, interval:int}}, report_scopes[], scopes[], sle_baselined:bool, sle_classifiers[], type, unit, values{}}}
GET /const/languages — listSiteLanguages
  → []{display, display_native, key}
GET /const/license_types — listLicenseTypes
  → []{description, enforcement_level, entitled_licenses[], group, includes[], key, name, type}
GET /const/marvisclient_events — listMarvisClientEventsDefinitions
  → []{display, key}
GET /const/marvisclient_versions — listMarvisClientVersions
  → []{label, notes, os, url, version}
GET /const/states — listStates
  q: country_code*
  → []{iso_code, name}
GET /const/traffic_types — listTrafficTypes
  → []{display, dscp:int, failover_policy, max_jitter:int, max_latency:int, max_loss:int, name, traffic_class}
GET /const/webhook_topics — listWebhookTopics
  → []{allows_single_event_per_message:bool, for_org:bool, has_delivery_results:bool, internal:bool, key}
```

### Constants Events

```
GET /const/alarm_defs — listAlarmDefinitions
  → []{default_enabled:bool, display, example{}, fields[], group, key, marvis_suggestion_category, severity}
GET /const/client_events — listClientEventsDefinitions
  → []{description, display, example{}, group, key}
GET /const/device_events — listDeviceEventsDefinitions
  → []{description, display, example{}, group, key}
GET /const/mxedge_events — listMxEdgeEventsDefinitions
  → []{description, display, example{}, group, key}
GET /const/nac_events — listNacEventsDefinitions
  → []{ap, bssid, cert_cn, cert_expiry:int, cert_issuer, cert_san_upn[], cert_serial, cert_subject, eap_type, nas_vendor, org_id, random_mac:bool, site_id, ssid, timestamp:num, type, username, wcid}
GET /const/otherdevice_events — listOtherDeviceEventsDefinitions
  → []{description, display, example{}, group, key}
GET /const/system_events — listSystemEventsDefinitions
  → []{description, display, example{}, group, key}
```

### Constants Models

```
GET /const/default_gateway_config — getGatewayDefaultConfig
  q: model*, ha
  → {}
GET /const/device_models — listDeviceModels
  → []{alias, aoscx_device:bool, ap_type, band24{band5_channels_op, max_clients:int, max_power:int, min_power:int}, band5{max_clients:int, max_power:int, min_power:int}, band6{max_clients:int, max_power:int, min_power:int}, band_24_usages[], ce_dfs_ok:bool, cisco_pace:bool, cx_l2_only:bool, defaults{*:str}, description, disallowed_channels{*:{}}, display, evolved_os:bool, evpn_ri_type, experimental:bool, extio{*:{default_dir, input:bool, output:bool}}, fans_pluggable:bool, fcc_dfs_ok:bool, ha_node0_fpc:int, ha_node1_fpc:int, has_11ax:bool, has_bgp:bool, has_compass:bool, has_ets:bool, has_evpn:bool, has_ext_ant:bool, has_extio:bool, has_fxp0:bool, has_ha_control:bool, has_ha_data:bool, has_height:bool, has_irb:bool, has_module_port:bool, has_oob:bool, has_poe_out:bool, has_qos_dwrr:bool, has_scanning_radio:bool, has_selectable_radio:bool, has_snapshot:bool, has_usb:bool, has_vble:bool, has_vc:bool, has_wifi_band24:bool, has_wifi_band5:bool, has_wifi_band6:bool, irb_disabled_by_default:bool, max_poe_out:int, max_slots:int, max_wlans:int, model, modular:bool, no_shaping_rate:bool, number_fans:int, oc_device:bool, oob_interface, other_dfs_ok:bool, outdoor:bool, packet_action_drop_only:bool, pic{*:str}, ports{display, pci_address, speed:int}, radios{*:str}, shared_scanning_radio:bool, skus[], sub_required, t128_device:bool, type, unmanaged:bool, vble{beacon_rate:int, beams:int, power:int}}
GET /const/mxedge_models — listMxEdgeModels
  → []{custom_ports:bool, display, model, ports{*:{display, speed:int}}}
GET /const/otherdevice_models — listSupportedOtherDeviceModels
  → []{_vendor_model_id, display, model, type, vendor}
```

### Installer

```
GET /installer/orgs/{org_id}/alarmtemplates — listInstallerAlarmTemplates
  → []{id, name}
GET /installer/orgs/{org_id}/deviceprofiles — listInstallerDeviceProfiles
  q: type=ap|gateway|switch
  → []{id, name}
GET /installer/orgs/{org_id}/devices — listInstallerListOfRecentlyClaimedDevices
  q: model, site_name, site_id, limit:int, page:int
  → []{ble_stat{major:int, minors[]:int, uuid}, connected:bool, deviceprofile_name, ext_ip, height:num, ip, last_seen:num, mac, map_id, model, name, orientation:int, serial, site_name, uptime:int, vc_mac, version, x:num, y:num}
GET /installer/orgs/{org_id}/devices/{fpc0_mac}/vc — getInstallerDeviceVirtualChassis
  → {config_type, id, locating:bool, mac, members[]{backup_version, bios_version, boot_partition, cpld_version, cpu_stat{idle:num, interrupt:num, load_avg[]:num, system:num, usage:num, user:num}, errors[]{feature, minimum_version, reason, since:int, type}, fans[]{airflow, name, rpm:int, status}, fpc_idx:int, fpga_version, last_seen:num, locating:bool, mac, memory_stat{usage:num}, model, optics_cpld_version, pending_version, pics[]{index:int, model_number, port_groups[]{…}}, poe{max_power:num, power_draw:num, status}, poe_version, power_cpld_version, psus[]{name, status}, re_fpga_version, recovery_version, serial, status, temperatures[]{celsius:num, name, status}, tmc_fpga_version, type, uboot_version, uptime:int, vc_links[]{neighbor_module_idx:int, neighbor_port_id, port_id}, vc_mode, vc_role, vc_state, version}, model, num_routing_engines:int, org_id, serial, site_id, status, type, vc_mac}
GET /installer/orgs/{org_id}/rftemplates — listInstallerRfTemplatesNames
  → []{id, name}
GET /installer/orgs/{org_id}/sitegroups — listInstallerSiteGroups
  → []{id, name}
GET /installer/orgs/{org_id}/sites — listInstallerSites
  → []{address, country_code, id, latlng{lat:num, lng:num}, name, rftemplate_name, sitegroup_names[], timezone}
GET /installer/orgs/{org_id}/sites/{site_name}/maps — listInstallerMaps
  → []{created_time:num, flags{*:int}, for_site:bool, geofences[]{name, vertices[]{…}}, height:int, height_m:num, id, latlng_br{lat, lng}, latlng_tl{lat, lng}, locked:bool, mapstack_floor:int, mapstack_id, modified_time:num, name, occupancy_limit:int, org_id, orientation:int, origin_x:int, origin_y:int, ppm:num, site_id, sitesurvey_path[]{coordinate, id, name, nodes[]{…}}, thumbnail_url, type, url, view, wall_path{coordinate, nodes[]{…}}, wayfinding{micello{…}, snap_to_path:bool}, wayfinding_path{coordinate, nodes[]{…}}, width:int, width_m:num}
GET /installer/sites/{site_name}/optimize — optimizeInstallerRrm
```

### MSPs

```
GET /msps/{msp_id} — getMspDetails
  → {allow_mist:bool, created_time:num, id, logo_url, modified_time:num, name, tier, url}
GET /msps/{msp_id}/search — searchMspOrgGroup
  q: type*=orgs, q*, limit:int, start, end, duration, sort
  → {limit:int, next, page:int, results[]{id, text, type}, total:int}
```

### MSPs Admins

```
GET /msps/{msp_id}/admins — listMspAdmins
  → []{admin_id, compliance_status, email, enable_two_factor:bool, expire_time:int, first_name, hours:int, last_name, name, no_tracking:bool, oauth_google:bool, password_modified_time:num, phone, phone2, privileges[]{msp_id, msp_logo_url, msp_name, msp_url, name, org_id, org_name, orggroup_ids[], role, scope, site_id, sitegroup_ids[], views[]}, session_expiry:int, tags[], two_factor_verified:bool, via_sso:bool}
GET /msps/{msp_id}/admins/{admin_id} — getMspAdmin
  → {admin_id, compliance_status, email, enable_two_factor:bool, expire_time:int, first_name, hours:int, last_name, name, no_tracking:bool, oauth_google:bool, password_modified_time:num, phone, phone2, privileges[]{msp_id, msp_logo_url, msp_name, msp_url, name, org_id, org_name, orggroup_ids[], role, scope, site_id, sitegroup_ids[], views[]}, session_expiry:int, tags[], two_factor_verified:bool, via_sso:bool}
```

### MSPs Inventory

```
GET /msps/{msp_id}/inventory/{device_mac} — getMspInventoryByMac
  → {for_site:bool, mac, model, org_id, serial, site_id, type}
```

### MSPs Licenses

```
GET /msps/{msp_id}/licenses — listMspLicenses
  → {amendments[]{created_time:num, end_time:int, id, modified_time:num, quantity:int, start_time:int, subscription_id, type}, entitled{*:int}, fully_loaded{*:int}, licenses[]{created_time:num, end_time:int, id, modified_time:num, order_id, org_id, quantity:int, remaining_quantity:int, start_time:int, subscription_id, type}, summary{*:int}, usages{*:int}}
GET /msps/{msp_id}/stats/licenses — listMspOrgLicenses
  → {amendments[]{created_time:num, end_time:int, id, modified_time:num, quantity:int, start_time:int, subscription_id, type}, entitled{*:int}, fully_loaded{*:int}, licenses[]{created_time:num, end_time:int, id, modified_time:num, order_id, org_id, quantity:int, remaining_quantity:int, start_time:int, subscription_id, type}, summary{*:int}, usages{*:int}}
```

### MSPs Logs

```
GET /msps/{msp_id}/logs — listMspAuditLogs
  q: site_id, admin_name, message, sort=-timestamp|admin_id|site_id|timestamp, start, end, duration, limit:int, page:int
  → {end:int, limit:int, next, results[]{admin_id, admin_name, after{}, before{}, device_id, for_site:bool, id, message, org_id, site_id, src_ip, timestamp:num}, start:int, total:int}
GET /msps/{msp_id}/logs/count — countMspAuditLogs
  q: distinct=admin_id|admin_name|message|org_id, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
```

### MSPs Marvis

```
GET /msps/{msp_id}/suggestion/count — countMspsMarvisActions
  q: distinct=org_id|status, limit:int
  → {distinct, limit:int, results[]{count:int}, total:int}
```

### MSPs Org Groups

```
GET /msps/{msp_id}/orggroups — listMspOrgGroups
  → []{created_time:num, id, modified_time:num, msp_id, name, org_ids[]}
GET /msps/{msp_id}/orggroups/{orggroup_id} — getMspOrgGroup
  → {created_time:num, id, modified_time:num, msp_id, name, org_ids[]}
```

### MSPs Orgs

```
GET /msps/{msp_id}/orgs — listMspOrgs
  → []{alarmtemplate_id, allow_mist:bool, created_time:num, id, modified_time:num, msp_id, msp_logo_url, msp_name, name, orggroup_ids[], session_expiry:int}
GET /msps/{msp_id}/orgs/search — searchMspOrgs
  q: name, org_id, sub_insufficient:bool, trial_enabled:bool, usage_types:array, limit:int, sort, start, end, search_after
  → {end:num, limit:int, next, results[]{msp_id, name, num_aps:int, num_gateways:int, num_sites:int, num_switches:int, num_unassigned_aps:int, org_id, sub_ana_entitled:int, sub_ana_required:int, sub_ast_entitled:int, sub_ast_required:int, sub_eng_entitled:int, sub_eng_required:int, sub_ex12_required:int, sub_insufficient:bool, sub_man_entitled:int, sub_man_required:int, sub_me_entitled:int, sub_vna_entitled:int, sub_vna_required:int, timestamp:num, trial_enabled:bool, usage_types[]}, start:num, total:int}
GET /msps/{msp_id}/orgs/{org_id} — getMspOrg
  → {alarmtemplate_id, allow_mist:bool, created_time:num, id, modified_time:num, msp_id, msp_logo_url, msp_name, name, orggroup_ids[], session_expiry:int}
GET /msps/{msp_id}/stats/orgs — listMspOrgStats
  q: limit:int, page:int
  → []{alarmtemplate_id, allow_mist:bool, created_time:num, id, modified_time:num, msp_id, name, num_devices:int, num_devices_connected:int, num_devices_disconnected:int, num_inventory:int, num_sites:int, orggroup_ids[], session_expiry:int, sle[]{path, user_minutes{…}}}
```

### MSPs SLEs

```
GET /msps/{msp_id}/insights/{metric} — getMspSle
  q: sle, duration, interval, start, end
  → {end:int, interval:int, limit:int, results[]{}, start:int}
```

### MSPs SSO

```
GET /msps/{msp_id}/ssos — listMspSsos
  → []{created_time:num, custom_logout_url, default_role, domain, group_filter, id, idp_cert, idp_sign_algo, idp_sso_url, idp_type, ignore_unmatched_roles:bool, issuer, ldap_base_dn, ldap_bind_dn, ldap_bind_password, ldap_cacerts[], ldap_client_cert, ldap_client_key, ldap_group_attr, ldap_group_dn, ldap_resolve_groups:bool, ldap_server_hosts[], ldap_type, ldap_user_filter, member_filter, modified_time:num, msp_id, mxedge_proxy{acct_servers[]{…}, auth_servers[]{…}, mxcluster_id, operator_name, proxy_hosts[], ssids[]}, name, nameid_format, oauth_cc_client_id, oauth_cc_client_secret, oauth_discovery_url, oauth_ping_identity_region, oauth_provider_domain, oauth_ropc_client_id, oauth_ropc_client_secret, oauth_tenant_id, oauth_type, openroaming_ssids[], openroaming_wba_client_cert, openroaming_wba_client_key, org_id, role_attr_extraction, role_attr_from, scim_enabled:bool, scim_secret_token, site_id}
GET /msps/{msp_id}/ssos/{sso_id} — getMspSso
  → {created_time:num, custom_logout_url, default_role, domain, group_filter, id, idp_cert, idp_sign_algo, idp_sso_url, idp_type, ignore_unmatched_roles:bool, issuer, ldap_base_dn, ldap_bind_dn, ldap_bind_password, ldap_cacerts[], ldap_client_cert, ldap_client_key, ldap_group_attr, ldap_group_dn, ldap_resolve_groups:bool, ldap_server_hosts[], ldap_type, ldap_user_filter, member_filter, modified_time:num, msp_id, mxedge_proxy{acct_servers[]{host, port:int, secret}, auth_servers[]{host, port:int, require_message_authenticator:bool, retry:int, secret, timeout:int}, mxcluster_id, operator_name, proxy_hosts[], ssids[]}, name, nameid_format, oauth_cc_client_id, oauth_cc_client_secret, oauth_discovery_url, oauth_ping_identity_region, oauth_provider_domain, oauth_ropc_client_id, oauth_ropc_client_secret, oauth_tenant_id, oauth_type, openroaming_ssids[], openroaming_wba_client_cert, openroaming_wba_client_key, org_id, role_attr_extraction, role_attr_from, scim_enabled:bool, scim_secret_token, site_id}
GET /msps/{msp_id}/ssos/{sso_id}/failures — listMspSsoLatestFailures
  → {results[]{detail, saml_assertion_xml, timestamp:num}}
GET /msps/{msp_id}/ssos/{sso_id}/metadata — getMspSamlMetadata
  → {acs_url, entity_id, logout_url, metadata, scim_base_url}
GET /msps/{msp_id}/ssos/{sso_id}/metadata.xml — downloadMspSamlMetadata
  → str
```

### MSPs SSO Roles

```
GET /msps/{msp_id}/ssoroles — listMspSsoRoles
  → []{created_time:num, for_site:bool, id, modified_time:num, msp_id, name, org_id, privileges[]{org_id, org_name, orggroup_id, role, scope, views[]}}
```

### MSPs Tickets

```
GET /msps/{msp_id}/tickets — listMspTickets
  q: start, end, duration
  → []{case_number, comments[]{attachment_ids[], attachments[]{…}, author, comment, created_at:int}, created_at:int, id, requester, requester_email, status, subject, type, updated_at:int}
GET /msps/{msp_id}/tickets/count — countMspTickets
  q: distinct=org_id|status|type, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
```

### Orgs

```
GET /orgs/{org_id} — getOrg
  → {alarmtemplate_id, allow_mist:bool, created_time:num, id, modified_time:num, msp_id, msp_logo_url, msp_name, name, orggroup_ids[], session_expiry:int}
```

### Orgs Admins

```
GET /orgs/{org_id}/admins — listOrgAdmins
  → []{admin_id, compliance_status, email, enable_two_factor:bool, expire_time:int, first_name, hours:int, last_name, name, no_tracking:bool, oauth_google:bool, password_modified_time:num, phone, phone2, privileges[]{msp_id, msp_logo_url, msp_name, msp_url, name, org_id, org_name, orggroup_ids[], role, scope, site_id, sitegroup_ids[], views[]}, session_expiry:int, tags[], two_factor_verified:bool, via_sso:bool}
```

### Orgs Advanced Anti Malware Profiles

```
GET /orgs/{org_id}/aamwprofiles — listOrgAAMWProfiles
  → []{categories[]{category, hash_lookup_only:bool}, created_time:num, fallback_action, file_action, id, modified_time:num, name, org_id, site_id, verdict_threshold:int}
GET /orgs/{org_id}/aamwprofiles/{aamwprofile_id} — getOrgAAMWProfile
  → {categories[]{category, hash_lookup_only:bool}, created_time:num, fallback_action, file_action, id, modified_time:num, name, org_id, site_id, verdict_threshold:int}
```

### Orgs Alarm Templates

```
GET /orgs/{org_id}/alarmtemplates — listOrgAlarmTemplates
  q: limit:int, page:int
  → []{created_time:num, delivery{additional_emails[], enabled:bool, to_org_admins:bool, to_site_admins:bool}, id, modified_time:num, name, org_id, rules{*:{delivery{…}, enabled:bool}}}
GET /orgs/{org_id}/alarmtemplates/suppress — listOrgSuppressedAlarms
  q: scope=org|site
  → {results[]{duration:int, expire_time:int, scheduled_time:int, scope, site_id}}
GET /orgs/{org_id}/alarmtemplates/{alarmtemplate_id} — getOrgAlarmTemplate
  → {created_time:num, delivery{additional_emails[], enabled:bool, to_org_admins:bool, to_site_admins:bool}, id, modified_time:num, name, org_id, rules{*:{delivery{additional_emails[], enabled:bool, to_org_admins:bool, to_site_admins:bool}, enabled:bool}}}
```

### Orgs Alarms

```
GET /orgs/{org_id}/alarms/count — countOrgAlarms
  q: distinct, start, end, duration, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /orgs/{org_id}/alarms/search — searchOrgAlarms
  q: site_id, group, severity, type, ack_admin_name, acked:bool, start, end, duration, limit:int, sort, search_after
  → {component, end:int, limit:int, next, page:int, results[]{ack_admin_id, ack_admin_name, acked:bool, acked_time:int, aps[], bssids[], count:int, gateways[], group, hostnames[], id, last_seen:num, note, org_id, resolved_time:int, severity, site_id, ssids[], status, switches[], timestamp:num, type}, start:int, total:int}
```

### Orgs Antivirus Profiles

```
GET /orgs/{org_id}/avprofiles — listOrgAntivirusProfiles
  q: limit:int, page:int
  → []{created_time:num, fallback_action, id, max_filesize:int, mime_whitelist[], modified_time:num, name, org_id, protocols[], site_id, url_whitelist[]}
GET /orgs/{org_id}/avprofiles/{avprofile_id} — getOrgAntivirusProfile
  → {created_time:num, fallback_action, id, max_filesize:int, mime_whitelist[], modified_time:num, name, org_id, protocols[], site_id, url_whitelist[]}
```

### Orgs AP Templates

```
GET /orgs/{org_id}/aptemplates — listOrgAptemplates
  q: limit:int, page:int
  → []{ap_matching{enabled:bool, rules[]{…}}, created_time:num, for_site:bool, id, modified_time:num, org_id, site_id, wifi{cisco_enabled:bool, disable_11k:bool, disable_radios_when_power_constrained:bool, enable_arp_spoof:bool, enable_shared_radio_scanning:bool, enabled:bool, locate_connected:bool, locate_unconnected:bool, mesh_allow_dfs:bool, mesh_enable_crm:bool, mesh_enabled:bool, proxy_arp:bool}}
GET /orgs/{org_id}/aptemplates/{aptemplate_id} — getOrgAptemplate
  → {ap_matching{enabled:bool, rules[]{match_model, name, port_config{*:{…}}}}, created_time:num, for_site:bool, id, modified_time:num, org_id, site_id, wifi{cisco_enabled:bool, disable_11k:bool, disable_radios_when_power_constrained:bool, enable_arp_spoof:bool, enable_shared_radio_scanning:bool, enabled:bool, locate_connected:bool, locate_unconnected:bool, mesh_allow_dfs:bool, mesh_enable_crm:bool, mesh_enabled:bool, proxy_arp:bool}}
```

### Orgs API Tokens

```
GET /orgs/{org_id}/apitokens — listOrgApiTokens
  → []{created_by, created_time:num, id, key, last_used:num, name, oauth_client_id, oauth_enabled:bool, oauth_pkce_required:bool, oauth_redirect_uris[], oauth_ttl:int, org_id, privileges[]{org_id, role, scope, site_id, sitegroup_id, view, views[]}, src_ips[]}
GET /orgs/{org_id}/apitokens/{apitoken_id} — getOrgApiToken
  → {created_by, created_time:num, id, key, last_used:num, name, oauth_client_id, oauth_enabled:bool, oauth_pkce_required:bool, oauth_redirect_uris[], oauth_ttl:int, org_id, privileges[]{org_id, role, scope, site_id, sitegroup_id, view, views[]}, src_ips[]}
```

### Orgs Asset Filters

```
GET /orgs/{org_id}/assetfilters — listOrgAssetFilters
  q: limit:int, page:int
  → []{aeroscout_forwarding:bool, altbeacon_major:int, altbeacon_uuid, ap_mac, beam:int, created_time:num, disabled:bool, eddystone_uid_namespace, eddystone_url, for_site:bool, ibeacon_major:int, ibeacon_uuid, id, mfg_company_id:int, modified_time:num, mqtt_topic, name, org_id, rssi:int, service_uuid, site_id}
GET /orgs/{org_id}/assetfilters/{assetfilter_id} — getOrgAssetFilter
  → {aeroscout_forwarding:bool, altbeacon_major:int, altbeacon_uuid, ap_mac, beam:int, created_time:num, disabled:bool, eddystone_uid_namespace, eddystone_url, for_site:bool, ibeacon_major:int, ibeacon_uuid, id, mfg_company_id:int, modified_time:num, mqtt_topic, name, org_id, rssi:int, service_uuid, site_id}
```

### Orgs Assets

```
GET /orgs/{org_id}/assets — listOrgAssets
  q: limit:int, page:int
  → []{created_time:num, for_site:bool, id, mac, map_id, modified_time:num, name, org_id, site_id, tag_id}
GET /orgs/{org_id}/assets/{asset_id} — getOrgAsset
  → {created_time:num, for_site:bool, id, mac, map_id, modified_time:num, name, org_id, site_id, tag_id}
```

### Orgs Cert

```
GET /orgs/{org_id}/cert — listOrgCertificates
  → {cert, pending_cert, pending_cert_expiry:int}
GET /orgs/{org_id}/ssl_proxy_cert — getOrgSslProxyCert
  → {cert}
```

### Orgs Clients - Marvis

```
GET /orgs/{org_id}/insights/marvisclient/{marvisclient_id}/marvisclient-metrics — getOrgMarvisClientInsights
  q: duration, interval, start, end, limit:int, page:int
  → {avg_battery[]:num, avg_cellular_rssi[]:num, avg_cpu[]:num, avg_memory[]:num, avg_wifi_rssi[]:num, end:int, interval:int, limit:int, page:int, rt[], start:int}
GET /orgs/{org_id}/marvisclients/events/count — countOrgMarvisClientEvents
  q: distinct, type, device_id, wifi_mac, wifi_ip, hostname, ssid, bssid, channel, pre_bssid, pre_channel, limit:int, start, end, duration
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /orgs/{org_id}/marvisclients/events/search — searchOrgMarvisClientEvents
  q: type, device_id, wifi_mac, wifi_ip, hostname, ssid, bssid, channel, pre_bssid, pre_channel, limit:int, start, end, duration
  → {limit:int, results[]{band, bssid, channel:int, device_id, hostname, location{map_id, site_id, timestamp:int, x:num, y:num}, neighbor_ap_report[]{band, bssid, channel:int, rssi:int}, org_id, percent:int, pre_bssid, pre_channel:int, pre_rssi:int, rssi:int, ssid, timestamp:int, type, wifi_ip, wifi_mac}, total:int}
```

### Orgs Clients - NAC

```
GET /orgs/{org_id}/nac_clients/count — countOrgNacClients
  q: distinct, last_nacrule_id, nacrule_matched:bool, auth_type, last_vlan_id, last_nas_vendor, idp_id, last_ssid, last_username, site_id, last_ap, mac, last_status, type, mdm_compliance_status, mdm_provider, start, end, duration, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /orgs/{org_id}/nac_clients/events/count — countOrgNacClientEvents
  q: distinct, type, start, end, duration, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /orgs/{org_id}/nac_clients/events/search — searchOrgNacClientEvents
  q: type, nacrule_id, nacrule_matched:bool, dryrun_nacrule_id, dryrun_nacrule_matched:bool, auth_type, vlan:int, nas_vendor, bssid, idp_id, idp_role, idp_username, resp_attrs:array, ssid, username, site_id, ap, random_mac:bool, mac, usermac_label, text, nas_ip, nas_ip6, ingress_vlan, limit:int, start, end, duration, sort, search_after
  → {end:int, limit:int, next, results[]{ap, auth_type, bssid, client_type, device_mac, dryrun_nacrule_id, dryrun_nacrule_matched:bool, idp_id, idp_role[], idp_username, mac, mxedge_id, nacrule_id, nacrule_matched:bool, nas_vendor, org_id, port_id, port_type, random_mac, resp_attrs[], site_id, ssid, timestamp:num, type, usermac_label[], username, vlan, vlan_source}, start:int, total:int}
GET /orgs/{org_id}/nac_clients/search — searchOrgNacClients
  q: ap, auth_type, cert_expiry_duration, edr_managed:bool, edr_providers=crowdstrike|sentinelone, edr_status=sentinelone_healthy|sentinelone_infected|crowdstrike_low|crowdstrike_medium|crowdstrike_high|crowdstrike_critical|crowdstrike_informational, family, hostname, idp_id, mac, mdm_compliance, mdm_provider, mdm_managed:bool, mfg, model, nacrule_name, nacrule_id, nacrule_matched:bool, nas_vendor, nas_ip, nas_ip6, ingress_vlan, os, ssid, status=permitted|session_started|session_stopped|denied, text, type, usermac_label:array, username, vlan, site_id, limit:int, start, end, duration, sort, search_after
  → {end:int, limit:int, next, results[]{ap[], auth_type, cert_cn[], cert_issuer[], cert_serial[], cert_subject[], client_ip[], device_mac, edr_managed:bool, edr_providers[], edr_status[], group, idp_id, idp_role[], last_ap, last_cert_cn, last_cert_expiry:num, last_cert_issuer, last_cert_serial, last_cert_subject, last_client_ip, last_nacrule_id, last_nacrule_name, last_nas_vendor, last_port_id, last_ssid, last_status, last_username, last_vlan:int, mac, nacrule_id[], nacrule_matched:bool, nacrule_name[], nas_ip, nas_vendor[], org_id, port_id[], random_mac, resp_attrs[], site_id, ssid[], timestamp:num, type, usermac_label[], username[], vlan[]}, start:int, total:int}
```

### Orgs Clients - Wan

```
GET /orgs/{org_id}/wan_client/events/count — countOrgWanClientEvents
  q: distinct=hostname|ip|mac|mfg|type, type, start, end, duration, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /orgs/{org_id}/wan_clients/count — countOrgWanClients
  q: distinct=hostname|ip|mac|mfg|network, start, end, duration, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /orgs/{org_id}/wan_clients/events/search — searchOrgWanClientEvents
  q: type, mac, hostname, ip, mfg, nacrule_id, limit:int, start, end, duration, sort, search_after
  → {end:int, limit:int, next, results[]{When, ev_type, metadata{}, org_id, random_mac:bool, site_id, text, wcid}, start:int, total:int}
GET /orgs/{org_id}/wan_clients/search — searchOrgWanClients
  q: site_id, hostname, ip, ip_src, mac, mfg, network, limit:int, start, end, duration, sort, search_after
  → {end:int, limit:int, next, results[]{dhcp_expire_time:num, dhcp_start_time:num, hostname[], ip[], ip_src, last_hostname, last_ip, mfg, network, org_id, site_id, timestamp:num, wcid}, start:int, total:int}
```

### Orgs Clients - Wired

```
GET /orgs/{org_id}/wired_clients/count — countOrgWiredClients
  q: distinct=device_mac|mac|port_id|site_id|type|vlan, start, end, duration, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /orgs/{org_id}/wired_clients/search — searchOrgWiredClients
  q: auth_state, auth_method, source, site_id, device_mac, mac, port_id, vlan, ip, manufacture, text, nacrule_id, dhcp_hostname, dhcp_fqdn, dhcp_client_identifier, dhcp_vendor_class_identifier, dhcp_request_params, limit:int, start, end, duration, sort, search_after
  → {end:num, limit:int, next, results[]{auth_method, auth_state, device_mac[], device_mac_port[]{device_mac, ip, port_id, port_parent, start, vlan:int, when}, dhcp_client_identifier, dhcp_client_options[]{code, data}, dhcp_fqdn, dhcp_hostname, dhcp_request_params, dhcp_vendor_class_identifier, ip[], mac, org_id, port_id[], site_id, timestamp:num, vlan[]:int}, start:num, total:int}
```

### Orgs Clients - Wireless

```
GET /orgs/{org_id}/clients/count — countOrgWirelessClients
  q: distinct, mac, hostname, device, os, model, ap, vlan, ssid, ip, start, end, duration, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /orgs/{org_id}/clients/events/count — countOrgWirelessClientEvents
  q: distinct=band|channel|proto|ssid|type|wlan_id, type, reason_code:int, ssid, ap, proto=a|ac|ax|b|be|g|n, band=24|5|5-dedicated|5-selectable|6|6-dedicated|6-selectable, wlan_id, site_id, start, end, duration, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /orgs/{org_id}/clients/events/search — searchOrgWirelessClientEvents
  q: type, reason_code, ssid, ap, key_mgmt, proto, band, wlan_id, nacrule_id, start, end, duration, sort, limit:int, search_after
  → {end:int, limit:int, next, results[]{ap, band, bssid, channel:int, key_mgmt, proto, ssid, text, timestamp:num, type, type_code:int, wlan_id}, start:int, total:int}
GET /orgs/{org_id}/clients/search — searchOrgWirelessClients
  q: site_id, ap, band, device, hostname, ip, mac, model, os, psk_id, psk_name, ssid, text, username, vlan, limit:int, start, end, duration, sort, search_after
  → {end:num, limit:int, next, results[]{ap[], app_version[], band, device[], ftc:bool, hardware, hostname[], ip[], last_ap, last_device, last_firmware, last_hostname, last_ip, last_model, last_os, last_os_version, last_psk_id, last_psk_name, last_ssid, last_username, last_vlan:int, last_wlan_id, mac, mfg, model, org_id, os[], os_version[], protocol, psk_id[], psk_name[], random_mac:bool, sdk_version[], site_id, site_ids[], ssid[], timestamp:num, username[], vlan[]:int, wlan_id[]}, start:num, total:int}
GET /orgs/{org_id}/clients/sessions/count — countOrgWirelessClientsSessions
  q: distinct=ap|device|hostname|ip|model|os|ssid|vlan, ap, band=24|5|5-dedicated|5-selectable|6|6-dedicated|6-selectable, client_family, client_manufacture, client_model, client_os, ssid, wlan_id, start, end, duration, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /orgs/{org_id}/clients/sessions/search — searchOrgWirelessClientSessions
  q: ap, band, client_family, client_manufacture, client_model, client_username, client_os, ssid, wlan_id, psk_id, psk_name, limit:int, start, end, duration, sort, search_after
  → {end:num, limit:int, next, results[]{ap, band, client_manufacture, connect:int, disconnect:int, duration:num, for_site:bool, mac, org_id, site_id, ssid, tags[], timestamp:num, wlan_id}, start:num, total:int}
```

### Orgs CRL

```
GET /orgs/{org_id}/crl — getOrgCrlFile
  → str
```

### Orgs Device Profiles

```
GET /orgs/{org_id}/deviceprofiles — listOrgDeviceProfiles
  q: type=ap|gateway|switch, limit:int, page:int
  → []{acl_policies[]{actions[]{…}, disabled:bool, name, src_tags[]}, acl_tags{*:{ether_types[], gbp_tag:int, macs[], network, port_usage, radius_group, specs[]{…}, subnets[], type}}, additional_config_cmds[], aeroscout{enabled:bool, host, locate_ble:bool, locate_connected:bool, port:int}, aggregate_routes{*:{discard:bool, metric:int, preference:int}}, aggregate_routes6{*:{discard:bool, metric:int, preference:int}}, airista{enabled:bool, host, port:int}, bgp_config{*:{auth_key, bfd_minimum_interval:int, bfd_multiplier:int, disable_bfd:bool, export, export_policy, extended_v4_nexthop:bool, graceful_restart_time:int, hold_time:int, import, import_policy, local_as{…}, neighbor_as{…}, neighbors{*:{…}}, networks[], no_private_as:bool, no_readvertise_to_overlay:bool, tunnel_name, type, via, vpn_name, wan_name}}, ble_config{beacon_enabled:bool, beacon_rate:int, beacon_rate_mode, beam_disabled[]:int, custom_ble_packet_enabled:bool, custom_ble_packet_frame, custom_ble_packet_freq_msec:int, eddystone_uid_adv_power:int, eddystone_uid_beams, eddystone_uid_enabled:bool, eddystone_uid_freq_msec:int, eddystone_uid_instance, eddystone_uid_namespace, eddystone_url_adv_power:int, eddystone_url_beams, eddystone_url_enabled:bool, eddystone_url_freq_msec:int, eddystone_url_url, ibeacon_adv_power:int, ibeacon_beams, ibeacon_enabled:bool, ibeacon_freq_msec:int, ibeacon_major:int, ibeacon_minor:int, ibeacon_uuid, power:int, power_mode}, created_time:num, dhcp_snooping{all_networks:bool, enable_arp_spoof_check:bool, enable_ip_source_guard:bool, enabled:bool, networks[]}, dhcpd_config{enabled:bool}, disable_eth1:bool, disable_eth2:bool, disable_eth3:bool, disable_module:bool, dnsOverride:bool, dns_servers[], dns_suffix[], esl_config{cacert, channel:int, enabled:bool, host, port:int, type, verify_cert:bool, vlan_id:int}, evpn_config{enabled:bool, role}, extra_routes{*:{discard:bool, metric:int, next_qualified{*:{…}}, no_resolve:bool, preference:int, tag:int, via{…}}}, extra_routes6{*:{discard:bool, metric:int, next_qualified{*:{…}}, no_resolve:bool, preference:int, via{…}}}, for_site:bool, gateway_matching{enable:bool, rules[]{…}}, id, idp_profiles{*:{base_profile, created_time:num, id, modified_time:num, name, org_id, overwrites[]{…}}}, iot_config{*:{alarm_class, enabled:bool, input_src, name}}, ip_config{dns[], dns_suffix[], gateway, ip, netmask, network, type}, ip_configs{*:{ip, ip6, netmask, netmask6, secondary_ips[], type, type6}}, lacp_config{enabled:bool}, led{brightness:int, enabled:bool}, mesh{bands[], enabled:bool, group:int, role, use_wpa3_on_5:bool}, mist_nac{enabled:bool, network}, modified_time:num, mqtt_config{broker_host, broker_port:int, broker_proto, default_topic, enabled:bool, format, password, username}, name, networks{*:{gateway, gateway6, isolation:bool, isolation_vlan_id, multicast{…}, subnet, subnet6, vlan_id{…}}}, ntpOverride:bool, ntp_servers[], oob_ip_config{gateway, ip, netmask, network, node1{…}, type, use_mgmt_vrf:bool, use_mgmt_vrf_for_host_out:bool}, org_id, ospf_areas{*:{include_loopback:bool, networks{*:{…}}, type}}, other_ip_configs{*:{evpn_anycast:bool, ip, ip6, netmask, netmask6, type, type6}}, path_preferences{*:{paths[]{…}, strategy}}, poe_passthrough:bool, port_config{*:{ae_disable_lacp:bool, ae_idx:int, ae_lacp_force_up:bool, ae_lacp_passive:bool, ae_lacp_slow:bool, aggregated:bool, critical:bool, description, disable_autoneg:bool, duplex, dynamic_usage, esilag:bool, mtu:int, networks[], no_local_overwrite:bool, poe_disabled:bool, port_network, speed, usage}}, port_mirroring{*:{input_networks_ingress[], input_port_ids_egress[], input_port_ids_ingress[], output_ip_address, output_network, output_port_id}}, port_usages{*:{all_networks:bool, allow_dhcpd:bool, allow_multiple_supplicants:bool, bypass_auth_when_server_down:bool, bypass_auth_when_server_down_for_unknown_client:bool, bypass_auth_when_server_down_for_voip:bool, community_vlan_id:int, description, disable_autoneg:bool, disabled:bool, duplex, dynamic_vlan_networks[], enable_mac_auth:bool, enable_qos:bool, guest_network, inter_isolation_network_link:bool, inter_switch_link:bool, keep_session_for_idle_client:bool, mac_auth_only:bool, mac_auth_preferred:bool, mac_auth_protocol, mac_limit{…}, mcast_router_link:bool, mode, mtu{…}, networks[], no_local_port_config:bool, persist_mac:bool, poe_disabled:bool, poe_keep_state_when_reboot:bool, poe_priority, port_auth, port_network, reauth_interval{…}, reset_default_when, rules[]{…}, server_fail_network, server_fail_retry_interval:int, server_reject_network, speed, storm_control{…}, stp_disable:bool, stp_edge:bool, stp_no_root_port:bool, stp_p2p:bool, stp_required:bool, ui_evpntopo_id, use_vstp:bool, voip_network}}, pwr_config{base:int, prefer_usb_over_wifi:bool}, radio_config{allow_rrm_disable:bool, ant_gain_24:int, ant_gain_5:int, ant_gain_6:int, antenna_mode, antenna_select, band_24{…}, band_24_usage, band_5{…}, band_5_on_24_radio{…}, band_6{…}, full_automatic_rrm:bool, indoor_use:bool, rrm_managed:bool, scanning_enabled:bool}, radius_config{acct_immediate_update:bool, acct_interim_interval:int, acct_servers[]{…}, auth_server_selection, auth_servers[]{…}, auth_servers_retries:int, auth_servers_timeout:int, coa_enabled:bool, coa_port{…}, fast_dot1x_timers:bool, network, no_resolve_radius_hostname:bool, source_ip}, remote_syslog{archive{…}, cacerts[], console{…}, enabled:bool, files[]{…}, network, send_to_all_servers:bool, servers[]{…}, time_format, users[]{…}}, router_id, routing_policies{*:{terms[]{…}}}, service_policies[]{action, antivirus{…}, appqoe{…}, ewf[]{…}, idp{…}, local_routing:bool, name, path_preference, secintel{…}, servicepolicy_id, services[], skyatp{…}, ssl_proxy{…}, syslog{…}, tenants[]}, site_id, snmp_config{client_list[]{…}, contact, description, enabled:bool, engine_id, engine_id_type, location, name, network, trap_groups[]{…}, v2c_config[]{…}, v3_config{…}, views[]{…}}, stp_config{bridge_priority}, switch_config{enabled:bool, eth0{…}, eth1{…}, eth2{…}, eth3{…}, module{…}, wds{…}}, switch_mgmt{ap_affinity_threshold:int, cli_banner, cli_idle_timeout:int, config_revert_timer:int, dhcp_option_fqdn:bool, disable_oob_down_alarm:bool, enable_hw_resource_monitor:bool, fips_enabled:bool, local_accounts{*:{…}}, mxedge_proxy_host, mxedge_proxy_port{…}, protect_re{…}, radius{…}, remove_existing_configs:bool, root_password, tacacs{…}, use_mxedge_proxy:bool}, tunnel_configs{*:{auto_provision{…}, ike_lifetime:int, ike_mode, ike_proposals[]{…}, ipsec_lifetime:int, ipsec_proposals[]{…}, local_id, local_subnets[], mode, networks[], primary{…}, probe{…}, protocol, provider, psk, remote_subnets[], secondary{…}, version}}, tunnel_provider_options{jse{…}, prisma{…}, zscaler{…}}, type, uplink_port_config{dot1x:bool, keep_wlans_up_if_down:bool}, url_filtering_deny_msg, usb_config{cacert, channel:int, enabled:bool, host, port:int, type, verify_cert:bool, vlan_id:int}, use_router_id_as_source_ip:bool, uwb_config{enabled:bool, host, port:int, slot:int, type}, vars{*:str}, vrf_config{enabled:bool}, vrf_instances{*:{aggregate_routes{*:{…}}, aggregate_routes6{*:{…}}, evpn_auto_loopback_subnet, evpn_auto_loopback_subnet6, extra_routes{*:{…}}, extra_routes6{*:{…}}, multicast_config{…}, networks[]}}, vrrp_config{enabled:bool, groups{*:{…}}}, zigbee_config{allow_join, channel:int, enabled:bool, extended_pan_id, pan_id, power:int, power_mode, type, vostio_network_id}}
GET /orgs/{org_id}/deviceprofiles/{deviceprofile_id} — getOrgDeviceProfile
  → {acl_policies[]{actions[]{action, dst_tag}, disabled:bool, name, src_tags[]}, acl_tags{*:{ether_types[], gbp_tag:int, macs[], network, port_usage, radius_group, specs[]{port_range, protocol}, subnets[], type}}, additional_config_cmds[], aeroscout{enabled:bool, host, locate_ble:bool, locate_connected:bool, port:int}, aggregate_routes{*:{discard:bool, metric:int, preference:int}}, aggregate_routes6{*:{discard:bool, metric:int, preference:int}}, airista{enabled:bool, host, port:int}, bgp_config{*:{auth_key, bfd_minimum_interval:int, bfd_multiplier:int, disable_bfd:bool, export, export_policy, extended_v4_nexthop:bool, graceful_restart_time:int, hold_time:int, import, import_policy, local_as{}, neighbor_as{}, neighbors{*:{disabled:bool, export_policy, hold_time:int, import_policy, multihop_ttl:int, neighbor_as{…}, tunnel_via}}, networks[], no_private_as:bool, no_readvertise_to_overlay:bool, tunnel_name, type, via, vpn_name, wan_name}}, ble_config{beacon_enabled:bool, beacon_rate:int, beacon_rate_mode, beam_disabled[]:int, custom_ble_packet_enabled:bool, custom_ble_packet_frame, custom_ble_packet_freq_msec:int, eddystone_uid_adv_power:int, eddystone_uid_beams, eddystone_uid_enabled:bool, eddystone_uid_freq_msec:int, eddystone_uid_instance, eddystone_uid_namespace, eddystone_url_adv_power:int, eddystone_url_beams, eddystone_url_enabled:bool, eddystone_url_freq_msec:int, eddystone_url_url, ibeacon_adv_power:int, ibeacon_beams, ibeacon_enabled:bool, ibeacon_freq_msec:int, ibeacon_major:int, ibeacon_minor:int, ibeacon_uuid, power:int, power_mode}, created_time:num, dhcp_snooping{all_networks:bool, enable_arp_spoof_check:bool, enable_ip_source_guard:bool, enabled:bool, networks[]}, dhcpd_config{enabled:bool}, disable_eth1:bool, disable_eth2:bool, disable_eth3:bool, disable_module:bool, dnsOverride:bool, dns_servers[], dns_suffix[], esl_config{cacert, channel:int, enabled:bool, host, port:int, type, verify_cert:bool, vlan_id:int}, evpn_config{enabled:bool, role}, extra_routes{*:{discard:bool, metric:int, next_qualified{*:{metric:int, preference:int}}, no_resolve:bool, preference:int, tag:int, via{}}}, extra_routes6{*:{discard:bool, metric:int, next_qualified{*:{metric:int, preference:int}}, no_resolve:bool, preference:int, via{}}}, for_site:bool, gateway_matching{enable:bool, rules[]{additional_config_cmds[], ip_configs{*:{…}}, match_node, name, port_config{*:{…}}}}, id, idp_profiles{*:{base_profile, created_time:num, id, modified_time:num, name, org_id, overwrites[]{action, matching{…}, name}}}, iot_config{*:{alarm_class, enabled:bool, input_src, name}}, ip_config{dns[], dns_suffix[], gateway, ip, netmask, network, type}, ip_configs{*:{ip, ip6, netmask, netmask6, secondary_ips[], type, type6}}, lacp_config{enabled:bool}, led{brightness:int, enabled:bool}, mesh{bands[], enabled:bool, group:int, role, use_wpa3_on_5:bool}, mist_nac{enabled:bool, network}, modified_time:num, mqtt_config{broker_host, broker_port:int, broker_proto, default_topic, enabled:bool, format, password, username}, name, networks{*:{gateway, gateway6, isolation:bool, isolation_vlan_id, multicast{disable_pim{…}, enabled:bool, igmp_version}, subnet, subnet6, vlan_id{}}}, ntpOverride:bool, ntp_servers[], oob_ip_config{gateway, ip, netmask, network, node1{gateway, ip, netmask, network, type, use_mgmt_vrf:bool, use_mgmt_vrf_for_host_out:bool}, type, use_mgmt_vrf:bool, use_mgmt_vrf_for_host_out:bool}, org_id, ospf_areas{*:{include_loopback:bool, networks{*:{auth_keys{*:str}, auth_password, auth_type, bfd_minimum_interval:int, dead_interval:int, export_policy, hello_interval:int, import_policy, interface_type, metric:int, no_readvertise_to_overlay:bool, passive:bool}}, type}}, other_ip_configs{*:{evpn_anycast:bool, ip, ip6, netmask, netmask6, type, type6}}, path_preferences{*:{paths[]{cost:int, disabled:bool, gateway_ip, internet_access:bool, name, networks[], target_ips[], type, wan_name}, strategy}}, poe_passthrough:bool, port_config{*:{ae_disable_lacp:bool, ae_idx:int, ae_lacp_force_up:bool, ae_lacp_passive:bool, ae_lacp_slow:bool, aggregated:bool, critical:bool, description, disable_autoneg:bool, duplex, dynamic_usage, esilag:bool, mtu:int, networks[], no_local_overwrite:bool, poe_disabled:bool, port_network, speed, usage}}, port_mirroring{*:{input_networks_ingress[], input_port_ids_egress[], input_port_ids_ingress[], output_ip_address, output_network, output_port_id}}, port_usages{*:{all_networks:bool, allow_dhcpd:bool, allow_multiple_supplicants:bool, bypass_auth_when_server_down:bool, bypass_auth_when_server_down_for_unknown_client:bool, bypass_auth_when_server_down_for_voip:bool, community_vlan_id:int, description, disable_autoneg:bool, disabled:bool, duplex, dynamic_vlan_networks[], enable_mac_auth:bool, enable_qos:bool, guest_network, inter_isolation_network_link:bool, inter_switch_link:bool, keep_session_for_idle_client:bool, mac_auth_only:bool, mac_auth_preferred:bool, mac_auth_protocol, mac_limit{}, mcast_router_link:bool, mode, mtu{}, networks[], no_local_port_config:bool, persist_mac:bool, poe_disabled:bool, poe_keep_state_when_reboot:bool, poe_priority, port_auth, port_network, reauth_interval{}, reset_default_when, rules[]{description, equals, equals_any[], expression, src, usage}, server_fail_network, server_fail_retry_interval:int, server_reject_network, speed, storm_control{disable_port:bool, no_broadcast:bool, no_multicast:bool, no_registered_multicast:bool, no_unknown_unicast:bool, percentage:int}, stp_disable:bool, stp_edge:bool, stp_no_root_port:bool, stp_p2p:bool, stp_required:bool, ui_evpntopo_id, use_vstp:bool, voip_network}}, pwr_config{base:int, prefer_usb_over_wifi:bool}, radio_config{allow_rrm_disable:bool, ant_gain_24:int, ant_gain_5:int, ant_gain_6:int, antenna_mode, antenna_select, band_24{allow_rrm_disable:bool, ant_gain:int, antenna_mode, bandwidth:int, channel:int, channels[]:int, disabled:bool, power:int, power_max:int, power_min:int, preamble}, band_24_usage, band_5{allow_rrm_disable:bool, ant_gain:int, antenna_beam_pattern, antenna_mode, bandwidth:int, channel:int, channels[]:int, disabled:bool, power:int, power_max:int, power_min:int, preamble}, band_5_on_24_radio{allow_rrm_disable:bool, ant_gain:int, antenna_beam_pattern, antenna_mode, bandwidth:int, channel:int, channels[]:int, disabled:bool, power:int, power_max:int, power_min:int, preamble}, band_6{allow_rrm_disable:bool, ant_gain:int, antenna_beam_pattern, antenna_mode, bandwidth:int, channel:int, channels[]:int, disabled:bool, power:int, power_max:int, power_min:int, preamble, standard_power:bool}, full_automatic_rrm:bool, indoor_use:bool, rrm_managed:bool, scanning_enabled:bool}, radius_config{acct_immediate_update:bool, acct_interim_interval:int, acct_servers[]{host, keywrap_enabled:bool, keywrap_format, keywrap_kek, keywrap_mack, port{…}, secret}, auth_server_selection, auth_servers[]{host, keywrap_enabled:bool, keywrap_format, keywrap_kek, keywrap_mack, port{…}, require_message_authenticator:bool, secret}, auth_servers_retries:int, auth_servers_timeout:int, coa_enabled:bool, coa_port{}, fast_dot1x_timers:bool, network, no_resolve_radius_hostname:bool, source_ip}, remote_syslog{archive{files{…}, size}, cacerts[], console{contents[]{…}}, enabled:bool, files[]{archive{…}, contents[]{…}, enable_tls:bool, explicit_priority:bool, file, match, structured_data:bool}, network, send_to_all_servers:bool, servers[]{contents[]{…}, explicit_priority:bool, facility, host, match, port{…}, protocol, routing_instance, server_name, severity, source_address, structured_data:bool, tag}, time_format, users[]{contents[]{…}, match, user}}, router_id, routing_policies{*:{terms[]{actions{…}, matching{…}, name}}}, service_policies[]{action, antivirus{avprofile_id, enabled:bool, profile}, appqoe{enabled:bool}, ewf[]{alert_only:bool, block_message, enabled:bool, profile}, idp{alert_only:bool, enabled:bool, idpprofile_id, profile}, local_routing:bool, name, path_preference, secintel{enabled:bool, profile, secintelprofile_id}, servicepolicy_id, services[], skyatp{dns_dga_detection{…}, dns_tunnel_detection{…}, http_inspection{…}, iot_device_policy{…}}, ssl_proxy{ciphers_category, enabled:bool}, syslog{enabled:bool, server_names[]}, tenants[]}, site_id, snmp_config{client_list[]{client_list_name, clients[]}, contact, description, enabled:bool, engine_id, engine_id_type, location, name, network, trap_groups[]{categories[], group_name, targets[], version}, v2c_config[]{authorization, client_list_name, community_name, view}, v3_config{notify[]{…}, notify_filter[]{…}, target_address[]{…}, target_parameters[]{…}, usm[]{…}, vacm{…}}, views[]{include:bool, oid, view_name}}, stp_config{bridge_priority}, switch_config{enabled:bool, eth0{enable_vlan:bool, port_vlan_id{…}, vlan_ids[]:int}, eth1{enable_vlan:bool, port_vlan_id{…}, vlan_ids[]:int}, eth2{enable_vlan:bool, port_vlan_id{…}, vlan_ids[]:int}, eth3{enable_vlan:bool, port_vlan_id{…}, vlan_ids[]:int}, module{enable_vlan:bool, port_vlan_id{…}, vlan_ids[]:int}, wds{enable_vlan:bool, port_vlan_id{…}, vlan_ids[]:int}}, switch_mgmt{ap_affinity_threshold:int, cli_banner, cli_idle_timeout:int, config_revert_timer:int, dhcp_option_fqdn:bool, disable_oob_down_alarm:bool, enable_hw_resource_monitor:bool, fips_enabled:bool, local_accounts{*:{password, role}}, mxedge_proxy_host, mxedge_proxy_port{}, protect_re{allowed_services[], custom[]{…}, enabled:bool, hit_count:bool, trusted_hosts[]}, radius{auth_servers[]{…}, auth_servers_retries:int, auth_servers_timeout:int, enabled:bool, network, use_different_radius:bool}, remove_existing_configs:bool, root_password, tacacs{acct_servers[]{…}, default_role, enabled:bool, network, tacplus_servers[]{…}}, use_mxedge_proxy:bool}, tunnel_configs{*:{auto_provision{enabled:bool, latlng{…}, primary{…}, provider, region, secondary{…}, service_connection}, ike_lifetime:int, ike_mode, ike_proposals[]{auth_algo, dh_group, enc_algo}, ipsec_lifetime:int, ipsec_proposals[]{auth_algo, dh_group, enc_algo}, local_id, local_subnets[], mode, networks[], primary{hosts[], internal_ip6s[], internal_ips[], probe_hostnames[], probe_http{…}, probe_ip6s[], probe_ips[], remote_ids[], wan_names[]}, probe{interval:int, threshold:int, timeout:int, type}, protocol, provider, psk, remote_subnets[], secondary{hosts[], internal_ip6s[], internal_ips[], probe_hostnames[], probe_http{…}, probe_ip6s[], probe_ips[], remote_ids[], wan_names[]}, version}}, tunnel_provider_options{jse{num_users:int, org_name}, prisma{service_account_name}, zscaler{aup_block_internet_until_accepted:bool, aup_enabled:bool, aup_force_ssl_inspection:bool, aup_timeout_in_days:int, auth_required:bool, caution_enabled:bool, dn_bandwidth:num, idle_time_in_minutes:int, ofw_enabled:bool, sub_locations[]{…}, surrogate_IP:bool, surrogate_IP_enforced_for_known_browsers:bool, surrogate_refresh_time_in_minutes:int, up_bandwidth:num, xff_forward_enabled:bool}}, type, uplink_port_config{dot1x:bool, keep_wlans_up_if_down:bool}, url_filtering_deny_msg, usb_config{cacert, channel:int, enabled:bool, host, port:int, type, verify_cert:bool, vlan_id:int}, use_router_id_as_source_ip:bool, uwb_config{enabled:bool, host, port:int, slot:int, type}, vars{*:str}, vrf_config{enabled:bool}, vrf_instances{*:{aggregate_routes{*:{discard:bool, metric:int, preference:int}}, aggregate_routes6{*:{discard:bool, metric:int, preference:int}}, evpn_auto_loopback_subnet, evpn_auto_loopback_subnet6, extra_routes{*:{via}}, extra_routes6{*:{via}}, multicast_config{anycast_rp:bool, peg_enabled:bool, rp_ip, rp_mac, sbd_subnet, sbd_vlan_id:int, sbd_wan_rpf:bool}, networks[]}}, vrrp_config{enabled:bool, groups{*:{preempt:bool, priority:int}}}, zigbee_config{allow_join, channel:int, enabled:bool, extended_pan_id, pan_id, power:int, power_mode, type, vostio_network_id}}
```

### Orgs Devices

```
GET /orgs/{org_id}/devices — listOrgDevices
  → {results[]{mac, name}}
GET /orgs/{org_id}/devices/count — countOrgDevices
  q: distinct, hostname, site_id, model, managed, mac, version, ip, mxtunnel_status=down|up, mxedge_id, lldp_system_name, lldp_system_desc, lldp_port_id, lldp_mgmt_addr, type=ap|gateway|switch, start, end, duration, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /orgs/{org_id}/devices/events/count — countOrgDeviceEvents
  q: distinct=ap|apfw|model|org_id|site_id|text|timestamp|type, site_id, ap, apfw, model, text, type, includes, start, end, duration, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /orgs/{org_id}/devices/events/search — searchOrgDeviceEvents
  q: mac, model, device_type, text, type, last_by, includes, limit:int, start, end, duration, sort, search_after
  → {end:int, limit:int, next, results[]{ap, ap_name, apfw, audit_id, bandwidth:int, channel:int, chassis_mac, count:int, device_name, device_type, ev_type, ext_ip, job_id, mac, model, node, org_id, port_id, power:int, pre_bandwidth:int, pre_channel:int, pre_power:int, pre_usage:int, reason, site_id, site_name, status, template_id, text, timestamp:num, tunnel_name, type, usage:int, version}, start:int, total:int}
GET /orgs/{org_id}/devices/last_config/count — countOrgDeviceLastConfigs
  q: type=ap|gateway|switch, distinct=mac|name|site_id|version, start, end, duration, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /orgs/{org_id}/devices/last_config/search — searchOrgDeviceLastConfigs
  q: device_type=ap|gateway|switch|mxedge, mac, name, version, cert_expiry_duration, ssids, ssids_6, ssids_5, ssids_24, channel_5:int, channel_6:int, channel_24:int, radio_macs, secpolicy_violated:bool, wlan_ids, errors, uses_mxtunnel:bool, evpntopo_id, evpntopo_role, evpntopo_type, evpntopo_as:int, networks, vrfs, services, lan_networks, servicepolicies, securityzones, zones, zonepolicies, idpprofiles, start, end, limit:int, duration, sort, search_after
  → {end:int, limit:int, next, results[]{channel_24:int, channel_5:int, radio_macs[], radios[]{band, channel:int}, secpolicy_violated:bool, ssids[], ssids_24[], ssids_5[], timestamp:num, version, wlans[]{auth, bands[], id, ssid, vlan_ids[]}}, start:int, total:int}
GET /orgs/{org_id}/devices/radio_macs — listOrgApsMacs
  q: limit:int, page:int
  → []{mac, radio_macs[]}
GET /orgs/{org_id}/devices/search — searchOrgDevices
  q: band_24_channel:int, band_5_channel:int, band_6_channel:int, band_24_bandwidth:int, band_5_bandwidth:int, band_6_bandwidth:int, band_24_power:int, band_5_power:int, band_6_power:int, clustered:bool, eth0_port_speed:int, evpntopo_id, ext_ip, hostname, ip, last_config_status, last_hostname, lldp_mgmt_addr, lldp_port_id, lldp_system_desc, lldp_system_name, mac, model, mxedge_id, mxedge_ids, mxtunnel_status=down|up, node=node0|node1, node0_mac, node1_mac, power_constrained:bool, radius_stats, site_id, stats:bool, t128agent_version, type=ap|gateway|switch, version, limit:int, start, end, duration, sort, search_after
  → {end:int, limit:int, next, results[]{band_24_bandwidth, band_24_channel:int, band_24_power:int, band_5_bandwidth, band_5_channel:int, band_5_power:int, band_6_bandwidth, band_6_channel:int, band_6_power:int, clustered:bool, eth0_port_speed:int, evpn_missing_links:bool, evpntopo_id, ext_ip, hostname[], inactive_wired_vlans[]:int, ip, last_config_status, last_hostname, last_trouble_code, last_trouble_timestamp:int, lldp_mgmt_addr, lldp_port_desc, lldp_port_id, lldp_power_allocated:int, lldp_power_draw:int, lldp_system_desc, lldp_system_name, mac, managed:bool, mist_configured:bool, model, mxedge_id, mxedge_ids, mxtunnel_status, node, node0_mac, node1_mac, num_members:int, org_id, power_constrained:bool, power_opmode, radius_stats{*:{auth_accepts:int, auth_rejects:int, auth_server_status, auth_timeouts:int}}, role, site_id, sku, t128agent_version, time_drifted:bool, timestamp:num, type, uptime:int, version, wlans[]{id, ssid}}, start:int, total:int}
GET /orgs/{org_id}/devices/summary — listOrgDevicesSummary
  → {num_aps:int, num_gateways:int, num_mxedges:int, num_switches:int, num_unassigned_aps:int, num_unassigned_gateways:int, num_unassigned_switches:int}
GET /orgs/{org_id}/ocdevices/outbound_ssh_cmd — getOrgJuniperDevicesCommand
  q: site_id
  → {cmd}
```

### Orgs Devices - AOSCX

```
GET /orgs/{org_id}/aoscx/register_cmd — getOrgAoscxRegisterCmd
  → {cli_commands}
```

### Orgs Devices - EdgeConnect

```
GET /orgs/{org_id}/edgeconnect/register_cmd — getOrgEdgeconnectRegisterCmd
  → {registration_code}
```

### Orgs Devices - Others

```
GET /orgs/{org_id}/otherdevices — listOrgOtherDevices
  q: vendor, mac, serial, model, name, limit:int, page:int
  → []{created_time:num, device_mac, id, mac, model, modified_time:num, name, org_id, serial, site_id, state, vendor, vendor_api_id}
GET /orgs/{org_id}/otherdevices/events/count — countOrgOtherDeviceEvents
  q: distinct=mac|site_id|type|vendor, type, start, end, duration, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /orgs/{org_id}/otherdevices/events/search — searchOrgOtherDeviceEvents
  q: site_id, mac, device_mac, model, vendor, type, limit:int, start, end, duration, sort, search_after
  → {end:int, limit:int, next, results[]{device_mac, mac, org_id, site_id, text, timestamp:num, type, vendor}, start:int, total:int}
GET /orgs/{org_id}/otherdevices/{device_mac} — getOrgOtherDevice
  → {created_time:num, device_mac, id, mac, model, modified_time:num, name, org_id, serial, site_id, state, vendor, vendor_api_id}
```

### Orgs Devices - SSR

```
GET /orgs/{org_id}/128routers/register_cmd — getOrg128TRegistrationCommands
  q: ttl:int, asset_ids:array
  → {conductor_cmd, registration_code, router_shell_cmd}
GET /orgs/{org_id}/ssr/register_cmd — getOrgSsrRegistrationCommands
  q: ttl:int, asset_ids:array
  → {conductor_cmd, registration_code, router_shell_cmd}
```

### Orgs Events

```
GET /orgs/{org_id}/events/search — searchOrgEvents
  q: type, limit:int, start, end, duration, sort, search_after
  → {end:int, limit:int, next, results[]{org_id, text, timestamp:num, type}, start:int, total:int}
GET /orgs/{org_id}/events/system/count — countOrgSystemEvents
  q: distinct, limit:int, start, end, duration
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /orgs/{org_id}/events/system/search — searchOrgSystemEvents
  q: limit:int, start, end, duration, sort, search_after
  → {end:int, limit:int, next, results[]{change_cat, metadata, org_id, scope, site_id, timestamp:num, type}, start:int, total:int}
```

### Orgs EVPN Topologies

```
GET /orgs/{org_id}/evpn_topologies — listOrgEvpnTopologies
  q: for_site=any|false|true, limit:int, page:int
  → []{created_time:num, evpn_options{auto_loopback_subnet, auto_loopback_subnet6, auto_router_id_subnet, auto_router_id_subnet6, core_as_border:bool, enable_inband_mgmt:bool, enable_inband_ztp:bool, overlay{…}, per_vlan_vga_v4_mac:bool, per_vlan_vga_v6_mac:bool, routed_at, underlay{…}, vs_instances{*:{…}}}, for_site:bool, id, modified_time:num, name, org_id, overwrite:bool, pod_names{*:str}, site_id}
GET /orgs/{org_id}/evpn_topologies/{evpn_topology_id} — getOrgEvpnTopology
  → {created_time:num, evpn_options{auto_loopback_subnet, auto_loopback_subnet6, auto_router_id_subnet, auto_router_id_subnet6, core_as_border:bool, enable_inband_mgmt:bool, enable_inband_ztp:bool, overlay{as:int}, per_vlan_vga_v4_mac:bool, per_vlan_vga_v6_mac:bool, routed_at, underlay{as_base:int, routed_id_prefix, subnet, use_ipv6:bool}, vs_instances{*:{networks[]}}}, id, modified_time:num, name, org_id, overwrite:bool, pod_names{*:str}, site_id, switch_configs{*:{dhcpd_config{enabled:bool}, networks{*:{gateway, gateway6, isolation:bool, isolation_vlan_id, multicast{…}, subnet, subnet6, vlan_id{…}}}, other_ip_configs{*:{evpn_anycast:bool, ip, ip6, netmask, netmask6, type, type6}}, port_config{*:{ae_disable_lacp:bool, ae_idx:int, ae_lacp_force_up:bool, ae_lacp_passive:bool, ae_lacp_slow:bool, aggregated:bool, critical:bool, description, disable_autoneg:bool, duplex, dynamic_usage, esilag:bool, mtu:int, networks[], no_local_overwrite:bool, poe_disabled:bool, port_network, speed, usage}}, port_usages{*:{all_networks:bool, allow_dhcpd:bool, allow_multiple_supplicants:bool, bypass_auth_when_server_down:bool, bypass_auth_when_server_down_for_unknown_client:bool, bypass_auth_when_server_down_for_voip:bool, community_vlan_id:int, description, disable_autoneg:bool, disabled:bool, duplex, dynamic_vlan_networks[], enable_mac_auth:bool, enable_qos:bool, guest_network, inter_isolation_network_link:bool, inter_switch_link:bool, keep_session_for_idle_client:bool, mac_auth_only:bool, mac_auth_preferred:bool, mac_auth_protocol, mac_limit{…}, mcast_router_link:bool, mode, mtu{…}, networks[], no_local_port_config:bool, persist_mac:bool, poe_disabled:bool, poe_keep_state_when_reboot:bool, poe_priority, port_auth, port_network, reauth_interval{…}, reset_default_when, rules[]{…}, server_fail_network, server_fail_retry_interval:int, server_reject_network, speed, storm_control{…}, stp_disable:bool, stp_edge:bool, stp_no_root_port:bool, stp_p2p:bool, stp_required:bool, ui_evpntopo_id, use_vstp:bool, voip_network}}, router_id, vrf_config{enabled:bool}}}, switches[]{config{dhcpd_config{…}, networks{*:{…}}, other_ip_configs{*:{…}}, port_config{*:{…}}, port_usages{*:{…}}, router_id, vrf_config{…}}, deviceprofile_id, downlink_ips[], downlinks[], esilaglinks[], evpn_id:int, mac, model, pod:int, pods[]:int, role, router_id, site_id, suggested_downlinks[], suggested_esilaglinks[], suggested_uplinks[], uplinks[]}}
```

### Orgs Gateway Templates

```
GET /orgs/{org_id}/gatewaytemplates — listOrgGatewayTemplates
  q: limit:int, page:int
  → []{additional_config_cmds[], bgp_config{*:{auth_key, bfd_minimum_interval:int, bfd_multiplier:int, disable_bfd:bool, export, export_policy, extended_v4_nexthop:bool, graceful_restart_time:int, hold_time:int, import, import_policy, local_as{…}, neighbor_as{…}, neighbors{*:{…}}, networks[], no_private_as:bool, no_readvertise_to_overlay:bool, tunnel_name, type, via, vpn_name, wan_name}}, created_time:num, dhcpd_config{enabled:bool}, dnsOverride:bool, dns_servers[], dns_suffix[], enable_zone_based_policies:bool, extra_routes{*:{via}}, extra_routes6{*:{via}}, gateway_matching{enable:bool, rules[]{…}}, gateway_mgmt{admin_sshkeys[], app_probing{…}, app_usage:bool, auto_signature_update{…}, config_revert_timer:int, disable_console:bool, disable_idp_pcap:bool, disable_oob:bool, disable_usb:bool, fips_enabled:bool, probe_hosts[], probe_hostsv6[], protect_re{…}, root_password, security_log_source_address, security_log_source_interface}, id, idp_profiles{*:{base_profile, created_time:num, id, modified_time:num, name, org_id, overwrites[]{…}}}, ip_configs{*:{ip, ip6, netmask, netmask6, secondary_ips[], type, type6}}, mnha_config{enabled:bool, icl{…}, node_macs[], redundancy_groups{*:{…}}}, modified_time:num, name, networks[]{created_time:num, disallow_mist_services:bool, gateway, gateway6, id, internal_access{…}, internet_access{…}, isolation:bool, modified_time:num, multicast{…}, name, org_id, routed_for_networks[], subnet, subnet6, tenants{*:{…}}, vlan_id{…}, vpn_access{*:{…}}, zone_id}, ntpOverride:bool, ntp_servers[], oob_ip_config{gateway, ip, netmask, node1{…}, type, use_mgmt_vrf:bool, use_mgmt_vrf_for_host_out:bool, vlan_id{…}}, org_id, path_preferences{*:{paths[]{…}, strategy}}, port_config{*:{ae_disable_lacp:bool, ae_idx, ae_lacp_force_up:bool, aggregated:bool, critical:bool, description, disable_autoneg:bool, disabled:bool, dsl_type, dsl_vci:int, dsl_vpi:int, duplex, ip_config{…}, lte_apn, lte_auth, lte_backup:bool, lte_password, lte_username, mtu:int, name, networks[], outer_vlan_id:int, poe_disabled:bool, poe_keep_state_when_reboot:bool, port_network, preserve_dscp:bool, redundant:bool, redundant_group:int, reth_idx{…}, reth_node, reth_nodes[], speed, ssr_no_virtual_mac:bool, svr_port_range, traffic_shaping{…}, usage, vlan_id{…}, vpn_paths{*:{…}}, wan_arp_policer, wan_ext_ip, wan_ext_ip6, wan_extra_routes{*:{…}}, wan_extra_routes6{*:{…}}, wan_networks[], wan_probe_override{…}, wan_source_nat{…}, wan_speedtest_mode, wan_type}}, router_id, routing_policies{*:{terms[]{…}}}, service_policies[]{action, antivirus{…}, appqoe{…}, ewf[]{…}, idp{…}, local_routing:bool, name, path_preference, secintel{…}, servicepolicy_id, services[], skyatp{…}, ssl_proxy{…}, syslog{…}, tenants[]}, snmp_config{client_list[]{…}, contact, description, enabled:bool, engine_id, engine_id_type, location, name, network, trap_groups[]{…}, v2c_config[]{…}, v3_config{…}, views[]{…}}, tunnel_configs{*:{auto_provision{…}, ike_lifetime:int, ike_mode, ike_proposals[]{…}, ipsec_lifetime:int, ipsec_proposals[]{…}, local_id, local_subnets[], mode, networks[], primary{…}, probe{…}, protocol, provider, psk, remote_subnets[], secondary{…}, version}}, tunnel_provider_options{jse{…}, prisma{…}, zscaler{…}}, type, url_filtering_deny_msg, vrf_config{enabled:bool}, vrf_instances{*:{networks[]}}}
GET /orgs/{org_id}/gatewaytemplates/{gatewaytemplate_id} — getOrgGatewayTemplate
  → {additional_config_cmds[], bgp_config{*:{auth_key, bfd_minimum_interval:int, bfd_multiplier:int, disable_bfd:bool, export, export_policy, extended_v4_nexthop:bool, graceful_restart_time:int, hold_time:int, import, import_policy, local_as{}, neighbor_as{}, neighbors{*:{disabled:bool, export_policy, hold_time:int, import_policy, multihop_ttl:int, neighbor_as{…}, tunnel_via}}, networks[], no_private_as:bool, no_readvertise_to_overlay:bool, tunnel_name, type, via, vpn_name, wan_name}}, created_time:num, dhcpd_config{enabled:bool}, dnsOverride:bool, dns_servers[], dns_suffix[], enable_zone_based_policies:bool, extra_routes{*:{via}}, extra_routes6{*:{via}}, gateway_matching{enable:bool, rules[]{additional_config_cmds[], ip_configs{*:{…}}, match_node, name, port_config{*:{…}}}}, gateway_mgmt{admin_sshkeys[], app_probing{apps[], custom_apps[]{…}, enabled:bool}, app_usage:bool, auto_signature_update{day_of_week, enable:bool, time_of_day}, config_revert_timer:int, disable_console:bool, disable_idp_pcap:bool, disable_oob:bool, disable_usb:bool, fips_enabled:bool, probe_hosts[], probe_hostsv6[], protect_re{allowed_services[], custom[]{…}, enabled:bool, hit_count:bool, trusted_hosts[]}, root_password, security_log_source_address, security_log_source_interface}, id, idp_profiles{*:{base_profile, created_time:num, id, modified_time:num, name, org_id, overwrites[]{action, matching{…}, name}}}, ip_configs{*:{ip, ip6, netmask, netmask6, secondary_ips[], type, type6}}, mnha_config{enabled:bool, icl{back_to_back:bool, encrypted:bool}, node_macs[], redundancy_groups{*:{primary_node, probe_host}}}, modified_time:num, name, networks[]{created_time:num, disallow_mist_services:bool, gateway, gateway6, id, internal_access{enabled:bool}, internet_access{create_simple_service_policy:bool, destination_nat{*:{…}}, enabled:bool, restricted:bool, static_nat{*:{…}}}, isolation:bool, modified_time:num, multicast{disable_igmp:bool, enabled:bool, groups{*:{…}}}, name, org_id, routed_for_networks[], subnet, subnet6, tenants{*:{addresses[]}}, vlan_id{}, vpn_access{*:{advertised_subnet, allow_ping:bool, destination_nat{*:{…}}, nat_pool, no_readvertise_to_lan_bgp:bool, no_readvertise_to_lan_ospf:bool, no_readvertise_to_overlay:bool, other_vrfs[], routed:bool, source_nat{…}, static_nat{*:{…}}, summarized_subnet, summarized_subnet_to_lan_bgp, summarized_subnet_to_lan_ospf}}, zone_id}, ntpOverride:bool, ntp_servers[], oob_ip_config{gateway, ip, netmask, node1{gateway, ip, netmask, type, use_mgmt_vrf:bool, use_mgmt_vrf_for_host_out:bool, vlan_id{…}}, type, use_mgmt_vrf:bool, use_mgmt_vrf_for_host_out:bool, vlan_id{}}, org_id, path_preferences{*:{paths[]{cost:int, disabled:bool, gateway_ip, internet_access:bool, name, networks[], target_ips[], type, wan_name}, strategy}}, port_config{*:{ae_disable_lacp:bool, ae_idx, ae_lacp_force_up:bool, aggregated:bool, critical:bool, description, disable_autoneg:bool, disabled:bool, dsl_type, dsl_vci:int, dsl_vpi:int, duplex, ip_config{dns[], dns_suffix[], gateway, gateway6, ip, ip6, mnha_vip, netmask, netmask6, network, poser_password, pppoe_auth, pppoe_username, type, type6}, lte_apn, lte_auth, lte_backup:bool, lte_password, lte_username, mtu:int, name, networks[], outer_vlan_id:int, poe_disabled:bool, poe_keep_state_when_reboot:bool, port_network, preserve_dscp:bool, redundant:bool, redundant_group:int, reth_idx{}, reth_node, reth_nodes[], speed, ssr_no_virtual_mac:bool, svr_port_range, traffic_shaping{class_percentages[]:int, enabled:bool, max_tx_kbps:int}, usage, vlan_id{}, vpn_paths{*:{bfd_profile, bfd_use_tunnel_mode:bool, preference:int, role, traffic_shaping{…}}}, wan_arp_policer, wan_ext_ip, wan_ext_ip6, wan_extra_routes{*:{via}}, wan_extra_routes6{*:{via}}, wan_networks[], wan_probe_override{hostnames[], http{…}, ip6s[], ips[], probe_profile}, wan_source_nat{disabled:bool, nat6_pool, nat_pool}, wan_speedtest_mode, wan_type}}, router_id, routing_policies{*:{terms[]{actions{…}, matching{…}}}}, service_policies[]{action, antivirus{avprofile_id, enabled:bool, profile}, appqoe{enabled:bool}, ewf[]{alert_only:bool, block_message, enabled:bool, profile}, idp{alert_only:bool, enabled:bool, idpprofile_id, profile}, local_routing:bool, name, path_preference, secintel{enabled:bool, profile, secintelprofile_id}, servicepolicy_id, services[], skyatp{dns_dga_detection{…}, dns_tunnel_detection{…}, http_inspection{…}, iot_device_policy{…}}, ssl_proxy{ciphers_category, enabled:bool}, syslog{enabled:bool, server_names[]}, tenants[]}, snmp_config{client_list[]{client_list_name, clients[]}, contact, description, enabled:bool, engine_id, engine_id_type, location, name, network, trap_groups[]{categories[], group_name, targets[], version}, v2c_config[]{authorization, client_list_name, community_name, view}, v3_config{notify[]{…}, notify_filter[]{…}, target_address[]{…}, target_parameters[]{…}, usm[]{…}, vacm{…}}, views[]{include:bool, oid, view_name}}, tunnel_configs{*:{auto_provision{enabled:bool, latlng{…}, primary{…}, provider, region, secondary{…}, service_connection}, ike_lifetime:int, ike_mode, ike_proposals[]{auth_algo, dh_group, enc_algo}, ipsec_lifetime:int, ipsec_proposals[]{auth_algo, dh_group, enc_algo}, local_id, local_subnets[], mode, networks[], primary{hosts[], internal_ip6s[], internal_ips[], probe_hostnames[], probe_http{…}, probe_ip6s[], probe_ips[], remote_ids[], wan_names[]}, probe{interval:int, threshold:int, timeout:int, type}, protocol, provider, psk, remote_subnets[], secondary{hosts[], internal_ip6s[], internal_ips[], probe_hostnames[], probe_http{…}, probe_ip6s[], probe_ips[], remote_ids[], wan_names[]}, version}}, tunnel_provider_options{jse{num_users:int, org_name}, prisma{service_account_name}, zscaler{aup_block_internet_until_accepted:bool, aup_enabled:bool, aup_force_ssl_inspection:bool, aup_timeout_in_days:int, auth_required:bool, caution_enabled:bool, dn_bandwidth:num, idle_time_in_minutes:int, ofw_enabled:bool, sub_locations[]{…}, surrogate_IP:bool, surrogate_IP_enforced_for_known_browsers:bool, surrogate_refresh_time_in_minutes:int, up_bandwidth:num, xff_forward_enabled:bool}}, type, url_filtering_deny_msg, vrf_config{enabled:bool}, vrf_instances{*:{networks[]}}}
```

### Orgs Guests

```
GET /orgs/{org_id}/guests — listOrgGuestAuthorizations
  → []{access_code_email, ap_mac, auth_method, authorized:bool, authorized_expiring_time:num, authorized_time:num, company, email, field1, field2, field3, field4, mac, minutes:int, name, random_mac:bool, ssid, wlan_id}
GET /orgs/{org_id}/guests/count — countOrgGuestAuthorizations
  q: distinct=auth_method|company|ssid, start, end, duration, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /orgs/{org_id}/guests/search — searchOrgGuestAuthorization
  q: wlan_id, auth_method, ssid, limit:int, start, end, duration, sort
  → {end:int, limit:int, next, results[]{access_code_email, ap_mac, auth_method, authorized:bool, authorized_expiring_time:num, authorized_time:num, company, email, field1, field2, field3, field4, mac, minutes:int, name, random_mac:bool, ssid, wlan_id}, start:int, total:int}
GET /orgs/{org_id}/guests/{guest_mac} — getOrgGuestAuthorization
  → {access_code_email, ap_mac, auth_method, authorized:bool, authorized_expiring_time:num, authorized_time:num, company, email, field1, field2, field3, field4, mac, minutes:int, name, random_mac:bool, ssid, wlan_id}
```

### Orgs IDP Profiles

```
GET /orgs/{org_id}/idpprofiles — listOrgIdpProfiles
  q: limit:int, page:int
  → []{base_profile, created_time:num, id, modified_time:num, name, org_id, overwrites[]{action, matching{…}, name}}
GET /orgs/{org_id}/idpprofiles/{idpprofile_id} — getOrgIdpProfile
  → {base_profile, created_time:num, id, modified_time:num, name, org_id, overwrites[]{action, matching{attack_name[], dst_subnet[], severity[]}, name}}
```

### Orgs Integration Cradlepoint

```
GET /orgs/{org_id}/setting/cradlepoint/setup — testOrgCradlepointConnection
  → {alert_config_id, cp_api_id, cp_api_key, destination_config_id, ecm_api_id, ecm_api_key, enable_lldp:bool, error, last_status, shared_secret}
```

### Orgs Integration JSE

```
GET /orgs/{org_id}/setting/jse/info — getOrgJseInfo
  → {cloud_name, org_names[], username}
GET /orgs/{org_id}/setting/jse/setup — getOrgJseIntegration
  → {cloud_name, org_names[], username}
```

### Orgs Integration SkyATP

```
GET /orgs/{org_id}/setting/skyatp/setup — getOrgSkyAtpIntegration
  → {secintel{third_party_threat_feeds[]}, secintel_allowlist_url, secintel_blocklist_url}
```

### Orgs Integration Zscaler

```
GET /orgs/{org_id}/setting/zscaler/setup — getOrgZscalerIntegration
  → {cloud_name, partner_key, username}
```

### Orgs Inventory

```
GET /orgs/{org_id}/inventory — getOrgInventory
  q: serial, model, type, mac, site_id, vc_mac, unassigned:bool, modified_after:int, disconnected_before:int, limit:int, page:int
  → []{adopted:bool, chassis_mac, chassis_serial, connected:bool, created_time:num, deviceprofile_id, hostname, hw_rev, id, jsi:bool, last_disconnected:int, mac, magic, model, modified_time:num, name, org_id, serial, site_id, sku, type, vc_mac}
GET /orgs/{org_id}/inventory/count — countOrgInventory
  q: distinct=model|status|site_id|sku|version, type=ap|gateway|switch, site_id, model, version, status=connected|disconnected, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /orgs/{org_id}/inventory/search — searchOrgInventory
  q: type=ap|gateway|switch, mac, vc_mac, master_mac, model, name, site_id, serial, magic, sku, version, status, text, modified_after:int, disconnected_before:int, limit:int, sort, search_after
  → {end:num, limit:int, next, results[]{last_disconnected:num, last_name_change:num, mac, magic, master:bool, members[]{mac, model, serial}, model, name, org_id, serial, site_id, sku, status, timestamp:num, type, vc_mac, version}, start:num, total:int}
```

### Orgs JSI

```
GET /orgs/{org_id}/jsi/devices — listOrgJsiDevices
  q: limit:int, page:int, model, serial, mac
  → []{ext_ip, last_seen:num, mac, model, serial}
GET /orgs/{org_id}/jsi/devices/outbound_ssh_cmd — adoptOrgJsiDevice
  → {cmd}
GET /orgs/{org_id}/jsi/inventory — listOrgJsiPastPurchases
  q: limit:int, page:int, model, serial
  → []{availability, claimed:bool, contract_end_date, contract_id, contract_reseller, contract_sku, contract_start_date, contract_type, current_contract_flag, device_name, distributor, end_of_sale_time:int, end_of_service_time:int, eol_psn, eos_time:int, has_support:bool, ia_address, ia_country, ia_region, ia_zip_postal, master:bool, model, org_id, serial, service_contract_no, service_contract_type, service_decline_flag, service_eligible, ship_date_calc, sku, status, suggested_version, support_contract_status, type, version, version_description, version_eos_time:int, version_time:int, warranty, warranty_end, warranty_start, warranty_time:int, warranty_type}
GET /orgs/{org_id}/jsi/inventory/count — countOrgJsiAssetsAndContracts
  q: distinct, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /orgs/{org_id}/jsi/inventory/search — searchOrgJsiAssetsAndContracts
  q: claimed:bool, model, serial, sku, status=all|connected|disconnected, warranty_type, end_of_sale_after, end_of_sale_before, eos_after, eos_before, version_eos_after, version_eos_before, contract_end_before, contract_end_after, contract_type, contract_sku, end_of_service_time, support_contract_status=Active|Declined|EOL|Service Available, has_support:bool, sirt_id, pbn_id, text, limit:int, sort, search_after
  → {end:int, limit:int, next, results[]{availability, claimed:bool, contract_end_date, contract_id, contract_reseller, contract_sku, contract_start_date, contract_type, current_contract_flag, device_name, distributor, end_of_sale_time:int, end_of_service_time:int, eol_psn, eos_time:int, has_support:bool, ia_address, ia_country, ia_region, ia_zip_postal, master:bool, model, org_id, serial, service_contract_no, service_contract_type, service_decline_flag, service_eligible, ship_date_calc, sku, status, suggested_version, support_contract_status, type, version, version_description, version_eos_time:int, version_time:int, warranty, warranty_end, warranty_start, warranty_time:int, warranty_type}, start:int, total:int}
GET /orgs/{org_id}/jsi/pbn/count — countOrgJsiPbn
  q: distinct*=versions|models|customer_risk|bug_type, limit:int, start, end
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /orgs/{org_id}/jsi/pbn/search — searchOrgJsiPbn
  q: versions, models, customer_risk, id, bug_type=Day-1|Regression, text, limit:int, page:int, sort, search_after, start, end
  → {end:int, limit:int, next, results[]{bug_type, customer_risk, fixed_in, id, introduced_in, models[], product_family[], release_notes, restoration, title, updated_date:int, versions[], workaround, workaround_provided}, start:int, total:int}
GET /orgs/{org_id}/jsi/sirt/count — countOrgJsiSirt
  q: distinct*=versions|models|severity|jsa_updated_date, limit:int, start, end
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /orgs/{org_id}/jsi/sirt/search — searchOrgJsiSirt
  q: severity=Critical|High|Low|Medium, id, updated_after, updated_before, published_after, published_before, models, versions, text, limit:int, page:int, sort, search_after, start, end
  → {end:int, limit:int, next, results[]{cvss_score:num, id, models[], problem, published_date:int, release_notes, severity, solution, title, updated_date:int, versions[], workaround}, start:int, total:int}
```

### Orgs Licenses

```
GET /orgs/{org_id}/claim/status — GetOrgLicenseAsyncClaimStatus
  q: detail:bool
  → {completed[], details[]{mac, status, timestamp:num}, failed:int, incompleted[], processed:int, scheduled_at:int, status, succeed:int, timestamp:num, total:int}
GET /orgs/{org_id}/claims — listOrgAsyncClaims
  q: detail:bool
  → {claims[]{claim_id, completed[], details[]{mac, status, timestamp:num}, failed:int, incompleted[], org_id, processed:int, scheduled_at:int, status, succeed:int, timestamp:num, total:int}}
GET /orgs/{org_id}/claims/{claim_id} — getOrgAsyncClaimStatus
  q: detail:bool
  → {claim_id, completed[], details[]{mac, status, timestamp:num}, failed:int, incompleted[], org_id, processed:int, scheduled_at:int, status, succeed:int, timestamp:num, total:int}
GET /orgs/{org_id}/licenses — getOrgLicensesSummary
  → {amendments[]{created_time:num, end_time:int, id, modified_time:num, quantity:int, start_time:int, subscription_id, type}, entitled{*:int}, fully_loaded{*:int}, licenses[]{created_time:num, end_time:int, id, modified_time:num, order_id, org_id, quantity:int, remaining_quantity:int, start_time:int, subscription_id, type}, summary{*:int}, usages{*:int}}
GET /orgs/{org_id}/licenses/usages — getOrgLicensesBySite
  → []{for_site:bool, fully_loaded{*:int}, num_devices:int, site_id, summary{*:int}, usages{*:int}}
```

### Orgs Linked Applications

```
GET /orgs/{org_id}/setting/{app_name}/link_accounts — getOrgOauthAppAuthorizationUrl
  q: forward*
  → {accounts[]{account_id, auto_probe_subnet, client_id, cloud_name, company, csp_id, enable_probe:bool, error, errors[], expires_at:int, infoblox_account_id, instance_url, key_id, last_status, last_sync:int, linked_by, linked_timestamp:num, max_daily_api_requests:int, name, password, region, regions{*:{aggregate_region, allocated_bandwidth:int, name}}, service_account_name, service_connections{*:{region}}, smartgroup_name, tsg_id, username, webhook_auth_type, webhook_enabled:bool, webhook_password, webhook_secret, webhook_token, webhook_url, webhook_username, zdx_org_id}, authorization_url, linked:bool}
```

### Orgs Logs

```
GET /orgs/{org_id}/logs — listOrgAuditLogsLegacy
  q: site_id, admin_name, message, sort=-timestamp|admin_id|site_id|timestamp, start, end, duration, limit:int, page:int
  → {end:int, limit:int, next, results[]{admin_id, admin_name, after{}, before{}, device_id, for_site:bool, id, message, org_id, site_id, src_ip, timestamp:num}, start:int, total:int}
GET /orgs/{org_id}/logs/count — countOrgAuditLogs
  q: distinct=admin_id|admin_name|category|message|site_id, admin_id, admin_name, site_id, message, start, end, duration, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /orgs/{org_id}/logs/search — listOrgAuditLogs
  q: site_id, admin_name, message, category, sort=-timestamp|admin_id|site_id|timestamp, start, end, duration, limit:int, page:int
  → {end:int, limit:int, next, results[]{admin_id, admin_name, after{}, before{}, device_id, for_site:bool, id, message, org_id, site_id, src_ip, timestamp:num}, start:int, total:int}
```

### Orgs Marvis

```
GET /orgs/{org_id}/troubleshoot — troubleshootOrg
  q: mac, site_id, start, end, type=wan|wired|wireless
  → {end:int, results[]{category, reason, recommendation, text}, start:int}
```

### Orgs Marvis Invites

```
GET /orgs/{org_id}/marvisinvites — listOrgMarvisClientInvites
  → []{disabled:bool, enrollment_url, id, location{enabled:bool}, name, synthetic_test{enabled:bool}, telemetry{enabled:bool}}
GET /orgs/{org_id}/marvisinvites/{marvisinvite_id} — getOrgMarvisClientInvite
  → {disabled:bool, enrollment_url, id, location{enabled:bool}, name, synthetic_test{enabled:bool}, telemetry{enabled:bool}}
```

### Orgs MxClusters

```
GET /orgs/{org_id}/mxclusters — listOrgMxEdgeClusters
  q: limit:int, page:int
  → []{created_time:num, for_site:bool, id, mist_das{coa_servers[]{…}, enabled:bool}, mist_nac{acct_server_port:int, auth_server_port:int, client_ips{*:{…}}, enabled:bool, secret}, mist_nacedge{auth_ttl:int, caching_site_ids[], default_dot1x_vlan, default_vlan, enabled:bool, nac_edge_hosts[]}, modified_time:num, mxedge_mgmt{config_auto_revert:bool, fips_enabled:bool, mist_password, oob_ip_type, oob_ip_type6, root_password}, name, org_id, proxy{disabled:bool, url}, radsec{acct_servers[]{…}, auth_servers[]{…}, enabled:bool, match_ssid:bool, nas_ip_source, proxy_hosts[], server_selection, src_ip_source}, radsec_tls{keypair}, site_id, tunterm_ap_subnets[], tunterm_dhcpd_config{enabled:bool, servers[], type}, tunterm_extra_routes{*:{via}}, tunterm_hosts[], tunterm_hosts_order[]:int, tunterm_hosts_selection, tunterm_monitoring[][]{host, port:int, protocol, src_vlan_id:int, timeout:int}, tunterm_monitoring_disabled:bool}
GET /orgs/{org_id}/mxclusters/{mxcluster_id} — getOrgMxEdgeCluster
  → {created_time:num, for_site:bool, id, mist_das{coa_servers[]{disable_event_timestamp_check:bool, enabled:bool, host, port:int, require_message_authenticator:bool, secret}, enabled:bool}, mist_nac{acct_server_port:int, auth_server_port:int, client_ips{*:{}}, enabled:bool, secret}, mist_nacedge{auth_ttl:int, caching_site_ids[], default_dot1x_vlan, default_vlan, enabled:bool, nac_edge_hosts[]}, modified_time:num, mxedge_mgmt{config_auto_revert:bool, fips_enabled:bool, mist_password, oob_ip_type, oob_ip_type6, root_password}, name, org_id, proxy{disabled:bool, url}, radsec{acct_servers[]{host, port:int, secret, ssids[]}, auth_servers[]{host, inband_status_check:bool, inband_status_interval:int, keywrap_enabled:bool, keywrap_format, keywrap_kek, keywrap_mack, port:int, retry:int, secret, ssids[], timeout:int}, enabled:bool, match_ssid:bool, nas_ip_source, proxy_hosts[], server_selection, src_ip_source}, radsec_tls{keypair}, site_id, tunterm_ap_subnets[], tunterm_dhcpd_config{enabled:bool, servers[], type}, tunterm_extra_routes{*:{via}}, tunterm_hosts[], tunterm_hosts_order[]:int, tunterm_hosts_selection, tunterm_monitoring[][]{host, port:int, protocol, src_vlan_id:int, timeout:int}, tunterm_monitoring_disabled:bool}
```

### Orgs MxEdges

```
GET /orgs/{org_id}/mxedges — listOrgMxEdges
  q: for_site=any|false|true, limit:int, page:int
  → []{created_time:num, for_site:bool, id, mac, magic, model, modified_time:num, mxagent_registered:bool, mxcluster_id, mxedge_mgmt{config_auto_revert:bool, fips_enabled:bool, mist_password, oob_ip_type, oob_ip_type6, root_password}, name, notes, ntp_servers[], oob_ip_config{autoconf6:bool, dhcp6:bool, dns[], gateway, gateway6, ip, ip6, netmask, netmask6, type, type6}, org_id, proxy{disabled:bool, url}, services[], site_id, tunterm_dhcpd_config{enabled:bool, servers[], type}, tunterm_extra_routes{*:{via}}, tunterm_igmp_snooping_config{enabled:bool, querier{…}, vlan_ids{…}}, tunterm_ip_config{gateway, gateway6, ip, ip6, netmask, netmask6}, tunterm_monitoring[][]{host, port:int, protocol, src_vlan_id:int, timeout:int}, tunterm_multicast_config{mdns{…}, ssdp{…}}, tunterm_other_ip_configs{*:{ip, netmask}}, tunterm_port_config{downstream_ports[], separate_upstream_downstream:bool, upstream_port_vlan_id{…}, upstream_ports[]}, tunterm_registered:bool, tunterm_switch_config{enabled:bool}, versions{mxagent, tunterm}}
GET /orgs/{org_id}/mxedges/count — countOrgMxEdges
  q: distinct=distro|model|mxcluster_id|site_id|tunterm_version, mxedge_id, site_id, mxcluster_id, model, distro, tunterm_version, sort, stats:bool, start, end, duration, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /orgs/{org_id}/mxedges/events/count — countOrgSiteMxEdgeEvents
  q: distinct=mxcluster_id|mxedge_id|package|type, mxedge_id, mxcluster_id, type, service, start, end, duration, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /orgs/{org_id}/mxedges/events/search — searchOrgMistEdgeEvents
  q: mxedge_id, mxcluster_id, type, service, component, limit:int, start, end, duration, sort, search_after
  → {end:int, limit:int, next, page:int, results[]{audit_id, component, device_id, device_type, from_version, mac, mxcluster_id, mxedge_id, mxedge_name, org_id, package, service, severity, sys_info.usage{resource, severity}, text, timestamp:num, to_version, type}, start:int}
GET /orgs/{org_id}/mxedges/search — searchOrgMxEdges
  q: hostname, mxedge_id, mxcluster_id, model, distro, tunterm_version, site_id, stats:bool, limit:int, start, end, duration, sort, search_after
  → {end:int, limit:int, next, results[]{distro, last_seen:num, model, mxcluster_id, mxedge_id, name, org_id, site_id, tunterm_version, uptime:int}, start:int, total:int}
GET /orgs/{org_id}/mxedges/versions — getOrgMxEdgeUpgradeInfo
  q: channel=alpha|beta|stable, distro
  → []{default:bool, distro, package, version}
GET /orgs/{org_id}/mxedges/{mxedge_id} — getOrgMxEdge
  → {created_time:num, for_site:bool, id, mac, magic, model, modified_time:num, mxagent_registered:bool, mxcluster_id, mxedge_mgmt{config_auto_revert:bool, fips_enabled:bool, mist_password, oob_ip_type, oob_ip_type6, root_password}, name, notes, ntp_servers[], oob_ip_config{autoconf6:bool, dhcp6:bool, dns[], gateway, gateway6, ip, ip6, netmask, netmask6, type, type6}, org_id, proxy{disabled:bool, url}, services[], site_id, tunterm_dhcpd_config{enabled:bool, servers[], type}, tunterm_extra_routes{*:{via}}, tunterm_igmp_snooping_config{enabled:bool, querier{max_response_time:int, mtu:int, query_interval:int, robustness:int, version:int}, vlan_ids{}}, tunterm_ip_config{gateway, gateway6, ip, ip6, netmask, netmask6}, tunterm_monitoring[][]{host, port:int, protocol, src_vlan_id:int, timeout:int}, tunterm_multicast_config{mdns{enabled:bool, vlan_ids[]}, ssdp{enabled:bool, vlan_ids[]}}, tunterm_other_ip_configs{*:{ip, netmask}}, tunterm_port_config{downstream_ports[], separate_upstream_downstream:bool, upstream_port_vlan_id{}, upstream_ports[]}, tunterm_registered:bool, tunterm_switch_config{enabled:bool}, versions{mxagent, tunterm}}
GET /orgs/{org_id}/mxedges/{mxedge_id}/vm_params — getOrgMxEdgeVmParams
  → {model, name, user_data}
```

### Orgs MxTunnels

```
GET /orgs/{org_id}/mxtunnels — listOrgMxTunnels
  q: limit:int, page:int
  → []{anchor_mxtunnel_ids[], auto_preemption{day_of_week, enabled:bool, time_of_day}, created_time:num, for_site:bool, hello_interval:int, hello_retries:int, id, ipsec{dns_servers[], dns_suffix[], enabled:bool, extra_routes[]{…}, split_tunnel:bool, use_mxedge:bool}, modified_time:num, mtu:int, mxcluster_ids[], name, org_id, protocol, site_id, vlan_ids[]:int}
GET /orgs/{org_id}/mxtunnels/{mxtunnel_id} — getOrgMxTunnel
  → {anchor_mxtunnel_ids[], auto_preemption{day_of_week, enabled:bool, time_of_day}, created_time:num, for_site:bool, hello_interval:int, hello_retries:int, id, ipsec{dns_servers[], dns_suffix[], enabled:bool, extra_routes[]{dest, next_hop}, split_tunnel:bool, use_mxedge:bool}, modified_time:num, mtu:int, mxcluster_ids[], name, org_id, protocol, site_id, vlan_ids[]:int}
```

### Orgs NAC CRL

```
GET /orgs/{org_id}/setting/mist_nac_crls — getOrgNacCrl
  → {results[]{created_time:num, id, modified_time:num, name, url}}
```

### Orgs NAC Fingerprints

```
GET /orgs/{org_id}/insights/fingerprints/count — countOrgClientFingerprints
  q: distinct=family|model|os|os_type, start, end, duration, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /orgs/{org_id}/insights/fingerprints/search — searchOrgClientFingerprints
  q: family, client_type=wireless|wired|vty, model, mfg, os, os_type, mac, limit:int, start, end, duration, interval, sort, search_after
  → {end:int, limit:int, next, results[]{family, mac, mfg, model, org_id, os, os_type, random_mac:bool, site_id, timestamp:num}, start:int, total:int}
```

### Orgs NAC Portals

```
GET /orgs/{org_id}/nacportals — listOrgNacPortals
  q: limit:int, page:int
  → []{access_type, additional_cacerts[], additional_nac_server_name[], bg_image_url, cert_expire_time:int, eap_type, enable_location:bool, enable_telemetry:bool, expiry_notification_time:int, id, name, notify_expiry:bool, org_id, portal{auth, expire:int, external_portal_url, force_reconnect:bool, forward:bool, forward_url, max_num_devices:int, privacy:bool}, portal_authorize_jwt_secret, portal_authorize_url, portal_sso_url, ssid, sso{idp_cert, idp_sign_algo, idp_sso_url, issuer, nameid_format, sso_role_matching[]{…}, use_sso_role_for_cert:bool}, template_url, thumbnail_url, tos, type, ui_url}
GET /orgs/{org_id}/nacportals/{nacportal_id} — getOrgNacPortal
  → {access_type, additional_cacerts[], additional_nac_server_name[], bg_image_url, cert_expire_time:int, eap_type, enable_location:bool, enable_telemetry:bool, expiry_notification_time:int, id, name, notify_expiry:bool, org_id, portal{auth, expire:int, external_portal_url, force_reconnect:bool, forward:bool, forward_url, max_num_devices:int, privacy:bool}, portal_authorize_jwt_secret, portal_authorize_url, portal_sso_url, ssid, sso{idp_cert, idp_sign_algo, idp_sso_url, issuer, nameid_format, sso_role_matching[]{assigned, match}, use_sso_role_for_cert:bool}, template_url, thumbnail_url, tos, type, ui_url}
GET /orgs/{org_id}/nacportals/{nacportal_id}/failures — listOrgNacPortalSsoLatestFailures
  q: start, end, duration, limit:int, page:int
  → {results[]{detail, saml_assertion_xml, timestamp:num}}
GET /orgs/{org_id}/nacportals/{nacportal_id}/saml_metadata — getOrgNacPortalSamlMetadata
  → {acs_url, entity_id, logout_url, metadata, scim_base_url}
GET /orgs/{org_id}/nacportals/{nacportal_id}/saml_metadata.xml — downloadOrgNacPortalSamlMetadata
  → str
```

### Orgs NAC Rules

```
GET /orgs/{org_id}/nacrules — listOrgNacRules
  q: limit:int, page:int
  → []{action, apply_tags[], created_time:num, dry_run:bool, enabled:bool, guest_auth_state, id, matching{auth_type, family[], mfg[], model[], nactags[], os_type[], port_types[], site_ids[], sitegroup_ids[], vendor[]}, modified_time:num, name, not_matching{auth_type, family[], mfg[], model[], nactags[], os_type[], port_types[], site_ids[], sitegroup_ids[], vendor[]}, order:int, org_id}
GET /orgs/{org_id}/nacrules/{nacrule_id} — getOrgNacRule
  → {action, apply_tags[], created_time:num, dry_run:bool, enabled:bool, guest_auth_state, id, matching{auth_type, family[], mfg[], model[], nactags[], os_type[], port_types[], site_ids[], sitegroup_ids[], vendor[]}, modified_time:num, name, not_matching{auth_type, family[], mfg[], model[], nactags[], os_type[], port_types[], site_ids[], sitegroup_ids[], vendor[]}, order:int, org_id}
```

### Orgs NAC Tags

```
GET /orgs/{org_id}/nactags — listOrgNacTags
  q: type, name, match, limit:int, page:int
  → []{allow_usermac_override:bool, created_time:num, egress_vlan_names[], gbp_tag{}, id, match, match_all:bool, modified_time:num, nacportal_id, name, org_id, radius_attrs[], radius_group, radius_vendor_attrs[], session_timeout:int, type, username_attr, values[], vlan}
GET /orgs/{org_id}/nactags/{nactag_id} — getOrgNacTag
  → {allow_usermac_override:bool, created_time:num, egress_vlan_names[], gbp_tag{}, id, match, match_all:bool, modified_time:num, nacportal_id, name, org_id, radius_attrs[], radius_group, radius_vendor_attrs[], session_timeout:int, type, username_attr, values[], vlan}
```

### Orgs Network Templates

```
GET /orgs/{org_id}/networktemplates — listOrgNetworkTemplates
  q: limit:int, page:int
  → []{acl_policies[]{actions[]{…}, disabled:bool, name, src_tags[]}, acl_tags{*:{ether_types[], gbp_tag:int, macs[], network, port_usage, radius_group, specs[]{…}, subnets[], type}}, additional_config_cmds[], bgp_config{*:{auth_key, bfd_minimum_interval:int, export_policy, hold_time{…}, import_policy, local_as{…}, neighbors{*:{…}}, networks[], type}}, created_time:num, dhcp_snooping{all_networks:bool, enable_arp_spoof_check:bool, enable_ip_source_guard:bool, enabled:bool, networks[]}, dns_servers[], dns_suffix[], extra_routes{*:{discard:bool, metric:int, next_qualified{*:{…}}, no_resolve:bool, preference:int, tag:int, via{…}}}, extra_routes6{*:{discard:bool, metric:int, next_qualified{*:{…}}, no_resolve:bool, preference:int, via{…}}}, id, import_org_networks[], mist_nac{enabled:bool, network}, modified_time:num, multicast_config{anycast_rp:bool, peg_enabled:bool, rp_ip, rp_mac, sbd_subnet, sbd_vlan_id:int, sbd_wan_rpf:bool}, name, networks{*:{gateway, gateway6, isolation:bool, isolation_vlan_id, multicast{…}, subnet, subnet6, vlan_id{…}}}, ntp_servers[], org_id, ospf_areas{*:{include_loopback:bool, networks{*:{…}}, type}}, port_mirroring{*:{input_networks_ingress[], input_port_ids_egress[], input_port_ids_ingress[], output_ip_address, output_network, output_port_id}}, port_usages{*:{all_networks:bool, allow_dhcpd:bool, allow_multiple_supplicants:bool, bypass_auth_when_server_down:bool, bypass_auth_when_server_down_for_unknown_client:bool, bypass_auth_when_server_down_for_voip:bool, community_vlan_id:int, description, disable_autoneg:bool, disabled:bool, duplex, dynamic_vlan_networks[], enable_mac_auth:bool, enable_qos:bool, guest_network, inter_isolation_network_link:bool, inter_switch_link:bool, keep_session_for_idle_client:bool, mac_auth_only:bool, mac_auth_preferred:bool, mac_auth_protocol, mac_limit{…}, mcast_router_link:bool, mode, mtu{…}, networks[], no_local_port_config:bool, persist_mac:bool, poe_disabled:bool, poe_keep_state_when_reboot:bool, poe_priority, port_auth, port_network, reauth_interval{…}, reset_default_when, rules[]{…}, server_fail_network, server_fail_retry_interval:int, server_reject_network, speed, storm_control{…}, stp_disable:bool, stp_edge:bool, stp_no_root_port:bool, stp_p2p:bool, stp_required:bool, ui_evpntopo_id, use_vstp:bool, voip_network}}, radius_config{acct_immediate_update:bool, acct_interim_interval:int, acct_servers[]{…}, auth_server_selection, auth_servers[]{…}, auth_servers_retries:int, auth_servers_timeout:int, coa_enabled:bool, coa_port{…}, fast_dot1x_timers:bool, network, no_resolve_radius_hostname:bool, source_ip}, remote_syslog{archive{…}, cacerts[], console{…}, enabled:bool, files[]{…}, network, send_to_all_servers:bool, servers[]{…}, time_format, users[]{…}}, remove_existing_configs:bool, routing_policies{*:{terms[]{…}}}, snmp_config{client_list[]{…}, contact, description, enabled:bool, engine_id, engine_id_type, location, name, network, trap_groups[]{…}, v2c_config[]{…}, v3_config{…}, views[]{…}}, switch_matching{enable:bool, rules[]{…}}, switch_mgmt{ap_affinity_threshold:int, cli_banner, cli_idle_timeout:int, config_revert_timer:int, dhcp_option_fqdn:bool, disable_oob_down_alarm:bool, enable_hw_resource_monitor:bool, fips_enabled:bool, local_accounts{*:{…}}, mxedge_proxy_host, mxedge_proxy_port{…}, protect_re{…}, radius{…}, remove_existing_configs:bool, root_password, tacacs{…}, use_mxedge_proxy:bool}, vrf_config{enabled:bool}, vrf_instances{*:{aggregate_routes{*:{…}}, aggregate_routes6{*:{…}}, evpn_auto_loopback_subnet, evpn_auto_loopback_subnet6, extra_routes{*:{…}}, extra_routes6{*:{…}}, multicast_config{…}, networks[]}}}
GET /orgs/{org_id}/networktemplates/{networktemplate_id} — getOrgNetworkTemplate
  → {acl_policies[]{actions[]{action, dst_tag}, disabled:bool, name, src_tags[]}, acl_tags{*:{ether_types[], gbp_tag:int, macs[], network, port_usage, radius_group, specs[]{port_range, protocol}, subnets[], type}}, additional_config_cmds[], bgp_config{*:{auth_key, bfd_minimum_interval:int, export_policy, hold_time{}, import_policy, local_as{}, neighbors{*:{export_policy, hold_time{…}, import_policy, multihop_ttl:int, neighbor_as{…}}}, networks[], type}}, created_time:num, dhcp_snooping{all_networks:bool, enable_arp_spoof_check:bool, enable_ip_source_guard:bool, enabled:bool, networks[]}, dns_servers[], dns_suffix[], extra_routes{*:{discard:bool, metric:int, next_qualified{*:{metric:int, preference:int}}, no_resolve:bool, preference:int, tag:int, via{}}}, extra_routes6{*:{discard:bool, metric:int, next_qualified{*:{metric:int, preference:int}}, no_resolve:bool, preference:int, via{}}}, id, import_org_networks[], mist_nac{enabled:bool, network}, modified_time:num, multicast_config{anycast_rp:bool, peg_enabled:bool, rp_ip, rp_mac, sbd_subnet, sbd_vlan_id:int, sbd_wan_rpf:bool}, name, networks{*:{gateway, gateway6, isolation:bool, isolation_vlan_id, multicast{disable_pim{…}, enabled:bool, igmp_version}, subnet, subnet6, vlan_id{}}}, ntp_servers[], org_id, ospf_areas{*:{include_loopback:bool, networks{*:{auth_keys{*:str}, auth_password, auth_type, bfd_minimum_interval:int, dead_interval:int, export_policy, hello_interval:int, import_policy, interface_type, metric:int, no_readvertise_to_overlay:bool, passive:bool}}, type}}, port_mirroring{*:{input_networks_ingress[], input_port_ids_egress[], input_port_ids_ingress[], output_ip_address, output_network, output_port_id}}, port_usages{*:{all_networks:bool, allow_dhcpd:bool, allow_multiple_supplicants:bool, bypass_auth_when_server_down:bool, bypass_auth_when_server_down_for_unknown_client:bool, bypass_auth_when_server_down_for_voip:bool, community_vlan_id:int, description, disable_autoneg:bool, disabled:bool, duplex, dynamic_vlan_networks[], enable_mac_auth:bool, enable_qos:bool, guest_network, inter_isolation_network_link:bool, inter_switch_link:bool, keep_session_for_idle_client:bool, mac_auth_only:bool, mac_auth_preferred:bool, mac_auth_protocol, mac_limit{}, mcast_router_link:bool, mode, mtu{}, networks[], no_local_port_config:bool, persist_mac:bool, poe_disabled:bool, poe_keep_state_when_reboot:bool, poe_priority, port_auth, port_network, reauth_interval{}, reset_default_when, rules[]{description, equals, equals_any[], expression, src, usage}, server_fail_network, server_fail_retry_interval:int, server_reject_network, speed, storm_control{disable_port:bool, no_broadcast:bool, no_multicast:bool, no_registered_multicast:bool, no_unknown_unicast:bool, percentage:int}, stp_disable:bool, stp_edge:bool, stp_no_root_port:bool, stp_p2p:bool, stp_required:bool, ui_evpntopo_id, use_vstp:bool, voip_network}}, radius_config{acct_immediate_update:bool, acct_interim_interval:int, acct_servers[]{host, keywrap_enabled:bool, keywrap_format, keywrap_kek, keywrap_mack, port{…}, secret}, auth_server_selection, auth_servers[]{host, keywrap_enabled:bool, keywrap_format, keywrap_kek, keywrap_mack, port{…}, require_message_authenticator:bool, secret}, auth_servers_retries:int, auth_servers_timeout:int, coa_enabled:bool, coa_port{}, fast_dot1x_timers:bool, network, no_resolve_radius_hostname:bool, source_ip}, remote_syslog{archive{files{…}, size}, cacerts[], console{contents[]{…}}, enabled:bool, files[]{archive{…}, contents[]{…}, enable_tls:bool, explicit_priority:bool, file, match, structured_data:bool}, network, send_to_all_servers:bool, servers[]{contents[]{…}, explicit_priority:bool, facility, host, match, port{…}, protocol, routing_instance, server_name, severity, source_address, structured_data:bool, tag}, time_format, users[]{contents[]{…}, match, user}}, remove_existing_configs:bool, routing_policies{*:{terms[]{actions{…}, matching{…}, name}}}, snmp_config{client_list[]{client_list_name, clients[]}, contact, description, enabled:bool, engine_id, engine_id_type, location, name, network, trap_groups[]{categories[], group_name, targets[], version}, v2c_config[]{authorization, client_list_name, community_name, view}, v3_config{notify[]{…}, notify_filter[]{…}, target_address[]{…}, target_parameters[]{…}, usm[]{…}, vacm{…}}, views[]{include:bool, oid, view_name}}, switch_matching{enable:bool, rules[]{additional_config_cmds[], aoscx_internal_vlan_range, default_port_usage, ip_config{…}, name, oob_ip_config{…}, port_config{*:{…}}, port_mirroring{*:{…}}, stp_config{…}, switch_mgmt{…}}}, switch_mgmt{ap_affinity_threshold:int, cli_banner, cli_idle_timeout:int, config_revert_timer:int, dhcp_option_fqdn:bool, disable_oob_down_alarm:bool, enable_hw_resource_monitor:bool, fips_enabled:bool, local_accounts{*:{password, role}}, mxedge_proxy_host, mxedge_proxy_port{}, protect_re{allowed_services[], custom[]{…}, enabled:bool, hit_count:bool, trusted_hosts[]}, radius{auth_servers[]{…}, auth_servers_retries:int, auth_servers_timeout:int, enabled:bool, network, use_different_radius:bool}, remove_existing_configs:bool, root_password, tacacs{acct_servers[]{…}, default_role, enabled:bool, network, tacplus_servers[]{…}}, use_mxedge_proxy:bool}, vrf_config{enabled:bool}, vrf_instances{*:{aggregate_routes{*:{discard:bool, metric:int, preference:int}}, aggregate_routes6{*:{discard:bool, metric:int, preference:int}}, evpn_auto_loopback_subnet, evpn_auto_loopback_subnet6, extra_routes{*:{via}}, extra_routes6{*:{via}}, multicast_config{anycast_rp:bool, peg_enabled:bool, rp_ip, rp_mac, sbd_subnet, sbd_vlan_id:int, sbd_wan_rpf:bool}, networks[]}}}
```

### Orgs Networks

```
GET /orgs/{org_id}/networks — listOrgNetworks
  q: limit:int, page:int
  → []{created_time:num, disallow_mist_services:bool, gateway, gateway6, id, internal_access{enabled:bool}, internet_access{create_simple_service_policy:bool, destination_nat{*:{…}}, enabled:bool, restricted:bool, static_nat{*:{…}}}, isolation:bool, modified_time:num, multicast{disable_igmp:bool, enabled:bool, groups{*:{…}}}, name, org_id, routed_for_networks[], subnet, subnet6, tenants{*:{addresses[]}}, vlan_id{}, vpn_access{*:{advertised_subnet, allow_ping:bool, destination_nat{*:{…}}, nat_pool, no_readvertise_to_lan_bgp:bool, no_readvertise_to_lan_ospf:bool, no_readvertise_to_overlay:bool, other_vrfs[], routed:bool, source_nat{…}, static_nat{*:{…}}, summarized_subnet, summarized_subnet_to_lan_bgp, summarized_subnet_to_lan_ospf}}, zone_id}
GET /orgs/{org_id}/networks/{network_id} — getOrgNetwork
  → {created_time:num, disallow_mist_services:bool, gateway, gateway6, id, internal_access{enabled:bool}, internet_access{create_simple_service_policy:bool, destination_nat{*:{internal_ip, name, port, wan_name}}, enabled:bool, restricted:bool, static_nat{*:{internal_ip, name, wan_name}}}, isolation:bool, modified_time:num, multicast{disable_igmp:bool, enabled:bool, groups{*:{rp_ip}}}, name, org_id, routed_for_networks[], subnet, subnet6, tenants{*:{addresses[]}}, vlan_id{}, vpn_access{*:{advertised_subnet, allow_ping:bool, destination_nat{*:{internal_ip, name, port}}, nat_pool, no_readvertise_to_lan_bgp:bool, no_readvertise_to_lan_ospf:bool, no_readvertise_to_overlay:bool, other_vrfs[], routed:bool, source_nat{external_ip}, static_nat{*:{internal_ip, name}}, summarized_subnet, summarized_subnet_to_lan_bgp, summarized_subnet_to_lan_ospf}}, zone_id}
```

### Orgs OAuth2

```
GET /orgs/oauth/authorize — getOauthAuthorization
  q: client_id*, redirect_uri*, response_type*=code, state*, code_challenge, code_challenge_method=S256
  → {client_name, scope}
```

### Orgs Premium Analytics

```
GET /orgs/{org_id}/pma/dashboards — listOrgPmaDashboards
  q: limit:int, page:int
  → []{description, label, name, url}
```

### Orgs Psk Portals

```
GET /orgs/{org_id}/pskportals — listOrgPskPortals
  q: limit:int, page:int
  → []{auth, bg_image_url, cleanup_psk:bool, created_time:num, expire_time:int, expiry_notification_time:int, hide_psks_created_by_other_admins:bool, id, max_usage:int, modified_time:num, name, notification_renew_url, notify_expiry:bool, notify_on_create_or_edit:bool, org_id, passphrase_rules{alphabets_enabled:bool, length:int, max_length:int, min_length:int, numerics_enabled:bool, symbols, symbols_enabled:bool}, required_fields[], role, ssid, sso{allowed_roles[], idp_cert, idp_sign_algo, idp_sso_url, issuer, nameid_format, role_mapping{*:str}, use_sso_role_for_psk_role:bool}, template_url, thumbnail_url, type, ui_url, vlan_id{}, vlan_name}
GET /orgs/{org_id}/pskportals/logs — listOrgPskPortalLogs
  q: start, end, duration, limit:int, page:int
  → {end:int, limit:int, next, results[]{id, message, name_id, org_id, psk_id, psk_name, pskportal_id, timestamp:num}, start:int, total:int}
GET /orgs/{org_id}/pskportals/logs/count — countOrgPskPortalLogs
  q: distinct=admin_id|admin_name|psk_id|psk_name|pskportal_id|user_id, start, end, duration, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /orgs/{org_id}/pskportals/logs/search — searchOrgPskPortalLogs
  q: psk_name, psk_id, pskportal_id, id, admin_name, admin_id, name_id, limit:int, start, end, duration, sort, search_after
  → {end:int, limit:int, next, results[]{id, message, name_id, org_id, psk_id, psk_name, pskportal_id, timestamp:num}, start:int, total:int}
GET /orgs/{org_id}/pskportals/{pskportal_id} — getOrgPskPortal
  → {auth, bg_image_url, cleanup_psk:bool, created_time:num, expire_time:int, expiry_notification_time:int, hide_psks_created_by_other_admins:bool, id, max_usage:int, modified_time:num, name, notification_renew_url, notify_expiry:bool, notify_on_create_or_edit:bool, org_id, passphrase_rules{alphabets_enabled:bool, length:int, max_length:int, min_length:int, numerics_enabled:bool, symbols, symbols_enabled:bool}, required_fields[], role, ssid, sso{allowed_roles[], idp_cert, idp_sign_algo, idp_sso_url, issuer, nameid_format, role_mapping{*:str}, use_sso_role_for_psk_role:bool}, template_url, thumbnail_url, type, ui_url, vlan_id{}, vlan_name}
```

### Orgs Psks

```
GET /orgs/{org_id}/psks — listOrgPsks
  q: name, ssid, role, limit:int, page:int
  → []{admin_sso_id, created_time:num, email, expire_time:int, expiry_notification_time:int, id, mac, macs[], max_usage:int, modified_time:num, name, note, notify_expiry:bool, notify_on_create_or_edit:bool, old_passphrase, org_id, passphrase, role, site_id, ssid, usage, usermac_labels[], vlan_id{}, vlan_name}
GET /orgs/{org_id}/psks/{psk_id} — getOrgPsk
  → {admin_sso_id, created_time:num, email, expire_time:int, expiry_notification_time:int, id, mac, macs[], max_usage:int, modified_time:num, name, note, notify_expiry:bool, notify_on_create_or_edit:bool, old_passphrase, org_id, passphrase, role, site_id, ssid, usage, usermac_labels[], vlan_id{}, vlan_name}
```

### Orgs Reports

```
GET /orgs/{org_id}/exports/e911_report — getOrgE911Report
  → {detail, last_generated:int, status, url}
```

### Orgs RF Templates

```
GET /orgs/{org_id}/rftemplates — listOrgRfTemplates
  q: limit:int, page:int
  → []{ant_gain_24:int, ant_gain_5:int, ant_gain_6:int, band_24{allow_rrm_disable:bool, ant_gain:int, antenna_mode, bandwidth:int, channels[]:int, disabled:bool, power:int, power_max:int, power_min:int, preamble}, band_24_usage, band_5{allow_rrm_disable:bool, ant_gain:int, antenna_mode, bandwidth:int, channels[]:int, disabled:bool, power:int, power_max:int, power_min:int, preamble}, band_5_on_24_radio{allow_rrm_disable:bool, ant_gain:int, antenna_mode, bandwidth:int, channels[]:int, disabled:bool, power:int, power_max:int, power_min:int, preamble}, band_6{allow_rrm_disable:bool, ant_gain:int, antenna_mode, bandwidth:int, channels[]:int, disabled:bool, power:int, power_max:int, power_min:int, preamble, standard_power:bool}, country_code, created_time:num, enable_unii_4:bool, for_site:bool, id, model_specific{*:{ant_gain_24:int, ant_gain_5:int, ant_gain_6:int, band_24{…}, band_24_usage, band_5{…}, band_5_on_24_radio{…}, band_6{…}}}, modified_time:num, name, org_id, scanning_enabled:bool}
GET /orgs/{org_id}/rftemplates/{rftemplate_id} — getOrgRfTemplate
  → {ant_gain_24:int, ant_gain_5:int, ant_gain_6:int, band_24{allow_rrm_disable:bool, ant_gain:int, antenna_mode, bandwidth:int, channels[]:int, disabled:bool, power:int, power_max:int, power_min:int, preamble}, band_24_usage, band_5{allow_rrm_disable:bool, ant_gain:int, antenna_mode, bandwidth:int, channels[]:int, disabled:bool, power:int, power_max:int, power_min:int, preamble}, band_5_on_24_radio{allow_rrm_disable:bool, ant_gain:int, antenna_mode, bandwidth:int, channels[]:int, disabled:bool, power:int, power_max:int, power_min:int, preamble}, band_6{allow_rrm_disable:bool, ant_gain:int, antenna_mode, bandwidth:int, channels[]:int, disabled:bool, power:int, power_max:int, power_min:int, preamble, standard_power:bool}, country_code, created_time:num, enable_unii_4:bool, for_site:bool, id, model_specific{*:{ant_gain_24:int, ant_gain_5:int, ant_gain_6:int, band_24{allow_rrm_disable:bool, ant_gain:int, antenna_mode, bandwidth:int, channels[]:int, disabled:bool, power:int, power_max:int, power_min:int, preamble}, band_24_usage, band_5{allow_rrm_disable:bool, ant_gain:int, antenna_mode, bandwidth:int, channels[]:int, disabled:bool, power:int, power_max:int, power_min:int, preamble}, band_5_on_24_radio{allow_rrm_disable:bool, ant_gain:int, antenna_mode, bandwidth:int, channels[]:int, disabled:bool, power:int, power_max:int, power_min:int, preamble}, band_6{allow_rrm_disable:bool, ant_gain:int, antenna_mode, bandwidth:int, channels[]:int, disabled:bool, power:int, power_max:int, power_min:int, preamble, standard_power:bool}}}, modified_time:num, name, org_id, scanning_enabled:bool}
```

### Orgs SCEP

```
GET /orgs/{org_id}/setting/mist_scep — getOrgMistScep
  → {cert_providers[], enabled:bool, intune_scep_url, jamf_access_token, jamf_scep_url, jamf_webhook_url, suspended:bool}
GET /orgs/{org_id}/setting/mist_scep/client_certs — listOrgIssuedClientCertificates
  q: common_name, cert_provider, serial_number, device_id, expire_time:int, created_time:int, limit:int, page:int
  → {end:int, limit:int, page:int, results[]{cert_provider, common_name, created_time:int, device_id, expire_time:int, serial_number}, start:int, total:int}
GET /orgs/{org_id}/setting/mist_scep/events/search — searchOrgScepEvents
  q: type=failure|success, cert_provider, common_name, device_id, text, limit:int, page:int
  → {end:int, limit:int, page:int, results[]{cert_provider, common_name, device_id, org_id, text, timestamp:num, type}, start:int, total:int}
```

### Orgs SDK Invites

```
GET /orgs/{org_id}/sdkinvites — listSdkInvites
  → []{created_time:num, enabled:bool, expire_time:int, id, modified_time:num, name, org_id, quota:int, quota_limited:bool, site_id}
GET /orgs/{org_id}/sdkinvites/{sdkinvite_id} — getSdkInvite
  → {created_time:num, enabled:bool, expire_time:int, id, modified_time:num, name, org_id, quota:int, quota_limited:bool, site_id}
GET /orgs/{org_id}/sdkinvites/{sdkinvite_id}/qrcode — getSdkInviteQrCode
  → str
```

### Orgs SDK Templates

```
GET /orgs/{org_id}/sdktemplates — listSdkTemplates
  → []{bg_image, btn_flr_bgcolor, created_time:num, default:bool, for_site:bool, header_txt, id, modified_time:num, name, org_id, search_txtcolor, site_id, welcome_msg}
GET /orgs/{org_id}/sdktemplates/{sdktemplate_id} — getSdkTemplate
  → {bg_image, btn_flr_bgcolor, created_time:num, default:bool, for_site:bool, header_txt, id, modified_time:num, name, org_id, search_txtcolor, site_id, welcome_msg}
```

### Orgs SecIntel Profiles

```
GET /orgs/{org_id}/secintelprofiles — listOrgSecIntelProfiles
  q: limit:int, page:int
  → []{name, profiles[]{action, category}}
GET /orgs/{org_id}/secintelprofiles/{secintelprofile_id} — getOrgSecIntelProfile
  → {name, profiles[]{action, category}}
```

### Orgs Security Policies

```
GET /orgs/{org_id}/secpolicies — listOrgSecPolicies
  q: limit:int, page:int
  → []{created_time:num, id, modified_time:num, name, org_id, site_id, wlans[]{acct_immediate_update:bool, acct_interim_interval:int, acct_servers[]{…}, airwatch{…}, allow_ipv6_ndp:bool, allow_mdns:bool, allow_ssdp:bool, ap_ids[], app_limit{…}, app_qos{…}, apply_to, arp_filter:bool, auth{…}, auth_server_selection, auth_servers[]{…}, auth_servers_nas_id, auth_servers_nas_ip, auth_servers_retries:int, auth_servers_timeout:int, band, band_steer:bool, band_steer_force_band5:bool, bands[], block_blacklist_clients:bool, bonjour{…}, cisco_cwa{…}, client_limit_down{…}, client_limit_down_enabled:bool, client_limit_up{…}, client_limit_up_enabled:bool, coa_servers[]{…}, created_time:num, disable_11ax:bool, disable_11be:bool, disable_ht_vht_rates:bool, disable_message_authenticator_check:bool, disable_uapsd:bool, disable_v1_roam_notify:bool, disable_v2_roam_notify:bool, disable_when_gateway_unreachable:bool, disable_when_mxtunnel_down:bool, disable_wmm:bool, dns_server_rewrite{…}, dtim:int, dynamic_psk{…}, dynamic_vlan{…}, enable_ftm:bool, enable_local_keycaching:bool, enable_mlo:bool, enable_wireless_bridging:bool, enable_wireless_bridging_dhcp_tracking:bool, enabled:bool, fast_dot1x_timers:bool, for_site:bool, hide_ssid:bool, hostname_ie:bool, hotspot20{…}, id, inject_dhcp_option_82{…}, interface, isolation:bool, l2_isolation:bool, legacy_overds:bool, limit_bcast:bool, limit_probe_response:bool, max_idletime:int, max_num_clients:int, mist_nac{…}, modified_time:num, msp_id, mxtunnel_id, mxtunnel_ids[], mxtunnel_name[], no_static_dns:bool, no_static_ip:bool, org_id, portal{…}, portal_allowed_hostnames[], portal_allowed_subnets[], portal_api_secret, …+28}}
GET /orgs/{org_id}/secpolicies/{secpolicy_id} — getOrgSecPolicy
  → {created_time:num, id, modified_time:num, name, org_id, site_id, wlans[]{acct_immediate_update:bool, acct_interim_interval:int, acct_servers[]{host, keywrap_enabled:bool, keywrap_format, keywrap_kek, keywrap_mack, port{…}, secret}, airwatch{api_key, console_url, enabled:bool, password, username}, allow_ipv6_ndp:bool, allow_mdns:bool, allow_ssdp:bool, ap_ids[], app_limit{apps{*:int}, enabled:bool, wxtag_ids{*:int}}, app_qos{apps{*:{…}}, enabled:bool, others[]{…}}, apply_to, arp_filter:bool, auth{anticlog_threshold:int, disable_gtk_rekey:bool, eap_reauth:bool, enable_beacon_protection:bool, enable_gcmp256:bool, enable_mac_auth:bool, key_idx:int, keys[], multi_psk_only:bool, owe, pairwise[], private_wlan:bool, psk, type, wep_as_secondary_auth:bool}, auth_server_selection, auth_servers[]{host, keywrap_enabled:bool, keywrap_format, keywrap_kek, keywrap_mack, port{…}, require_message_authenticator:bool, secret}, auth_servers_nas_id, auth_servers_nas_ip, auth_servers_retries:int, auth_servers_timeout:int, band, band_steer:bool, band_steer_force_band5:bool, bands[], block_blacklist_clients:bool, bonjour{additional_vlan_ids{…}, enabled:bool, services{*:{…}}}, cisco_cwa{allowed_hostnames[], allowed_subnets[], blocked_subnets[], enabled:bool}, client_limit_down{}, client_limit_down_enabled:bool, client_limit_up{}, client_limit_up_enabled:bool, coa_servers[]{disable_event_timestamp_check:bool, enabled:bool, ip, port{…}, secret}, created_time:num, disable_11ax:bool, disable_11be:bool, disable_ht_vht_rates:bool, disable_message_authenticator_check:bool, disable_uapsd:bool, disable_v1_roam_notify:bool, disable_v2_roam_notify:bool, disable_when_gateway_unreachable:bool, disable_when_mxtunnel_down:bool, disable_wmm:bool, dns_server_rewrite{enabled:bool, radius_groups{*:str}}, dtim:int, dynamic_psk{default_psk, default_vlan_id{…}, enabled:bool, force_lookup:bool, local_vlan_ids[]{…}, source}, dynamic_vlan{default_vlan_id{…}, default_vlan_ids[]{…}, enabled:bool, local_vlan_ids[]{…}, type, vlans{*:str}}, enable_ftm:bool, enable_local_keycaching:bool, enable_mlo:bool, enable_wireless_bridging:bool, enable_wireless_bridging_dhcp_tracking:bool, enabled:bool, fast_dot1x_timers:bool, for_site:bool, hide_ssid:bool, hostname_ie:bool, hotspot20{domain_name[], enabled:bool, nai_realms[], operators[], rcoi[], venue_name}, id, inject_dhcp_option_82{circuit_id, enabled:bool}, interface, isolation:bool, l2_isolation:bool, legacy_overds:bool, limit_bcast:bool, limit_probe_response:bool, max_idletime:int, max_num_clients:int, mist_nac{acct_interim_interval:int, auth_servers_retries:int, auth_servers_timeout:int, coa_enabled:bool, coa_port:int, enabled:bool, fast_dot1x_timers:bool, network, source_ip}, modified_time:num, msp_id, mxtunnel_id, mxtunnel_ids[], mxtunnel_name[], no_static_dns:bool, no_static_ip:bool, org_id, portal{allow_wlan_id_roam:bool, amazon_client_id, amazon_client_secret, amazon_email_domains[], amazon_enabled:bool, amazon_expire:int, auth, azure_client_id, azure_client_secret, azure_enabled:bool, azure_expire:int, azure_tenant_id, broadnet_password, broadnet_sid, broadnet_user_id, bypass_when_cloud_down:bool, clickatell_api_key, cross_site:bool, email_enabled:bool, enabled:bool, expire:int, external_portal_url, facebook_client_id, facebook_client_secret, facebook_email_domains[], facebook_enabled:bool, facebook_expire:int, forward:bool, forward_url, google_client_id, google_client_secret, google_email_domains[], google_enabled:bool, google_expire:int, gupshup_password, gupshup_userid, microsoft_client_id, microsoft_client_secret, microsoft_email_domains[], microsoft_enabled:bool, microsoft_expire:int, passphrase_enabled:bool, passphrase_expire:int, password, predefined_sponsors_enabled:bool, predefined_sponsors_hide_email:bool, privacy:bool, puzzel_password, puzzel_service_id, puzzel_username, smsMessageFormat, sms_enabled:bool, sms_expire:int, sms_provider, smsglobal_api_key, smsglobal_api_secret, smsglobal_sender, sponsor_auto_approve:bool, sponsor_email_domains[], sponsor_enabled:bool, sponsor_expire:int, sponsor_link_validity_duration{…}, sponsor_notify_all:bool, sponsor_status_notify:bool, sponsors{…}, sso_default_role, sso_forced_role, sso_idp_cert, sso_idp_sign_algo, sso_idp_sso_url, sso_issuer, sso_nameid_format, telstra_client_id, telstra_client_secret, twilio_auth_token, twilio_phone_number, twilio_sid}, portal_allowed_hostnames[], portal_allowed_subnets[], portal_api_secret, …+28}}
```

### Orgs Security Zones

```
GET /orgs/{org_id}/securityzones — listOrgSecurityZones
  q: limit:int, page:int
  → []{created_time:num, id, modified_time:num, name, org_id}
GET /orgs/{org_id}/securityzones/{securityzone_id} — getOrgSecurityZone
  → {created_time:num, id, modified_time:num, name, org_id}
```

### Orgs Service Policies

```
GET /orgs/{org_id}/servicepolicies — listOrgServicePolicies
  q: limit:int, page:int
  → []{aamw{aamwprofile_id, enabled:bool, profile}, action, antivirus{avprofile_id, enabled:bool, profile}, appqoe{enabled:bool}, created_time:num, ewf[]{alert_only:bool, block_message, enabled:bool, profile}, id, idp{alert_only:bool, enabled:bool, idpprofile_id, profile}, local_routing:bool, modified_time:num, name, org_id, path_preference, secintel{enabled:bool, profile, secintelprofile_id}, services[], ssl_proxy{ciphers_category, enabled:bool}, tenants[]}
GET /orgs/{org_id}/servicepolicies/{servicepolicy_id} — getOrgServicePolicy
  → {aamw{aamwprofile_id, enabled:bool, profile}, action, antivirus{avprofile_id, enabled:bool, profile}, appqoe{enabled:bool}, created_time:num, ewf[]{alert_only:bool, block_message, enabled:bool, profile}, id, idp{alert_only:bool, enabled:bool, idpprofile_id, profile}, local_routing:bool, modified_time:num, name, org_id, path_preference, secintel{enabled:bool, profile, secintelprofile_id}, services[], ssl_proxy{ciphers_category, enabled:bool}, tenants[]}
```

### Orgs Services

```
GET /orgs/{org_id}/services — listOrgServices
  q: limit:int, page:int
  → []{addresses[], app_categories[], app_subcategories[], apps[], client_limit_down:int, client_limit_up:int, created_time:num, description, dscp{}, failover_policy, hostnames[], id, max_jitter{}, max_latency{}, max_loss{}, modified_time:num, name, org_id, service_limit_down:int, service_limit_up:int, sle_enabled:bool, specs[]{port_range, protocol}, ssr_relaxed_tcp_state_enforcement:bool, traffic_class, traffic_type, type, urls[]}
GET /orgs/{org_id}/services/{service_id} — getOrgService
  → {addresses[], app_categories[], app_subcategories[], apps[], client_limit_down:int, client_limit_up:int, created_time:num, description, dscp{}, failover_policy, hostnames[], id, max_jitter{}, max_latency{}, max_loss{}, modified_time:num, name, org_id, service_limit_down:int, service_limit_up:int, sle_enabled:bool, specs[]{port_range, protocol}, ssr_relaxed_tcp_state_enforcement:bool, traffic_class, traffic_type, type, urls[]}
```

### Orgs Setting

```
GET /orgs/{org_id}/setting — getOrgSettings
  → {allow_mist:bool, ap_updown_threshold:int, api_policy{enforce_src_ips_for_tokens:bool, no_reveal:bool, src_ips[]}, auto_device_naming{enable:bool, rules[]{expression, match_device, prefix, src, suffix}}, auto_deviceprofile_assignment{enable:bool, rules[]{create_new_site_if_needed:bool, expression, gatewaytemplate_id, match_country, match_device_type, match_model, model, prefix, src, subnet, suffix, value}}, auto_site_assignment{enable:bool, rules[]{create_new_site_if_needed:bool, expression, gatewaytemplate_id, match_country, match_device_type, match_model, model, prefix, src, subnet, suffix, value}}, auto_upgrade{custom_versions{*:str}, day_of_week, enabled:bool, time_of_day, version}, blacklist_url, cacerts[], cacerts_configs[]{cert, crl_enabled:bool, crl_url, name, ocsp_enabled:bool, ocsp_url}, celona{api_key, api_prefix}, cloudshark{apitoken, url}, created_time:num, device_cert{cert, key}, device_updown_threshold:int, disable_pcap:bool, disable_remote_shell:bool, for_site:bool, gateway_mgmt{app_probing{apps[]}, app_usage:bool, fips_enabled:bool, host_in_policies{icmp{…}, snmp{…}}, host_out_policies{dns{…}, ntp{…}, syslog{…}}, overlay_ip{ip, node1_ip}}, gateway_tunnel_updown_threshold:int, gateway_updown_threshold:int, id, installer{allow_all_devices:bool, allow_all_sites:bool, extra_site_ids[], grace_period:int}, jcloud{org_apitoken, org_apitoken_name, org_id}, jcloud_ra{org_apitoken, org_apitoken_name, org_id}, juniper{accounts[]{linked_by, name}}, juniper_srx{auto_upgrade{custom_versions{*:str}, enabled:bool, snapshot:bool, version}}, junos_shell_access{admin, helpdesk, read, write}, marvis{disable_proactive_monitoring:bool, self_driving{wan{…}, wired{…}, wireless{…}}}, mgmt{mxtunnel_ids[], use_mxtunnel:bool, use_wxtunnel:bool}, mist_nac{allow_teap_machine_auth_only:bool, cacerts[], default_idp_id, disable_rsae_algorithms:bool, eap_ssl_security_level:int, enable_eap_md5_for_mab:bool, eu_only:bool, fingerprinting{enabled:bool, generate_coa:bool, generate_wireless_coa:bool, wireless_coa_type}, idp_machine_cert_lookup_field, idp_user_cert_lookup_field, idps[]{exclude_realms[], id, user_realms[]}, mdm{coa_type}, server_cert{cert, key, password}, use_ip_version, use_ssl_port:bool, usermac_expiry:int}, modified_time:num, msp_id, mxedge_mgmt{config_auto_revert:bool, fips_enabled:bool, mist_password, oob_ip_type, oob_ip_type6, root_password}, optic_port_config{*:{channelized:bool, speed}}, org_id, password_policy{enabled:bool, expiry_in_days:int, min_length:int, requires_special_char:bool, requires_two_factor_auth:bool}, pcap{bucket, max_pkt_len:int}, pcap_bucket_verified:bool, security{disable_local_ssh:bool, fips_zeroize_password, limit_ssh_access:bool}, simple_alert{arp_failure{client_count:int, duration:int, incident_count:int}, dhcp_failure{client_count:int, duration:int, incident_count:int}, dns_failure{client_count:int, duration:int, incident_count:int}}, ssr{auto_upgrade{channel, custom_versions{*:str}, enabled:bool, version}, conductor_hosts[], conductor_token, disable_stats:bool, proxy{disabled:bool, url}}, switch{auto_upgrade{custom_versions{*:str}, enabled:bool, snapshot:bool}}, switch_mgmt{ap_affinity_threshold:int, cli_banner, cli_idle_timeout:int, config_revert_timer:int, dhcp_option_fqdn:bool, disable_oob_down_alarm:bool, enable_hw_resource_monitor:bool, fips_enabled:bool, local_accounts{*:{password, role}}, mxedge_proxy_host, mxedge_proxy_port{}, protect_re{allowed_services[], custom[]{…}, enabled:bool, hit_count:bool, trusted_hosts[]}, radius{auth_servers[]{…}, auth_servers_retries:int, auth_servers_timeout:int, enabled:bool, network, use_different_radius:bool}, remove_existing_configs:bool, root_password, tacacs{acct_servers[]{…}, default_role, enabled:bool, network, tacplus_servers[]{…}}, use_mxedge_proxy:bool}, switch_updown_threshold:int, synthetic_test{aggressiveness, custom_probes{*:{aggressiveness, target, threshold:int, type}}, disabled:bool, lan_networks[]{networks[], probes[]}, vlans[]{custom_test_urls[], disabled:bool, probes[], vlan_ids[]{…}}, wan_speedtest{disabled:bool, time_of_day}}, tags[], ui_idle_timeout:int, ui_no_tracking:bool, vpn_options{as_base:int, enable_ipv6:bool, st_subnet}, wan_pma{enabled:bool}, wired_pma{enabled:bool}, wireless_pma{enabled:bool}}
```

### Orgs Site Templates

```
GET /orgs/{org_id}/sitetemplates — listOrgSiteTemplates
  q: limit:int, page:int
  → []{alarmtemplate_id, aptemplate_id, auto_upgrade{day_of_week, enabled:bool, time_of_day, version}, gatewaytemplate_id, name, networktemplate_id, rftemplate_id, routertemplate_id, secpolicy_id, sitegroup_ids[], vars{*:str}}
GET /orgs/{org_id}/sitetemplates/{sitetemplate_id} — getOrgSiteTemplate
  → {alarmtemplate_id, aptemplate_id, auto_upgrade{day_of_week, enabled:bool, time_of_day, version}, gatewaytemplate_id, name, networktemplate_id, rftemplate_id, routertemplate_id, secpolicy_id, sitegroup_ids[], vars{*:str}}
```

### Orgs Sitegroups

```
GET /orgs/{org_id}/sitegroups — listOrgSiteGroups
  q: limit:int, page:int
  → []{created_time:num, id, modified_time:num, name, org_id, site_ids[]}
GET /orgs/{org_id}/sitegroups/{sitegroup_id} — getOrgSiteGroup
  → {created_time:num, id, modified_time:num, name, org_id, site_ids[]}
```

### Orgs Sites

```
GET /orgs/{org_id}/sites — listOrgSites
  q: limit:int, page:int
  → []{address, alarmtemplate_id, aptemplate_id, country_code, created_time:num, gatewaytemplate_id, id, latlng{lat:num, lng:num}, modified_time:num, name, networktemplate_id, notes, org_id, rftemplate_id, routertemplate_id, secpolicy_id, sitegroup_ids[], sitetemplate_id, timezone, tzoffset:int}
GET /orgs/{org_id}/sites/count — countOrgSites
  q: distinct, start, end, duration, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /orgs/{org_id}/sites/search — searchOrgSites
  q: analytic_enabled:bool, app_waking:bool, asset_enabled:bool, auto_upgrade_enabled:bool, auto_upgrade_version, country_code, honeypot_enabled:bool, id, locate_unconnected:bool, mesh_enabled:bool, name, rogue_enabled:bool, remote_syslog_enabled:bool, rtsa_enabled:bool, vna_enabled:bool, wifi_enabled:bool, limit:int, start, end, duration, sort, search_after
  → {end:int, limit:int, next, results[]{auto_upgrade_enabled:bool, auto_upgrade_version, country_code, honeypot_enabled:bool, id, name, org_id, site_id, timestamp:num, timezone, vna_enabled:bool, wifi_enabled:bool}, start:int, total:int}
```

### Orgs SLEs

```
GET /orgs/{org_id}/insights/sites-sle — getOrgSitesSle
  q: sle=wan|wifi|wired, start, end, duration, interval, limit:int, page:int
  → {end:num, interval:int, limit:int, page:int, results[]{application_health:num, gateway-health:num, num_clients:num, num_gateways:num, site_id, wan-link-health:num}, start:num, total:int}
GET /orgs/{org_id}/insights/{metric} — getOrgSle
  q: sle, duration, interval, start, end
  → {end:int, interval:int, limit:int, results[]{}, start:int}
```

### Orgs SSO

```
GET /orgs/{org_id}/ssos — listOrgSsos
  q: limit:int, page:int
  → []{created_time:num, custom_logout_url, default_role, domain, group_filter, id, idp_cert, idp_sign_algo, idp_sso_url, idp_type, ignore_unmatched_roles:bool, issuer, ldap_base_dn, ldap_bind_dn, ldap_bind_password, ldap_cacerts[], ldap_client_cert, ldap_client_key, ldap_group_attr, ldap_group_dn, ldap_resolve_groups:bool, ldap_server_hosts[], ldap_type, ldap_user_filter, member_filter, modified_time:num, msp_id, mxedge_proxy{acct_servers[]{…}, auth_servers[]{…}, mxcluster_id, operator_name, proxy_hosts[], ssids[]}, name, nameid_format, oauth_cc_client_id, oauth_cc_client_secret, oauth_discovery_url, oauth_ping_identity_region, oauth_provider_domain, oauth_ropc_client_id, oauth_ropc_client_secret, oauth_tenant_id, oauth_type, openroaming_ssids[], openroaming_wba_client_cert, openroaming_wba_client_key, org_id, role_attr_extraction, role_attr_from, scim_enabled:bool, scim_secret_token, site_id}
GET /orgs/{org_id}/ssos/{sso_id} — getOrgSso
  → {created_time:num, custom_logout_url, default_role, domain, group_filter, id, idp_cert, idp_sign_algo, idp_sso_url, idp_type, ignore_unmatched_roles:bool, issuer, ldap_base_dn, ldap_bind_dn, ldap_bind_password, ldap_cacerts[], ldap_client_cert, ldap_client_key, ldap_group_attr, ldap_group_dn, ldap_resolve_groups:bool, ldap_server_hosts[], ldap_type, ldap_user_filter, member_filter, modified_time:num, msp_id, mxedge_proxy{acct_servers[]{host, port:int, secret}, auth_servers[]{host, port:int, require_message_authenticator:bool, retry:int, secret, timeout:int}, mxcluster_id, operator_name, proxy_hosts[], ssids[]}, name, nameid_format, oauth_cc_client_id, oauth_cc_client_secret, oauth_discovery_url, oauth_ping_identity_region, oauth_provider_domain, oauth_ropc_client_id, oauth_ropc_client_secret, oauth_tenant_id, oauth_type, openroaming_ssids[], openroaming_wba_client_cert, openroaming_wba_client_key, org_id, role_attr_extraction, role_attr_from, scim_enabled:bool, scim_secret_token, site_id}
GET /orgs/{org_id}/ssos/{sso_id}/failures — listOrgSsoLatestFailures
  q: start, end, duration, limit:int, page:int
  → {results[]{detail, saml_assertion_xml, timestamp:num}}
GET /orgs/{org_id}/ssos/{sso_id}/metadata — getOrgSamlMetadata
  → {acs_url, entity_id, logout_url, metadata, scim_base_url}
GET /orgs/{org_id}/ssos/{sso_id}/metadata.xml — downloadOrgSamlMetadata
  → str
```

### Orgs SSO Roles

```
GET /orgs/{org_id}/ssoroles — listOrgSsoRoles
  q: limit:int, page:int
  → []{created_time:num, for_site:bool, id, modified_time:num, msp_id, name, org_id, privileges[]{org_id, role, scope, site_id, sitegroup_id, view, views[]}}
GET /orgs/{org_id}/ssoroles/{ssorole_id} — getOrgSsoRole
  → {created_time:num, for_site:bool, id, modified_time:num, msp_id, name, org_id, privileges[]{org_id, role, scope, site_id, sitegroup_id, view, views[]}}
```

### Orgs Stats

```
GET /orgs/{org_id}/stats — getOrgStats
  → {alarmtemplate_id, allow_mist:bool, created_time:num, id, modified_time:num, msp_id, name, num_devices:int, num_devices_connected:int, num_devices_disconnected:int, num_inventory:int, num_sites:int, orggroup_ids[], session_expiry:int, sle[]{path, user_minutes{ok:num, total:num}}}
```

### Orgs Stats - Assets

```
GET /orgs/{org_id}/stats/assets — listOrgAssetsStats
  q: start, end, duration, limit:int, page:int
  → []{_ttl:int, altbeacon_major:int, altbeacon_minor:int, altbeacon_uuid, battery_percent:int, battery_voltage:num, beam:int, by, device_id, device_name, duration:int, eddystone_uid_instance, eddystone_uid_namespace, eddystone_url_url, ibeacon_major:int, ibeacon_minor:int, ibeacon_uuid, id, last_seen:num, mac, manufacture, map_id, mfg_company_id:int, mfg_data, name, rssi:int, rssizones[]{id, since:num}, service_packets[]{data, last_rx_time:int, rx_cnt:int, uuid}, temperature:num, x:num, y:num, zones[]{id, since:num}}
GET /orgs/{org_id}/stats/assets/count — countOrgAssetsByDistanceField
  q: distinct, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /orgs/{org_id}/stats/assets/search — searchOrgAssets
  q: site_id, mac, device_name, name, map_id, ibeacon_uuid, ibeacon_major, ibeacon_minor, altbeacon_uuid, altbeacon_major, altbeacon_minor, eddystone_uid_namespace, eddystone_uid_instance, eddystone_url, by, ap_mac, beam:int, rssi:int, limit:int, start, end, duration, sort, search_after
  → {end:int, limit:int, next, results[]{_ttl:int, altbeacon_major:int, altbeacon_minor:int, altbeacon_uuid, battery_percent:int, battery_voltage:num, beam:int, by, device_id, device_name, duration:int, eddystone_uid_instance, eddystone_uid_namespace, eddystone_url_url, ibeacon_major:int, ibeacon_minor:int, ibeacon_uuid, id, last_seen:num, mac, manufacture, map_id, mfg_company_id:int, mfg_data, name, rssi:int, rssizones[]{id, since:num}, service_packets[]{data, last_rx_time:int, rx_cnt:int, uuid}, temperature:num, x:num, y:num, zones[]{id, since:num}}, start:int, total:int}
```

### Orgs Stats - BGP Peers

```
GET /orgs/{org_id}/stats/bgp_peers/count — countOrgBgpStats
  q: state, distinct, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /orgs/{org_id}/stats/bgp_peers/search — searchOrgBgpStats
  q: mac, neighbor_mac, site_id, vrf_name, limit:int, start, end, duration, sort, search_after
  → {end:num, limit:int, next, results[]{evpn_overlay:bool, flap_count:int, for_overlay:bool, local_as{}, mac, model, neighbor, neighbor_as{}, neighbor_mac, node, org_id, router_id, rx_pkts:int, rx_routes:int, site_id, state, timestamp:num, tx_pkts:int, tx_routes:int, up:bool, uptime:int, vrf_name}, start:num, total:int}
```

### Orgs Stats - Devices

```
GET /orgs/{org_id}/stats/devices — listOrgDevicesStats
  q: type=all|ap|switch|gateway, status, site_id, mac, evpntopo_id, evpn_unused, fields, start, end, duration, limit:int, page:int
  → []{antenna_select, ap_redundancy{modules{*:{…}}, num_aps:int, num_aps_with_switch_redundancy:int}, arp_table_stats{arp_table_count:int, max_entries_supported:int}, auto_placement{info{…}, recommended_anchor:bool, status, status_detail, x:num, x_m:num, y:num, y_m:num}, auto_upgrade_stat{lastcheck:int}, bgp_peers[]{evpn_overlay:bool, for_overlay:bool, local_as{…}, neighbor, neighbor_as{…}, neighbor_mac, node, rx_pkts:int, rx_routes:int, state, timestamp:num, tx_pkts:int, tx_routes:int, up:bool, uptime:int, vrf_name}, ble_stat{beacon_enabled:bool, beacon_rate:int, eddystone_uid_enabled:bool, eddystone_uid_freq_msec:int, eddystone_uid_instance, eddystone_uid_namespace, eddystone_url_enabled:bool, eddystone_url_freq_msec:int, eddystone_url_url, ibeacon_enabled:bool, ibeacon_freq_msec:int, ibeacon_major:int, ibeacon_minor:int, ibeacon_uuid, major:int, minors[]:int, power:int, rx_bytes:int, rx_pkts:int, tx_bytes:int, tx_pkts:int, tx_resets:int, uuid}, cert_expiry:int, clients[]{device_mac, hostname, mac, port_id}, clients_stats{total{…}}, cluster_config{configuration, control_link_info{…}, ethernet_connection[]{…}, fabric_link_info{…}, last_status_change_reason, operational, primary_node_health, redundancy_group_information[]{…}, secondary_node_health, status}, cluster_stat{state}, conductor_name, config_reverted:bool, config_status, config_timestamp:int, config_version:int, cpu2_stat{idle:num, interrupt:num, load_avg[]:num, system:num, usage:num, user:num}, cpu_stat{idle:num, interrupt:num, load_avg[]:num, system:num, usage:num, user:num}, cpu_system:int, cpu_user:int, cpu_util:int, created_time:num, deviceprofile_id, deviceprofile_name, dhcpd2_stat{*:{num_ips:int, num_leased:int}}, dhcpd_stat{*:{num_ips:int, num_leased:int}}, env_stat{accel_x:num, accel_y:num, accel_z:num, ambient_temp:int, attitude:int, cpu_temp:int, humidity:int, magne_x:num, magne_y:num, magne_z:num, pressure:num, vcore_voltage:int}, esl_stat{channel:int, connected:bool, ip, mac, product_id, type, up:bool, vendor_id}, evpntopo_id, expiring_certs{*:int}, ext_ip, fw_versions_outofsync:bool, fwupdate{progress:int, status, status_id:int, timestamp:num, will_retry:bool}, gps_stat{accuracy:num, altitude:num, latitude:num, longitude:num, src, timestamp:num}, has_pcap:bool, hostname, hw_rev, id, if2_stat{*:{address_mode, ips[], nat_addresses[], network_name, port_id, port_usage, redundancy_state, rx_bytes:int, rx_pkts:int, servp_info{…}, tx_bytes:int, tx_pkts:int, up:bool, vlan:int, wan_name, wan_type}}, if_stat{*:{address_mode, ips[], nat_addresses[], network_name, port_id, port_usage, redundancy_state, rx_bytes:int, rx_pkts:int, servp_info{…}, tx_bytes:int, tx_pkts:int, up:bool, vlan:int, wan_name, wan_type}}, inactive_wired_vlans[]:int, iot_stat{*:{value:int}}, ip, ip2_stat{dhcp_server, dns[], dns_suffix[], gateway, gateway6, ip, ip6, ips{*:str}, netmask, netmask6}, ip_config{dns[], dns_suffix[], gateway, gateway6, ip, ip6, mtu:int, netmask, netmask6, type, type6, vlan_id:int}, ip_stat{dhcp_server, dns[], dns_suffix[], gateway, gateway6, ip, ip6, ips{*:str}, netmask, netmask6}, is_ha:bool, l2tp_stat{*:{sessions[]{…}, state, uptime:int, wxtunnel_id}}, last_seen:num, last_trouble{code, timestamp:num}, led{brightness:int, enabled:bool}, lldp_stat{chassis_id, lldp_med_supported:bool, mgmt_addr, mgmt_addrs[], port_desc, port_id, power_allocated:num, power_avail:int, power_budget:int, power_constrained:bool, power_draw:num, power_needed:int, power_opmode, power_request_count:int, power_requested:num, power_src, power_srcs[], system_desc, system_name}, lldp_stats{*:{chassis_id, lldp_med_supported:bool, mgmt_addr, mgmt_addrs[], port_desc, port_id, power_allocated:num, power_avail:int, power_budget:int, power_constrained:bool, power_draw:num, power_needed:int, power_opmode, power_request_count:int, power_requested:num, power_src, power_srcs[], system_desc, system_name}}, locating:bool, locked:bool, mac, mac_table_stats{mac_table_count:int, max_mac_entries_supported:int}, map_id, mem_total_kb:int, mem_used_kb:int, memory2_stat{usage:num}, memory_stat{usage:num}, mesh_downlinks{*:{band, channel:int, idle_time:int, last_seen:num, proto, rssi:int, rx_bps:int, rx_bytes:int, rx_packets:int, rx_rate:num, rx_retries:int, site_id, snr:int, tx_bps:int, tx_bytes:int, tx_packets:int, tx_rate:num, tx_retries:int}}, mesh_uplink{band, channel:int, idle_time:int, last_seen:num, proto, rssi:int, rx_bps:int, rx_bytes:int, rx_packets:int, rx_rate:num, rx_retries:int, site_id, snr:int, tx_bps:int, tx_bytes:int, tx_packets:int, tx_rate:num, tx_retries:int, uplink_ap_id}, model, modified_time:num, module2_stat[]{backup_version, bios_version, boot_partition, cpld_version, fans[]{…}, fpga_version, last_seen:num, locating:bool, mac, memory_stat{…}, model, network_resources[]{…}, optics_cpld_version, pending_version, poe{…}, poe_version, power_cpld_version, psus[]{…}, re_fpga_version, recovery_version, serial, status, temperatures[]{…}, tmc_fpga_version, uboot_version, uptime:int, vc_links[]{…}, vc_mode, vc_role, vc_state, version}, module_stat[]{backup_version, bios_version, boot_partition, cpld_version, fans[]{…}, fpga_version, last_seen:num, locating:bool, mac, memory_stat{…}, model, network_resources[]{…}, optics_cpld_version, pending_version, poe{…}, poe_version, power_cpld_version, psus[]{…}, re_fpga_version, recovery_version, serial, status, temperatures[]{…}, tmc_fpga_version, uboot_version, uptime:int, vc_links[]{…}, vc_mode, vc_role, vc_state, version}, mount, name, node_name, notes, num_clients:int, num_wlans:int, org_id, port_stat{*:{full_duplex:bool, rx_bytes:int, rx_errors:int, rx_peak_bps:int, rx_pkts:int, speed:int, tx_bytes:int, tx_peak_bps:int, tx_pkts:int, up:bool}}, ports[]{active:bool, auth_state, disabled:bool, for_site:bool, full_duplex:bool, jitter:num, latency:num, loss:num, lte_iccid, lte_imei, lte_imsi, mac_count:int, mac_limit:int, neighbor_mac, neighbor_port_desc, neighbor_system_name, poe_disabled:bool, poe_mode, poe_on:bool, port_id, port_ips[], port_mac, port_usage, power_draw:num, rx_bcast_pkts:int, rx_bps:int, rx_bytes:int, rx_errors:int, rx_mcast_pkts:int, rx_pkts:int, speed:int, stp_role, stp_state, tx_bcast_pkts:int, tx_bps:int, tx_bytes:int, tx_errors:int, tx_mcast_pkts:int, tx_pkts:int, type, unconfigured:bool, up:bool, xcvr_model, xcvr_part_number, xcvr_serial}, power_budget:int, power_constrained:bool, …+34}
```

### Orgs Stats - Marvis Clients

```
GET /orgs/{org_id}/stats/marvisclients/count — countOrgMarvisClientsStats
  q: distinct, device_id, wifi_mac, wifi_ip, hostname, model, mfg, serial, os_type, os_version, limit:int, start, end, duration
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /orgs/{org_id}/stats/marvisclients/search — searchOrgMarvisClientsStats
  q: device_id, wifi_mac, wifi_ip, hostname, model, mfg, serial, os_type, os_version, limit:int, start, end, duration
  → {limit:int, results[]{battery_charging:bool, battery_level:int, cpu_background:num, cpu_idle:num, cpu_system:num, cpu_user:num, device_id, hostname, location{map_id, site_id, timestamp:int, x:num, y:num}, memory_total:int, memory_usage:int, mfg, model, org_id, os_type, os_version, serial, storage_total:int, storage_usage:int, timestamp:int, wifi_band, wifi_bssid, wifi_channel:int, wifi_ip, wifi_mac, wifi_rssi:int, wifi_ssid}, total:int}
```

### Orgs Stats - MxEdges

```
GET /orgs/{org_id}/stats/mxedges — listOrgMxEdgesStats
  q: for_site=any|true|false, start, end, duration, limit:int, page:int
  → []{cpu_stat{cpus{*:{…}}, idle:int, interrupt:int, system:int, usage:int, user:int}, created_time:num, drop_stat{drop_ip4_must_fragment:int, drop_ipsec_no_sa:int, drop_ipsec_unknown_spi:int, drop_l2tp_no_session:int, drop_protected_svi:int, drop_vlan_not_on_port:int}, fips_enabled:bool, for_site:bool, fwupdate{progress:int, status, status_id:int, timestamp:num, will_retry:bool}, id, idrac_version, inactive_vlan_strs{l2tp[], wired[]}, ip_stat{ip, ip6, ips{*:str}, macs{*:str}, netmask, netmask6}, kernel_abi, kernel_version, lag_stat{*:{active_ports[]}}, last_seen:num, mac, magic, memory_stat{active:int, available:int, buffers:int, cached:int, free:int, inactive:int, swap_cached:int, swap_free:int, swap_total:int, total:int, usage:int}, model, modified_time:num, mxagent_registered:bool, mxcluster_id, name, num_tunnels:int, oob_ip_config{autoconf6:bool, dhcp6:bool, dns[], gateway, gateway6, ip, ip6, netmask, netmask6, type, type6}, oob_ip_stat{dns[], full_duplex:bool, gateway, gateway6, ifname, ip, ip6, lldp_nd[]{…}, mac, mtu:int, netmask, netmask6, rx_bytes:int, rx_dropped:int, rx_errors:int, rx_multicast:int, rx_pkts:int, speed:int, tx_bytes:int, tx_dropped:int, tx_errors:int, tx_pkts:int, type, type6}, org_id, port_stat{*:{full_duplex:bool, lacp{…}, lldp_stats{…}, mac, rx_bytes:int, rx_errors:int, rx_pkts:int, sfp{…}, speed:int, state, tx_bytes:int, tx_errors:int, tx_pkts:int, up:bool}}, serial, service_stat{*:{ext_ip, last_seen:num, package_state, package_version, running_state, uptime:int}}, services[], site_id, status, tunterm_ip_config{gateway, ip, netmask}, tunterm_mac, tunterm_port_config{downstream_ports[], separate_upstream_downstream:bool, upstream_ports[]}, tunterm_registered:bool, tunterm_stat{monitoring_failed:bool}, uptime:int, virtualization_type}
GET /orgs/{org_id}/stats/mxedges/{mxedge_id} — getOrgMxEdgeStats
  q: for_site:bool
  → {cpu_stat{cpus{*:{idle:num, interrupt:num, load_avg[]:num, system:num, usage:num, user:num}}, idle:int, interrupt:int, system:int, usage:int, user:int}, created_time:num, drop_stat{drop_ip4_must_fragment:int, drop_ipsec_no_sa:int, drop_ipsec_unknown_spi:int, drop_l2tp_no_session:int, drop_protected_svi:int, drop_vlan_not_on_port:int}, fips_enabled:bool, for_site:bool, fwupdate{progress:int, status, status_id:int, timestamp:num, will_retry:bool}, id, idrac_version, inactive_vlan_strs{l2tp[], wired[]}, ip_stat{ip, ip6, ips{*:str}, macs{*:str}, netmask, netmask6}, kernel_abi, kernel_version, lag_stat{*:{active_ports[]}}, last_seen:num, mac, magic, memory_stat{active:int, available:int, buffers:int, cached:int, free:int, inactive:int, swap_cached:int, swap_free:int, swap_total:int, total:int, usage:int}, model, modified_time:num, mxagent_registered:bool, mxcluster_id, name, num_tunnels:int, oob_ip_config{autoconf6:bool, dhcp6:bool, dns[], gateway, gateway6, ip, ip6, netmask, netmask6, type, type6}, oob_ip_stat{dns[], full_duplex:bool, gateway, gateway6, ifname, ip, ip6, lldp_nd[]{capabilities, chassis_id, link, port_desc, port_id, system_name}, mac, mtu:int, netmask, netmask6, rx_bytes:int, rx_dropped:int, rx_errors:int, rx_multicast:int, rx_pkts:int, speed:int, tx_bytes:int, tx_dropped:int, tx_errors:int, tx_pkts:int, type, type6}, org_id, port_stat{*:{full_duplex:bool, lacp{mux_state, rx_lacpdu:int, rx_state, tx_lacpdu:int}, lldp_stats{chassis_id, mgmt_addr, port_desc, port_id, system_desc, system_name}, mac, rx_bytes:int, rx_errors:int, rx_pkts:int, sfp{codes, mbps:int, part_no, serial_no, type:int, vendor}, speed:int, state, tx_bytes:int, tx_errors:int, tx_pkts:int, up:bool}}, serial, service_stat{*:{ext_ip, last_seen:num, package_state, package_version, running_state, uptime:int}}, services[], site_id, status, tunterm_ip_config{gateway, ip, netmask}, tunterm_mac, tunterm_port_config{downstream_ports[], separate_upstream_downstream:bool, upstream_ports[]}, tunterm_registered:bool, tunterm_stat{monitoring_failed:bool}, uptime:int, virtualization_type}
```

### Orgs Stats - Ospf

```
GET /orgs/{org_id}/stats/ospf_peers/count — countOrgOspfStats
  q: distinct=site_id|org_id|mac|peer_ip|port_id|state|vrf_name, state, start, end, limit:int, sort, search_after
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /orgs/{org_id}/stats/ospf_peers/search — searchOrgOspfStats
  q: site_id, mac, vrf_name, peer_ip, start, end, limit:int, sort, search_after
  → {end:int, limit:int, next, results[]{dead_time:int, mac, neighbor, neighbor_id, org_id, peer_ip, port_id, priority:int, site_id, state, timestamp:num, up:bool, vrf_name}, start:int, total:int}
```

### Orgs Stats - Other Devices

```
GET /orgs/{org_id}/stats/otherdevices/{device_mac} — getOrgOtherDeviceStats
  → {cached_stats:bool, config_status, connected_devices{*:{mac, name, port_id, type}}, interfaces{*:{bytes_in:int, bytes_out:int, carrier, imei, imsi, ip, link:bool, mode, mtu:int, rsrp:num, rsrq:num, rssi:int, service_mode, sinr:num, state, type, uptime:int}}, last_config:int, last_seen:num, lldp_enabled:bool, mac, status, uptime:int, vendor, vendor_specific{interfaces{*:{bytes_in:int, bytes_out:int, carrier, display_name, imei, imsi, ip, link:bool, mode, mtu:int, port_parent, rsrp:num, rsrq:num, rssi:int, service_mode, sinr:num, state, type, uptime:int}}, target_version}, version}
```

### Orgs Stats - Ports

```
GET /orgs/{org_id}/stats/ports/count — countOrgSwOrGwPorts
  q: distinct, full_duplex:bool, mac, neighbor_mac, neighbor_port_desc, neighbor_system_name, poe_disabled:bool, poe_mode, poe_on:bool, port_id, port_mac, power_draw:num, tx_pkts:int, rx_pkts:int, rx_bytes:int, tx_bps:int, rx_bps:int, tx_mcast_pkts:int, tx_bcast_pkts:int, rx_mcast_pkts:int, rx_bcast_pkts:int, speed:int, stp_state=|blocking|disabled|forwarding|learning|listening, stp_role=|alternate|backup|designated|disabled|root|root-prevented, auth_state=|authenticated|authenticating|held|init, up:bool, site_id, start, end, duration, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /orgs/{org_id}/stats/ports/search — searchOrgSwOrGwPorts
  q: device_type, auth_state=|authenticated|authenticating|held|init, full_duplex:bool, lte_imsi, lte_iccid, lte_imei, mac, neighbor_mac, neighbor_port_desc, neighbor_system_name, poe_disabled:bool, poe_mode, poe_on:bool, poe_priority=low|high, port_id, port_mac, speed:int, stp_state=|blocking|disabled|forwarding|learning|listening, stp_role=|alternate|backup|designated|disabled|root|root-prevented, up:bool, xcvr_part_number, limit:int, sort, search_after
  → {end:int, limit:int, next, results[]{active:bool, auth_state, disabled:bool, for_site:bool, full_duplex:bool, jitter:num, last_flapped:num, latency:num, loss:num, lte_iccid, lte_imei, lte_imsi, mac, mac_count:int, mac_limit:int, neighbor_mac, neighbor_port_desc, neighbor_system_name, org_id, poe_disabled:bool, poe_mode, poe_on:bool, poe_priority, port_id, port_ips[], port_mac, port_usage, power_draw:num, rx_bcast_pkts:int, rx_bps:int, rx_bytes:int, rx_errors:int, rx_mcast_pkts:int, rx_pkts:int, site_id, speed:int, stp_role, stp_state, tx_bcast_pkts:int, tx_bps:int, tx_bytes:int, tx_errors:int, tx_mcast_pkts:int, tx_pkts:int, type, unconfigured:bool, up:bool, uplink:bool, xcvr_model, xcvr_part_number, xcvr_serial}, start:int, total:int}
```

### Orgs Stats - Sites

```
GET /orgs/{org_id}/stats/sites — listOrgSiteStats
  q: limit:int, page:int
  → []{address, alarmtemplate_id, analyticEnabled:bool, aptemplate_id, country_code, created_time:num, engagementEnabled:bool, gatewaytemplate_id, id, lat:num, latlng{lat:num, lng:num}, lng:num, modified_time:num, msp_id, name, networktemplate_id, notes, num_ap:int, num_ap_connected:int, num_clients:int, num_devices:int, num_devices_connected:int, num_gateway:int, num_gateway_connected:int, num_switch:int, num_switch_connected:int, org_id, rftemplate_id, secpolicy_id, sitegroup_ids[], sitetemplate_id, timezone, tzoffset:int}
```

### Orgs Stats - Tunnels

```
GET /orgs/{org_id}/stats/tunnels/count — countOrgTunnelsStats
  q: distinct, type=wan|wxtunnel, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /orgs/{org_id}/stats/tunnels/search — searchOrgTunnelsStats
  q: mxcluster_id, site_id, wxtunnel_id, ap, mac, node, peer_ip, peer_host, ip, tunnel_name, protocol, auth_algo, encrypt_algo, ike_version, up, type=wan|wxtunnel, limit:int, start, end, duration, sort, search_after
  → {end:int, limit:int, next, results[]{ap, auth_algo, encrypt_algo, for_site:bool, fwupdate{progress:int, status, status_id:int, timestamp:num, will_retry:bool}, ike_version, ip, last_event, last_seen:num, mac, mtu:int, mxcluster_id, mxedge_id, mxtunnel_id, node, org_id, peer_host, peer_ip, peer_mxedge_id, priority, protocol, remote_ip, remote_port:int, rx_bytes:int, rx_pkts:int, sessions[]{local_sid:int, remote_id, remote_sid:int, state}, site_id, start_time:int, state, tunnel_name, tx_bytes:int, tx_pkts:int, up:bool, uptime:int, wan_name}, start:int, total:int}
```

### Orgs Stats - VPN Peers

```
GET /orgs/{org_id}/stats/vpn_peers/count — countOrgPeerPathStats
  q: distinct, start, end, duration, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /orgs/{org_id}/stats/vpn_peers/search — searchOrgPeerPathStats
  q: mac, site_id, type, limit:int, start, end, duration, sort, search_after
  → {end:num, limit:int, next, results[]{is_active:bool, jitter:num, last_seen:num, latency:num, loss:num, mac, mos:num, mtu:int, org_id, peer_mac, peer_port_id, peer_router_name, peer_site_id, port_id, router_name, site_id, type, up:bool, uptime:int}, start:num, total:int}
```

### Orgs Stats - VTEP Peers

```
GET /orgs/{org_id}/stats/vtep_peers/count — countOrgVtepStats
  q: distinct=ip|mac|peer_ip|peer_mac|site_id, start, end, duration, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /orgs/{org_id}/stats/vtep_peers/search — searchOrgVtepStats
  q: site_id, mac, ip, peer_ip, peer_mac, limit:int, start, end, duration, sort, search_after
  → {end:num, limit:int, next, results[]{ip, mac, org_id, peer_ip, peer_mac, rx_bytes:int, rx_pkts:int, site_id, timestamp:num, tx_bytes:int, tx_pkts:int}, start:num, total:int}
```

### Orgs Tickets

```
GET /orgs/{org_id}/tickets — listOrgTickets
  q: start, end, duration
  → []{case_number, comments[]{attachment_ids[], attachments[]{…}, author, comment, created_at:int}, created_at:int, id, requester, requester_email, status, subject, type, updated_at:int}
GET /orgs/{org_id}/tickets/count — countOrgTickets
  q: distinct=status|type, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /orgs/{org_id}/tickets/{ticket_id} — getOrgTicket
  q: start, end, duration
  → {case_number, comments[]{attachment_ids[], attachments[]{content_type, content_url, created_at:int, file_name, id, size_in_bytes:int}, author, comment, created_at:int}, created_at:int, id, requester, requester_email, status, subject, type, updated_at:int}
GET /orgs/{org_id}/tickets/{ticket_id}/attachments/{attachment_id} — GetOrgTicketAttachment
  q: start, end, duration
  → {content_url}
```

### Orgs UI Settings

```
GET /orgs/{org_id}/uisettings — listOrgUiSettings
  → []{created_time:num, description, for_site:bool, id, isCustomDataboard:bool, modified_time:num, name, org_id, purpose, site_id, tiles[]{description, id, isAutoTitle:bool, name, nl_query, position{…}}}
GET /orgs/{org_id}/uisettings/{uisetting_id} — getOrgUiSetting
  → {created_time:num, description, for_site:bool, id, isCustomDataboard:bool, modified_time:num, name, org_id, purpose, site_id, tiles[]{description, id, isAutoTitle:bool, name, nl_query, position{col:int, colSpan:int, row:int, rowSpan:int}}}
```

### Orgs User MACs

```
GET /orgs/{org_id}/usermacs/count — countOrgUserMacs
  q: distinct*=mac|name|labels|org_id, limit:int, start, end
  → {end:int, limit:int, results[]{id, labels[], mac, name, notes, radius_group, site_ids[], vlan}, start:int, total:int}
GET /orgs/{org_id}/usermacs/search — searchOrgUserMacs
  q: mac, labels:array, limit:int, page:int, sort
  → []{id, labels[], mac, name, notes, radius_group, site_ids[], vlan}
GET /orgs/{org_id}/usermacs/{usermac_id} — getOrgUserMac
  → {id, labels[], mac, name, notes, radius_group, site_ids[], vlan}
```

### Orgs Vars

```
GET /orgs/{org_id}/vars/count — countOrgVars
  q: distinct=site_id|src|var, site_id, var, src=deviceprofile|site, start, end, duration, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /orgs/{org_id}/vars/search — searchOrgVars
  q: site_id, var, src=deviceprofile|site, limit:int, sort, search_after
  → {end:int, limit:int, next, results[]{created_time:num, modified_time:num, org_id, site_id, src, var}, start:int, total:int}
```

### Orgs VPNs

```
GET /orgs/{org_id}/vpns — listOrgVpns
  q: limit:int, page:int
  → []{created_time:num, id, modified_time:num, name, org_id, path_selection{strategy}, paths{*:{bfd_profile, bfd_use_tunnel_mode:bool, ip, peer_paths{*:{…}}, pod:int, traffic_shaping{…}}}, type}
GET /orgs/{org_id}/vpns/{vpn_id} — getOrgVpn
  → {created_time:num, id, modified_time:num, name, org_id, path_selection{strategy}, paths{*:{bfd_profile, bfd_use_tunnel_mode:bool, ip, peer_paths{*:{preference:int}}, pod:int, traffic_shaping{class_percentage[]:int, enabled:bool, max_tx_kbps:int}}}, type}
```

### Orgs Webhooks

```
GET /orgs/{org_id}/webhooks — listOrgWebhooks
  q: limit:int, page:int
  → []{assetfilter_ids[], created_time:num, default_action, enabled:bool, for_site:bool, headers{*:str}, id, modified_time:num, name, oauth2_client_id, oauth2_client_secret, oauth2_grant_type, oauth2_password, oauth2_scopes[], oauth2_token_url, oauth2_username, org_id, rules{*:array}, secret, single_event_per_message:bool, site_id, splunk_token, topics[], type, url, verify_cert:bool}
GET /orgs/{org_id}/webhooks/{webhook_id} — getOrgWebhook
  → {assetfilter_ids[], created_time:num, default_action, enabled:bool, for_site:bool, headers{*:str}, id, modified_time:num, name, oauth2_client_id, oauth2_client_secret, oauth2_grant_type, oauth2_password, oauth2_scopes[], oauth2_token_url, oauth2_username, org_id, rules{*:array}, secret, single_event_per_message:bool, site_id, splunk_token, topics[], type, url, verify_cert:bool}
GET /orgs/{org_id}/webhooks/{webhook_id}/events/count — countOrgWebhooksDeliveries
  q: error, status_code:int, topic=alarms|audits|device-updowns|occupancy-alerts|ping, distinct=status|status_code|topic|webhook_id, start, end, duration, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /orgs/{org_id}/webhooks/{webhook_id}/events/search — searchOrgWebhooksDeliveries
  q: error, status_code:int, topic=alarms|audits|device-updowns|occupancy-alerts|ping, limit:int, start, end, duration, sort, search_after
  → {end:int, limit:int, next, results[]{error, id, org_id, req_headers, req_payload, req_url, resp_body, resp_headers, site_id, status, status_code:int, timestamp:num, topic, webhook_id}, start:int, total:int}
```

### Orgs WLAN Templates

```
GET /orgs/{org_id}/templates — listOrgTemplates
  q: limit:int, page:int
  → []{applies{org_id, site_ids[], sitegroup_ids[]}, created_time:num, deviceprofile_ids[], exceptions{site_ids[], sitegroup_ids[]}, filter_by_deviceprofile:bool, id, modified_time:num, name, org_id}
GET /orgs/{org_id}/templates/{template_id} — getOrgTemplate
  → {applies{org_id, site_ids[], sitegroup_ids[]}, created_time:num, deviceprofile_ids[], exceptions{site_ids[], sitegroup_ids[]}, filter_by_deviceprofile:bool, id, modified_time:num, name, org_id}
```

### Orgs Wlans

```
GET /orgs/{org_id}/wlans — listOrgWlans
  q: limit:int, page:int
  → []{acct_immediate_update:bool, acct_interim_interval:int, acct_servers[]{host, keywrap_enabled:bool, keywrap_format, keywrap_kek, keywrap_mack, port{…}, secret}, airwatch{api_key, console_url, enabled:bool, password, username}, allow_ipv6_ndp:bool, allow_mdns:bool, allow_ssdp:bool, ap_ids[], app_limit{apps{*:int}, enabled:bool, wxtag_ids{*:int}}, app_qos{apps{*:{…}}, enabled:bool, others[]{…}}, apply_to, arp_filter:bool, auth{anticlog_threshold:int, disable_gtk_rekey:bool, eap_reauth:bool, enable_beacon_protection:bool, enable_gcmp256:bool, enable_mac_auth:bool, key_idx:int, keys[], multi_psk_only:bool, owe, pairwise[], private_wlan:bool, psk, type, wep_as_secondary_auth:bool}, auth_server_selection, auth_servers[]{host, keywrap_enabled:bool, keywrap_format, keywrap_kek, keywrap_mack, port{…}, require_message_authenticator:bool, secret}, auth_servers_nas_id, auth_servers_nas_ip, auth_servers_retries:int, auth_servers_timeout:int, band, band_steer:bool, band_steer_force_band5:bool, bands[], block_blacklist_clients:bool, bonjour{additional_vlan_ids{…}, enabled:bool, services{*:{…}}}, cisco_cwa{allowed_hostnames[], allowed_subnets[], blocked_subnets[], enabled:bool}, client_limit_down{}, client_limit_down_enabled:bool, client_limit_up{}, client_limit_up_enabled:bool, coa_servers[]{disable_event_timestamp_check:bool, enabled:bool, ip, port{…}, secret}, created_time:num, disable_11ax:bool, disable_11be:bool, disable_ht_vht_rates:bool, disable_message_authenticator_check:bool, disable_uapsd:bool, disable_v1_roam_notify:bool, disable_v2_roam_notify:bool, disable_when_gateway_unreachable:bool, disable_when_mxtunnel_down:bool, disable_wmm:bool, dns_server_rewrite{enabled:bool, radius_groups{*:str}}, dtim:int, dynamic_psk{default_psk, default_vlan_id{…}, enabled:bool, force_lookup:bool, local_vlan_ids[]{…}, source}, dynamic_vlan{default_vlan_id{…}, default_vlan_ids[]{…}, enabled:bool, local_vlan_ids[]{…}, type, vlans{*:str}}, enable_ftm:bool, enable_local_keycaching:bool, enable_mlo:bool, enable_wireless_bridging:bool, enable_wireless_bridging_dhcp_tracking:bool, enabled:bool, fast_dot1x_timers:bool, for_site:bool, hide_ssid:bool, hostname_ie:bool, hotspot20{domain_name[], enabled:bool, nai_realms[], operators[], rcoi[], venue_name}, id, inject_dhcp_option_82{circuit_id, enabled:bool}, interface, isolation:bool, l2_isolation:bool, legacy_overds:bool, limit_bcast:bool, limit_probe_response:bool, max_idletime:int, max_num_clients:int, mist_nac{acct_interim_interval:int, auth_servers_retries:int, auth_servers_timeout:int, coa_enabled:bool, coa_port:int, enabled:bool, fast_dot1x_timers:bool, network, source_ip}, modified_time:num, msp_id, mxtunnel_id, mxtunnel_ids[], mxtunnel_name[], no_static_dns:bool, no_static_ip:bool, org_id, portal{allow_wlan_id_roam:bool, amazon_client_id, amazon_client_secret, amazon_email_domains[], amazon_enabled:bool, amazon_expire:int, auth, azure_client_id, azure_client_secret, azure_enabled:bool, azure_expire:int, azure_tenant_id, broadnet_password, broadnet_sid, broadnet_user_id, bypass_when_cloud_down:bool, clickatell_api_key, cross_site:bool, email_enabled:bool, enabled:bool, expire:int, external_portal_url, facebook_client_id, facebook_client_secret, facebook_email_domains[], facebook_enabled:bool, facebook_expire:int, forward:bool, forward_url, google_client_id, google_client_secret, google_email_domains[], google_enabled:bool, google_expire:int, gupshup_password, gupshup_userid, microsoft_client_id, microsoft_client_secret, microsoft_email_domains[], microsoft_enabled:bool, microsoft_expire:int, passphrase_enabled:bool, passphrase_expire:int, password, predefined_sponsors_enabled:bool, predefined_sponsors_hide_email:bool, privacy:bool, puzzel_password, puzzel_service_id, puzzel_username, smsMessageFormat, sms_enabled:bool, sms_expire:int, sms_provider, smsglobal_api_key, smsglobal_api_secret, smsglobal_sender, sponsor_auto_approve:bool, sponsor_email_domains[], sponsor_enabled:bool, sponsor_expire:int, sponsor_link_validity_duration{…}, sponsor_notify_all:bool, sponsor_status_notify:bool, sponsors{…}, sso_default_role, sso_forced_role, sso_idp_cert, sso_idp_sign_algo, sso_idp_sso_url, sso_issuer, sso_nameid_format, telstra_client_id, telstra_client_secret, twilio_auth_token, twilio_phone_number, twilio_sid}, portal_allowed_hostnames[], portal_allowed_subnets[], portal_api_secret, …+28}
GET /orgs/{org_id}/wlans/{wlan_id} — getOrgWLAN
  → {acct_immediate_update:bool, acct_interim_interval:int, acct_servers[]{host, keywrap_enabled:bool, keywrap_format, keywrap_kek, keywrap_mack, port{}, secret}, airwatch{api_key, console_url, enabled:bool, password, username}, allow_ipv6_ndp:bool, allow_mdns:bool, allow_ssdp:bool, ap_ids[], app_limit{apps{*:int}, enabled:bool, wxtag_ids{*:int}}, app_qos{apps{*:{dscp{…}, dst_subnet, src_subnet}}, enabled:bool, others[]{dscp{…}, dst_subnet, port_ranges, protocol, src_subnet}}, apply_to, arp_filter:bool, auth{anticlog_threshold:int, disable_gtk_rekey:bool, eap_reauth:bool, enable_beacon_protection:bool, enable_gcmp256:bool, enable_mac_auth:bool, key_idx:int, keys[], multi_psk_only:bool, owe, pairwise[], private_wlan:bool, psk, type, wep_as_secondary_auth:bool}, auth_server_selection, auth_servers[]{host, keywrap_enabled:bool, keywrap_format, keywrap_kek, keywrap_mack, port{}, require_message_authenticator:bool, secret}, auth_servers_nas_id, auth_servers_nas_ip, auth_servers_retries:int, auth_servers_timeout:int, band, band_steer:bool, band_steer_force_band5:bool, bands[], block_blacklist_clients:bool, bonjour{additional_vlan_ids{}, enabled:bool, services{*:{disable_local:bool, radius_groups[], scope}}}, cisco_cwa{allowed_hostnames[], allowed_subnets[], blocked_subnets[], enabled:bool}, client_limit_down{}, client_limit_down_enabled:bool, client_limit_up{}, client_limit_up_enabled:bool, coa_servers[]{disable_event_timestamp_check:bool, enabled:bool, ip, port{}, secret}, created_time:num, disable_11ax:bool, disable_11be:bool, disable_ht_vht_rates:bool, disable_message_authenticator_check:bool, disable_uapsd:bool, disable_v1_roam_notify:bool, disable_v2_roam_notify:bool, disable_when_gateway_unreachable:bool, disable_when_mxtunnel_down:bool, disable_wmm:bool, dns_server_rewrite{enabled:bool, radius_groups{*:str}}, dtim:int, dynamic_psk{default_psk, default_vlan_id{}, enabled:bool, force_lookup:bool, local_vlan_ids[]{}, source}, dynamic_vlan{default_vlan_id{}, default_vlan_ids[]{}, enabled:bool, local_vlan_ids[]{}, type, vlans{*:str}}, enable_ftm:bool, enable_local_keycaching:bool, enable_mlo:bool, enable_wireless_bridging:bool, enable_wireless_bridging_dhcp_tracking:bool, enabled:bool, fast_dot1x_timers:bool, for_site:bool, hide_ssid:bool, hostname_ie:bool, hotspot20{domain_name[], enabled:bool, nai_realms[], operators[], rcoi[], venue_name}, id, inject_dhcp_option_82{circuit_id, enabled:bool}, interface, isolation:bool, l2_isolation:bool, legacy_overds:bool, limit_bcast:bool, limit_probe_response:bool, max_idletime:int, max_num_clients:int, mist_nac{acct_interim_interval:int, auth_servers_retries:int, auth_servers_timeout:int, coa_enabled:bool, coa_port:int, enabled:bool, fast_dot1x_timers:bool, network, source_ip}, modified_time:num, msp_id, mxtunnel_id, mxtunnel_ids[], mxtunnel_name[], no_static_dns:bool, no_static_ip:bool, org_id, portal{allow_wlan_id_roam:bool, amazon_client_id, amazon_client_secret, amazon_email_domains[], amazon_enabled:bool, amazon_expire:int, auth, azure_client_id, azure_client_secret, azure_enabled:bool, azure_expire:int, azure_tenant_id, broadnet_password, broadnet_sid, broadnet_user_id, bypass_when_cloud_down:bool, clickatell_api_key, cross_site:bool, email_enabled:bool, enabled:bool, expire:int, external_portal_url, facebook_client_id, facebook_client_secret, facebook_email_domains[], facebook_enabled:bool, facebook_expire:int, forward:bool, forward_url, google_client_id, google_client_secret, google_email_domains[], google_enabled:bool, google_expire:int, gupshup_password, gupshup_userid, microsoft_client_id, microsoft_client_secret, microsoft_email_domains[], microsoft_enabled:bool, microsoft_expire:int, passphrase_enabled:bool, passphrase_expire:int, password, predefined_sponsors_enabled:bool, predefined_sponsors_hide_email:bool, privacy:bool, puzzel_password, puzzel_service_id, puzzel_username, smsMessageFormat, sms_enabled:bool, sms_expire:int, sms_provider, smsglobal_api_key, smsglobal_api_secret, smsglobal_sender, sponsor_auto_approve:bool, sponsor_email_domains[], sponsor_enabled:bool, sponsor_expire:int, sponsor_link_validity_duration{}, sponsor_notify_all:bool, sponsor_status_notify:bool, sponsors{}, sso_default_role, sso_forced_role, sso_idp_cert, sso_idp_sign_algo, sso_idp_sso_url, sso_issuer, sso_nameid_format, telstra_client_id, telstra_client_secret, twilio_auth_token, twilio_phone_number, twilio_sid}, portal_allowed_hostnames[], portal_allowed_subnets[], portal_api_secret, …+28}
```

### Orgs WxRules

```
GET /orgs/{org_id}/wxrules — listOrgWxRules
  q: limit:int, page:int
  → []{action, apply_tags[], blocked_apps[], created_time:num, dst_allow_wxtags[], dst_deny_wxtags[], dst_wxtags[], enabled:bool, for_site:bool, id, modified_time:num, order:int, org_id, site_id, src_wxtags[], template_id}
GET /orgs/{org_id}/wxrules/{wxrule_id} — getOrgWxRule
  → {action, apply_tags[], blocked_apps[], created_time:num, dst_allow_wxtags[], dst_deny_wxtags[], dst_wxtags[], enabled:bool, for_site:bool, id, modified_time:num, order:int, org_id, site_id, src_wxtags[], template_id}
```

### Orgs WxTags

```
GET /orgs/{org_id}/wxtags — listOrgWxTags
  q: limit:int, page:int
  → []{created_time:num, for_site:bool, gbp_tags[]:int, id, last_ips[], mac, match, modified_time:num, name, op, org_id, resource_mac, services[], site_id, specs[]{port_range, protocol, subnets[]}, subnet, type, values[], vlan_id{}}
GET /orgs/{org_id}/wxtags/apps — getOrgApplicationList
  → []{group, key, name}
GET /orgs/{org_id}/wxtags/{wxtag_id} — getOrgWxTag
  → {created_time:num, for_site:bool, gbp_tags[]:int, id, last_ips[], mac, match, modified_time:num, name, op, org_id, resource_mac, services[], site_id, specs[]{port_range, protocol, subnets[]}, subnet, type, values[], vlan_id{}}
GET /orgs/{org_id}/wxtags/{wxtag_id}/clients — getOrgCurrentMatchingClientsOfAWxTag
  → []{mac, since:num}
```

### Orgs WxTunnels

```
GET /orgs/{org_id}/wxtunnels — listOrgWxTunnels
  q: limit:int, page:int
  → []{created_time:num, dmvpn{enabled:bool, holding_time:int, host_routes[]}, for_mgmt:bool, for_site:bool, hello_interval:int, hello_retries:int, hostname, id, ipsec{enabled:bool, psk}, is_static:bool, modified_time:num, mtu:int, name, org_id, peers[], router_id, secret, sessions[]{ap_as_session_id, comment, enable_cookie:bool, ethertype, local_session_id:int, pseudo_802.1ad_enabled:bool, remote_id, remote_session_id:int, use_ap_as_session_ids:bool}, site_id, udp_port:int, use_udp:bool}
GET /orgs/{org_id}/wxtunnels/{wxtunnel_id} — getOrgWxTunnel
  → {created_time:num, dmvpn{enabled:bool, holding_time:int, host_routes[]}, for_mgmt:bool, for_site:bool, hello_interval:int, hello_retries:int, hostname, id, ipsec{enabled:bool, psk}, is_static:bool, modified_time:num, mtu:int, name, org_id, peers[], router_id, secret, sessions[]{ap_as_session_id, comment, enable_cookie:bool, ethertype, local_session_id:int, pseudo_802.1ad_enabled:bool, remote_id, remote_session_id:int, use_ap_as_session_ids:bool}, site_id, udp_port:int, use_udp:bool}
```

### Orgs Zone Policies

```
GET /orgs/{org_id}/zonepolicies — listOrgZonePolicies
  q: limit:int, page:int
  → []{action, created_time:num, from_zones[], id, modified_time:num, name, org_id, services[], tenants[], to_zones[]}
GET /orgs/{org_id}/zonepolicies/{zonepolicy_id} — getOrgZonePolicy
  → {action, created_time:num, from_zones[], id, modified_time:num, name, org_id, services[], tenants[], to_zones[]}
```

### Self Account

```
GET /self — getSelf
  → {admin_id, compliance_status, email, enable_two_factor:bool, expire_time:int, first_name, hours:int, last_name, name, no_tracking:bool, oauth_google:bool, password_modified_time:num, phone, phone2, privileges[]{msp_id, msp_logo_url, msp_name, msp_url, name, org_id, org_name, orggroup_ids[], role, scope, site_id, sitegroup_ids[], views[]}, session_expiry:int, tags[], two_factor_verified:bool, via_sso:bool}
GET /self/login_failures — getSelfLoginFailures
  → {email, last_failure_at:int, num_attempts:int, src_ips[], user_agents[]}
GET /self/update/verify/{token} — verifySelfEmail
GET /self/usage — getSelfApiUsage
  → {request_limit:int, requests:int, seconds:num}
```

### Self Alarms

```
GET /self/subscriptions — listAlarmSubscriptions
  → []{org_id}
```

### Self API Token

```
GET /self/apitokens — listApiTokens
  → []{created_time:num, id, key, last_used:int, name}
GET /self/apitokens/{apitoken_id} — getApiToken
  → {created_time:num, id, key, last_used:int, name}
```

### Self Audit Logs

```
GET /self/logs — listSelfAuditLogs
  q: message, sort=-timestamp|admin_id|site_id|timestamp, start, end, duration, limit:int, page:int
  → {end:int, limit:int, page:int, results[]{acting_admin_id, admin_id, admin_name, after{}, before{}, category, for_site:bool, id, message, org_id, site_id, timestamp:num}, start:int, total:int}
```

### Self MFA

```
GET /self/two_factor/token — generateSecretFor2faVerification
  q: by=qrcode
  → {two_factor_secret}
```

### Self OAuth2

```
GET /self/oauth/{provider} — getOauth2UrlForLinking
  q: forward
  → {authorization_url, linked:bool}
```

### Sites

```
GET /sites/{site_id} — getSiteInfo
  → {address, alarmtemplate_id, aptemplate_id, country_code, created_time:num, gatewaytemplate_id, id, latlng{lat:num, lng:num}, modified_time:num, name, networktemplate_id, notes, org_id, rftemplate_id, routertemplate_id, secpolicy_id, sitegroup_ids[], sitetemplate_id, timezone, tzoffset:int}
```

### Sites Advanced Anti Malware Profiles

```
GET /sites/{site_id}/aamwprofiles/derived — listSiteAAMWProfilesDerived
  q: limit:int, page:int
  → []{created_time:num, fallback_action, id, max_filesize:int, mime_whitelist[], modified_time:num, name, org_id, protocols[], site_id, url_whitelist[]}
```

### Sites Alarms

```
GET /sites/{site_id}/alarms/count — countSiteAlarms
  q: distinct=acked|group|severity|type, ack_admin_name, acked:bool, type, severity, group, start, end, duration, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /sites/{site_id}/alarms/search — searchSiteAlarms
  q: group=certificate_expiry|infrastructure|marvis|security, severity=critical|info|warn, type, ack_admin_name, acked:bool, limit:int, start, end, duration, sort, search_after
  → {component, end:int, limit:int, next, page:int, results[]{ack_admin_id, ack_admin_name, acked:bool, acked_time:int, aps[], bssids[], count:int, gateways[], group, hostnames[], id, last_seen:num, note, org_id, resolved_time:int, severity, site_id, ssids[], status, switches[], timestamp:num, type}, start:int, total:int}
```

### Sites Anomaly

```
GET /sites/{site_id}/anomaly/client/{client_mac}/{metric} — getSiteAnomalyEventsForClient
  → {end:int, limit:int, page:int, results[]{events[], since:num, sle_baseline:num, sle_deviation:num, timestamp:num}, start:int, total:int}
GET /sites/{site_id}/anomaly/device/{device_mac}/{metric} — getSiteAnomalyEventsForDevice
  → {end:int, limit:int, page:int, results[]{events[], since:num, sle_baseline:num, sle_deviation:num, timestamp:num}, start:int, total:int}
GET /sites/{site_id}/anomaly/{metric} — listSiteAnomalyEvents
  → {end:int, limit:int, page:int, results[]{events[], since:num, sle_baseline:num, sle_deviation:num, timestamp:num}, start:int, total:int}
```

### Sites Antivirus Profiles

```
GET /sites/{site_id}/avprofiles/derived — listSiteAntivirusProfilesDerived
  q: limit:int, page:int
  → []{created_time:num, fallback_action, id, max_filesize:int, mime_whitelist[], modified_time:num, name, org_id, protocols[], site_id, url_whitelist[]}
```

### Sites AP Templates

```
GET /sites/{site_id}/aptemplates/derived — listSiteApTemplatesDerived
  q: resolve:bool
  → []{ap_matching{enabled:bool, rules[]{…}}, created_time:num, for_site:bool, id, modified_time:num, org_id, site_id, wifi{cisco_enabled:bool, disable_11k:bool, disable_radios_when_power_constrained:bool, enable_arp_spoof:bool, enable_shared_radio_scanning:bool, enabled:bool, locate_connected:bool, locate_unconnected:bool, mesh_allow_dfs:bool, mesh_enable_crm:bool, mesh_enabled:bool, proxy_arp:bool}}
```

### Sites Applications

```
GET /sites/{site_id}/apps — listSiteApps
  → []{group, key, name}
```

### Sites Asset Filters

```
GET /sites/{site_id}/assetfilters — listSiteAssetFilters
  q: limit:int, page:int
  → []{aeroscout_forwarding:bool, altbeacon_major:int, altbeacon_uuid, ap_mac, beam:int, created_time:num, disabled:bool, eddystone_uid_namespace, eddystone_url, for_site:bool, ibeacon_major:int, ibeacon_uuid, id, mfg_company_id:int, modified_time:num, mqtt_topic, name, org_id, rssi:int, service_uuid, site_id}
GET /sites/{site_id}/assetfilters/{assetfilter_id} — getSiteAssetFilter
  → {aeroscout_forwarding:bool, altbeacon_major:int, altbeacon_uuid, ap_mac, beam:int, created_time:num, disabled:bool, eddystone_uid_namespace, eddystone_url, for_site:bool, ibeacon_major:int, ibeacon_uuid, id, mfg_company_id:int, modified_time:num, mqtt_topic, name, org_id, rssi:int, service_uuid, site_id}
```

### Sites Assets

```
GET /sites/{site_id}/assets — listSiteAssets
  q: limit:int, page:int
  → []{created_time:num, for_site:bool, id, mac, map_id, modified_time:num, name, org_id, site_id, tag_id}
GET /sites/{site_id}/assets/{asset_id} — getSiteAsset
  → {created_time:num, for_site:bool, id, mac, map_id, modified_time:num, name, org_id, site_id, tag_id}
```

### Sites Auto Map Assignment

```
GET /sites/{site_id}/auto_map_assignment — getSiteAutoMapAssignmentStatus
  → {est_time_left:num, start_time:num, status, stop_time:num, time_updated:num}
```

### Sites Beacons

```
GET /sites/{site_id}/beacons — listSiteBeacons
  q: limit:int, page:int
  → []{created_time:num, eddystone_instance, eddystone_namespace, eddystone_url, for_site:bool, ibeacon_major:int, ibeacon_minor:int, ibeacon_uuid, id, mac, map_id, modified_time:num, name, org_id, power:int, site_id, type, x:num, y:num}
GET /sites/{site_id}/beacons/{beacon_id} — getSiteBeacon
  → {created_time:num, eddystone_instance, eddystone_namespace, eddystone_url, for_site:bool, ibeacon_major:int, ibeacon_minor:int, ibeacon_uuid, id, mac, map_id, modified_time:num, name, org_id, power:int, site_id, type, x:num, y:num}
```

### Sites Clients - NAC

```
GET /sites/{site_id}/nac_clients/count — countSiteNacClients
  q: distinct, last_nacrule_id, nacrule_matched:bool, auth_type, last_vlan_id, last_nas_vendor, idp_id, last_ssid, last_username, last_ap, mac, last_status, type, mdm_compliance_status, mdm_provider, start, end, duration, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /sites/{site_id}/nac_clients/events/count — countSiteNacClientEvents
  q: distinct, type, start, end, duration, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /sites/{site_id}/nac_clients/events/search — searchSiteNacClientEvents
  q: type, nacrule_id, nacrule_matched:bool, dryrun_nacrule_id, dryrun_nacrule_matched:bool, auth_type, vlan:int, nas_vendor, bssid, idp_id, idp_role, idp_username, resp_attrs:array, ssid, username, ap, random_mac:bool, mac, usermac_label, text, nas_ip, nas_ip6, ingress_vlan, start, end, duration, limit:int, sort, search_after
  → {end:int, limit:int, next, results[]{ap, auth_type, bssid, client_type, device_mac, dryrun_nacrule_id, dryrun_nacrule_matched:bool, idp_id, idp_role[], idp_username, mac, mxedge_id, nacrule_id, nacrule_matched:bool, nas_vendor, org_id, port_id, port_type, random_mac, resp_attrs[], site_id, ssid, timestamp:num, type, usermac_label[], username, vlan, vlan_source}, start:int, total:int}
GET /sites/{site_id}/nac_clients/search — searchSiteNacClients
  q: ap, auth_type, cert_expiry_duration, edr_managed:bool, edr_provider=crowdstrike|sentinelone, edr_status=sentinelone_healthy|sentinelone_infected|crowdstrike_low|crowdstrike_medium|crowdstrike_high|crowdstrike_critical|crowdstrike_informational, family, hostname, idp_id, mac, mdm_compliance, mdm_provider, mdm_managed:bool, mfg, model, nacrule_name, nacrule_id, nacrule_matched:bool, nas_vendor, nas_ip, nas_ip6, ingress_vlan, os, ssid, status=permitted|session_started|session_stopped|denied, text, type, usermac_label:array, username, vlan, limit:int, start, end, duration, sort, search_after
  → {end:int, limit:int, next, results[]{ap[], auth_type, cert_cn[], cert_issuer[], cert_serial[], cert_subject[], client_ip[], device_mac, edr_managed:bool, edr_providers[], edr_status[], group, idp_id, idp_role[], last_ap, last_cert_cn, last_cert_expiry:num, last_cert_issuer, last_cert_serial, last_cert_subject, last_client_ip, last_nacrule_id, last_nacrule_name, last_nas_vendor, last_port_id, last_ssid, last_status, last_username, last_vlan:int, mac, nacrule_id[], nacrule_matched:bool, nacrule_name[], nas_ip, nas_vendor[], org_id, port_id[], random_mac, resp_attrs[], site_id, ssid[], timestamp:num, type, usermac_label[], username[], vlan[]}, start:int, total:int}
```

### Sites Clients - Wan

```
GET /sites/{site_id}/wan_client/events/count — countSiteWanClientEvents
  q: distinct=hostname|ip|mac|mfg|type, type, start, end, duration, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /sites/{site_id}/wan_clients/count — countSiteWanClients
  q: distinct=hostname|ip|mac|mfg, start, end, duration, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /sites/{site_id}/wan_clients/events/search — searchSiteWanClientEvents
  q: type, mac, hostname, ip, mfg, nacrule_id, limit:int, start, end, duration, sort, search_after
  → {end:int, limit:int, next, results[]{When, ev_type, metadata{}, org_id, random_mac:bool, site_id, text, wcid}, start:int, total:int}
GET /sites/{site_id}/wan_clients/search — searchSiteWanClients
  q: hostname, ip, ip_src, mac, mfg, network, limit:int, start, end, duration, sort, search_after
  → {end:int, limit:int, next, results[]{dhcp_expire_time:num, dhcp_start_time:num, hostname[], ip[], ip_src, last_hostname, last_ip, mfg, network, org_id, site_id, timestamp:num, wcid}, start:int, total:int}
```

### Sites Clients - Wired

```
GET /sites/{site_id}/wired_clients/count — countSiteWiredClients
  q: distinct=mac|port_id|vlan, mac, device_mac, port_id, vlan, start, end, duration, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /sites/{site_id}/wired_clients/search — searchSiteWiredClients
  q: device_mac, mac, ip, port_id, source=lldp|mac, vlan, manufacture, text, nacrule_id, dhcp_hostname, dhcp_fqdn, dhcp_client_identifier, dhcp_vendor_class_identifier, dhcp_request_params, limit:int, start, end, duration, sort, search_after
  → {end:num, limit:int, next, results[]{auth_method, auth_state, device_mac[], device_mac_port[]{device_mac, ip, port_id, port_parent, start, vlan:int, when}, dhcp_client_identifier, dhcp_client_options[]{code, data}, dhcp_fqdn, dhcp_hostname, dhcp_request_params, dhcp_vendor_class_identifier, ip[], mac, org_id, port_id[], site_id, timestamp:num, vlan[]:int}, start:num, total:int}
```

### Sites Clients - Wireless

```
GET /sites/{site_id}/clients/count — countSiteWirelessClients
  q: distinct=ap|device|hostname|ip|model|os|ssid|vlan, ssid, ap, ip, vlan, hostname, os, model, device, start, end, duration, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /sites/{site_id}/clients/events/count — countSiteWirelessClientEvents
  q: distinct=band|channel|proto|ssid|type|wlan_id, type, reason_code:int, ssid, ap, proto=a|ac|ax|b|be|g|n, band=24|5|5-dedicated|5-selectable|6|6-dedicated|6-selectable, wlan_id, start, end, duration, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /sites/{site_id}/clients/events/search — searchSiteWirelessClientEvents
  q: type, reason_code:int, ssid, ap, proto=a|ac|ax|b|be|g|n, band=24|5|5-dedicated|5-selectable|6|6-dedicated|6-selectable, wlan_id, nacrule_id, limit:int, start, end, duration, sort, search_after
  → {end:int, limit:int, next, results[]{ap, band, bssid, channel:int, key_mgmt, proto, ssid, text, timestamp:num, type, type_code:int, wlan_id}, start:int, total:int}
GET /sites/{site_id}/clients/search — searchSiteWirelessClients
  q: ap, band, device, hostname, ip, mac, model, os, psk_id, psk_name, ssid, text, username, vlan, limit:int, start, end, duration, sort, search_after
  → {end:num, limit:int, next, results[]{ap[], app_version[], band, device[], ftc:bool, hardware, hostname[], ip[], last_ap, last_device, last_firmware, last_hostname, last_ip, last_model, last_os, last_os_version, last_psk_id, last_psk_name, last_ssid, last_username, last_vlan:int, last_wlan_id, mac, mfg, model, org_id, os[], os_version[], protocol, psk_id[], psk_name[], random_mac:bool, sdk_version[], site_id, site_ids[], ssid[], timestamp:num, username[], vlan[]:int, wlan_id[]}, start:num, total:int}
GET /sites/{site_id}/clients/sessions/count — countSiteWirelessClientSessions
  q: distinct=ap|client_family|client_manufacture|client_model|client_os|mac|ssid|wlan_id, ap, band=24|5|5-dedicated|5-selectable|6|6-dedicated|6-selectable, client_family, client_manufacture, client_model, client_os, ssid, wlan_id, start, end, duration, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /sites/{site_id}/clients/sessions/search — searchSiteWirelessClientSessions
  q: ap, band=24|5|5-dedicated|5-selectable|6|6-dedicated|6-selectable, client_family, client_manufacture, client_model, client_username, client_os, ssid, wlan_id, psk_id, psk_name, limit:int, start, end, duration, sort, search_after
  → {end:int, limit:int, next, results[]{ap, band, client_manufacture, connect:num, disconnect:num, duration:num, mac, org_id, site_id, ssid, tags[], timestamp:num, wlan_id}, start:int, total:int}
GET /sites/{site_id}/clients/{client_mac}/events — getSiteEventsForClient
  q: type, proto=a|ac|ax|b|be|g|n, band=24|5|5-dedicated|5-selectable|6|6-dedicated|6-selectable, channel, wlan_id, ssid, start, end, duration, limit:int, page:int
  → {end:int, limit:int, next, results[]{ap, band, bssid, channel:int, key_mgmt, proto, ssid, text, timestamp:num, type, type_code:int, wlan_id}, start:int, total:int}
```

### Sites Device Profiles

```
GET /sites/{site_id}/deviceprofiles/derived — listSiteDeviceProfilesDerived
  q: resolve:bool
  → []{acl_policies[]{actions[]{…}, disabled:bool, name, src_tags[]}, acl_tags{*:{ether_types[], gbp_tag:int, macs[], network, port_usage, radius_group, specs[]{…}, subnets[], type}}, additional_config_cmds[], aeroscout{enabled:bool, host, locate_ble:bool, locate_connected:bool, port:int}, aggregate_routes{*:{discard:bool, metric:int, preference:int}}, aggregate_routes6{*:{discard:bool, metric:int, preference:int}}, airista{enabled:bool, host, port:int}, bgp_config{*:{auth_key, bfd_minimum_interval:int, bfd_multiplier:int, disable_bfd:bool, export, export_policy, extended_v4_nexthop:bool, graceful_restart_time:int, hold_time:int, import, import_policy, local_as{…}, neighbor_as{…}, neighbors{*:{…}}, networks[], no_private_as:bool, no_readvertise_to_overlay:bool, tunnel_name, type, via, vpn_name, wan_name}}, ble_config{beacon_enabled:bool, beacon_rate:int, beacon_rate_mode, beam_disabled[]:int, custom_ble_packet_enabled:bool, custom_ble_packet_frame, custom_ble_packet_freq_msec:int, eddystone_uid_adv_power:int, eddystone_uid_beams, eddystone_uid_enabled:bool, eddystone_uid_freq_msec:int, eddystone_uid_instance, eddystone_uid_namespace, eddystone_url_adv_power:int, eddystone_url_beams, eddystone_url_enabled:bool, eddystone_url_freq_msec:int, eddystone_url_url, ibeacon_adv_power:int, ibeacon_beams, ibeacon_enabled:bool, ibeacon_freq_msec:int, ibeacon_major:int, ibeacon_minor:int, ibeacon_uuid, power:int, power_mode}, created_time:num, dhcp_snooping{all_networks:bool, enable_arp_spoof_check:bool, enable_ip_source_guard:bool, enabled:bool, networks[]}, dhcpd_config{enabled:bool}, disable_eth1:bool, disable_eth2:bool, disable_eth3:bool, disable_module:bool, dnsOverride:bool, dns_servers[], dns_suffix[], esl_config{cacert, channel:int, enabled:bool, host, port:int, type, verify_cert:bool, vlan_id:int}, evpn_config{enabled:bool, role}, extra_routes{*:{discard:bool, metric:int, next_qualified{*:{…}}, no_resolve:bool, preference:int, tag:int, via{…}}}, extra_routes6{*:{discard:bool, metric:int, next_qualified{*:{…}}, no_resolve:bool, preference:int, via{…}}}, for_site:bool, gateway_matching{enable:bool, rules[]{…}}, id, idp_profiles{*:{base_profile, created_time:num, id, modified_time:num, name, org_id, overwrites[]{…}}}, iot_config{*:{alarm_class, enabled:bool, input_src, name}}, ip_config{dns[], dns_suffix[], gateway, ip, netmask, network, type}, ip_configs{*:{ip, ip6, netmask, netmask6, secondary_ips[], type, type6}}, lacp_config{enabled:bool}, led{brightness:int, enabled:bool}, mesh{bands[], enabled:bool, group:int, role, use_wpa3_on_5:bool}, mist_nac{enabled:bool, network}, modified_time:num, mqtt_config{broker_host, broker_port:int, broker_proto, default_topic, enabled:bool, format, password, username}, name, networks{*:{gateway, gateway6, isolation:bool, isolation_vlan_id, multicast{…}, subnet, subnet6, vlan_id{…}}}, ntpOverride:bool, ntp_servers[], oob_ip_config{gateway, ip, netmask, network, node1{…}, type, use_mgmt_vrf:bool, use_mgmt_vrf_for_host_out:bool}, org_id, ospf_areas{*:{include_loopback:bool, networks{*:{…}}, type}}, other_ip_configs{*:{evpn_anycast:bool, ip, ip6, netmask, netmask6, type, type6}}, path_preferences{*:{paths[]{…}, strategy}}, poe_passthrough:bool, port_config{*:{ae_disable_lacp:bool, ae_idx:int, ae_lacp_force_up:bool, ae_lacp_passive:bool, ae_lacp_slow:bool, aggregated:bool, critical:bool, description, disable_autoneg:bool, duplex, dynamic_usage, esilag:bool, mtu:int, networks[], no_local_overwrite:bool, poe_disabled:bool, port_network, speed, usage}}, port_mirroring{*:{input_networks_ingress[], input_port_ids_egress[], input_port_ids_ingress[], output_ip_address, output_network, output_port_id}}, port_usages{*:{all_networks:bool, allow_dhcpd:bool, allow_multiple_supplicants:bool, bypass_auth_when_server_down:bool, bypass_auth_when_server_down_for_unknown_client:bool, bypass_auth_when_server_down_for_voip:bool, community_vlan_id:int, description, disable_autoneg:bool, disabled:bool, duplex, dynamic_vlan_networks[], enable_mac_auth:bool, enable_qos:bool, guest_network, inter_isolation_network_link:bool, inter_switch_link:bool, keep_session_for_idle_client:bool, mac_auth_only:bool, mac_auth_preferred:bool, mac_auth_protocol, mac_limit{…}, mcast_router_link:bool, mode, mtu{…}, networks[], no_local_port_config:bool, persist_mac:bool, poe_disabled:bool, poe_keep_state_when_reboot:bool, poe_priority, port_auth, port_network, reauth_interval{…}, reset_default_when, rules[]{…}, server_fail_network, server_fail_retry_interval:int, server_reject_network, speed, storm_control{…}, stp_disable:bool, stp_edge:bool, stp_no_root_port:bool, stp_p2p:bool, stp_required:bool, ui_evpntopo_id, use_vstp:bool, voip_network}}, pwr_config{base:int, prefer_usb_over_wifi:bool}, radio_config{allow_rrm_disable:bool, ant_gain_24:int, ant_gain_5:int, ant_gain_6:int, antenna_mode, antenna_select, band_24{…}, band_24_usage, band_5{…}, band_5_on_24_radio{…}, band_6{…}, full_automatic_rrm:bool, indoor_use:bool, rrm_managed:bool, scanning_enabled:bool}, radius_config{acct_immediate_update:bool, acct_interim_interval:int, acct_servers[]{…}, auth_server_selection, auth_servers[]{…}, auth_servers_retries:int, auth_servers_timeout:int, coa_enabled:bool, coa_port{…}, fast_dot1x_timers:bool, network, no_resolve_radius_hostname:bool, source_ip}, remote_syslog{archive{…}, cacerts[], console{…}, enabled:bool, files[]{…}, network, send_to_all_servers:bool, servers[]{…}, time_format, users[]{…}}, router_id, routing_policies{*:{terms[]{…}}}, service_policies[]{action, antivirus{…}, appqoe{…}, ewf[]{…}, idp{…}, local_routing:bool, name, path_preference, secintel{…}, servicepolicy_id, services[], skyatp{…}, ssl_proxy{…}, syslog{…}, tenants[]}, site_id, snmp_config{client_list[]{…}, contact, description, enabled:bool, engine_id, engine_id_type, location, name, network, trap_groups[]{…}, v2c_config[]{…}, v3_config{…}, views[]{…}}, stp_config{bridge_priority}, switch_config{enabled:bool, eth0{…}, eth1{…}, eth2{…}, eth3{…}, module{…}, wds{…}}, switch_mgmt{ap_affinity_threshold:int, cli_banner, cli_idle_timeout:int, config_revert_timer:int, dhcp_option_fqdn:bool, disable_oob_down_alarm:bool, enable_hw_resource_monitor:bool, fips_enabled:bool, local_accounts{*:{…}}, mxedge_proxy_host, mxedge_proxy_port{…}, protect_re{…}, radius{…}, remove_existing_configs:bool, root_password, tacacs{…}, use_mxedge_proxy:bool}, tunnel_configs{*:{auto_provision{…}, ike_lifetime:int, ike_mode, ike_proposals[]{…}, ipsec_lifetime:int, ipsec_proposals[]{…}, local_id, local_subnets[], mode, networks[], primary{…}, probe{…}, protocol, provider, psk, remote_subnets[], secondary{…}, version}}, tunnel_provider_options{jse{…}, prisma{…}, zscaler{…}}, type, uplink_port_config{dot1x:bool, keep_wlans_up_if_down:bool}, url_filtering_deny_msg, usb_config{cacert, channel:int, enabled:bool, host, port:int, type, verify_cert:bool, vlan_id:int}, use_router_id_as_source_ip:bool, uwb_config{enabled:bool, host, port:int, slot:int, type}, vars{*:str}, vrf_config{enabled:bool}, vrf_instances{*:{aggregate_routes{*:{…}}, aggregate_routes6{*:{…}}, evpn_auto_loopback_subnet, evpn_auto_loopback_subnet6, extra_routes{*:{…}}, extra_routes6{*:{…}}, multicast_config{…}, networks[]}}, vrrp_config{enabled:bool, groups{*:{…}}}, zigbee_config{allow_join, channel:int, enabled:bool, extended_pan_id, pan_id, power:int, power_mode, type, vostio_network_id}}
```

### Sites Devices

```
GET /sites/{site_id}/devices — listSiteDevices
  q: type, name, limit:int, page:int
  → []{acl_policies[]{actions[]{…}, disabled:bool, name, src_tags[]}, acl_tags{*:{ether_types[], gbp_tag:int, macs[], network, port_usage, radius_group, specs[]{…}, subnets[], type}}, additional_config_cmds[], aeroscout{enabled:bool, host, locate_ble:bool, locate_connected:bool, port:int}, aggregate_routes{*:{discard:bool, metric:int, preference:int}}, aggregate_routes6{*:{discard:bool, metric:int, preference:int}}, airista{enabled:bool, host, port:int}, aoscx_internal_vlan_range, bgp_config{*:{auth_key, bfd_minimum_interval:int, bfd_multiplier:int, disable_bfd:bool, export, export_policy, extended_v4_nexthop:bool, graceful_restart_time:int, hold_time:int, import, import_policy, local_as{…}, neighbor_as{…}, neighbors{*:{…}}, networks[], no_private_as:bool, no_readvertise_to_overlay:bool, tunnel_name, type, via, vpn_name, wan_name}}, ble_config{beacon_enabled:bool, beacon_rate:int, beacon_rate_mode, beam_disabled[]:int, custom_ble_packet_enabled:bool, custom_ble_packet_frame, custom_ble_packet_freq_msec:int, eddystone_uid_adv_power:int, eddystone_uid_beams, eddystone_uid_enabled:bool, eddystone_uid_freq_msec:int, eddystone_uid_instance, eddystone_uid_namespace, eddystone_url_adv_power:int, eddystone_url_beams, eddystone_url_enabled:bool, eddystone_url_freq_msec:int, eddystone_url_url, ibeacon_adv_power:int, ibeacon_beams, ibeacon_enabled:bool, ibeacon_freq_msec:int, ibeacon_major:int, ibeacon_minor:int, ibeacon_uuid, power:int, power_mode}, centrak{enabled:bool}, client_bridge{auth{…}, enabled:bool, ssid}, created_time:num, default_port_usage, deviceprofile_id, dhcp_snooping{all_networks:bool, enable_arp_spoof_check:bool, enable_ip_source_guard:bool, enabled:bool, networks[]}, dhcpd_config{enabled:bool}, disable_auto_config:bool, disable_eth1:bool, disable_eth2:bool, disable_eth3:bool, disable_module:bool, dns_servers[], dns_suffix[], enable_unii_4:bool, esl_config{cacert, channel:int, enabled:bool, host, port:int, type, verify_cert:bool, vlan_id:int}, evpn_config{enabled:bool, role}, extra_routes{*:{via}}, extra_routes6{*:{via}}, flow_control:bool, for_site:bool, gateway_mgmt{admin_sshkeys[], app_probing{…}, app_usage:bool, auto_signature_update{…}, config_revert_timer:int, disable_console:bool, disable_idp_pcap:bool, disable_oob:bool, disable_usb:bool, fips_enabled:bool, probe_hosts[], probe_hostsv6[], protect_re{…}, root_password, security_log_source_address, security_log_source_interface}, height:num, id, idp_profiles{*:{base_profile, created_time:num, id, modified_time:num, name, org_id, overwrites[]{…}}}, image1_url, image2_url, image3_url, iot_config{*:{alarm_class, enabled:bool, input_src, name}}, ip_config{dns[], dns_suffix[], gateway, ip, netmask, network, type}, ip_configs{*:{ip, ip6, netmask, netmask6, secondary_ips[], type, type6}}, lacp_config{enabled:bool}, led{brightness:int, enabled:bool}, local_port_config{*:{all_networks:bool, allow_dhcpd:bool, allow_multiple_supplicants:bool, bypass_auth_when_server_down:bool, bypass_auth_when_server_down_for_unknown_client:bool, description, disable_autoneg:bool, disabled:bool, duplex, dynamic_vlan_networks[], enable_mac_auth:bool, enable_qos:bool, guest_network, inter_switch_link:bool, mac_auth_only:bool, mac_auth_preferred:bool, mac_auth_protocol, mac_limit:int, mode, mtu:int, networks[], note, persist_mac:bool, poe_disabled:bool, port_auth, port_network, reauth_interval{…}, server_fail_network, server_reject_network, speed, storm_control{…}, stp_edge:bool, stp_no_root_port:bool, stp_p2p:bool, usage, use_vstp:bool, voip_network}}, locked:bool, mac, managed:bool, map_id, mesh{bands[], enabled:bool, group:int, role, use_wpa3_on_5:bool}, mist_configured:bool, mist_nac{enabled:bool, network}, mnha_config{enabled:bool, icl{…}, node_macs[], redundancy_groups{*:{…}}}, model, modified_time:num, mqtt_config{broker_host, broker_port:int, broker_proto, default_topic, enabled:bool, format, password, username}, msp_id, name, networks[]{created_time:num, disallow_mist_services:bool, gateway, gateway6, id, internal_access{…}, internet_access{…}, isolation:bool, modified_time:num, multicast{…}, name, org_id, routed_for_networks[], subnet, subnet6, tenants{*:{…}}, vlan_id{…}, vpn_access{*:{…}}, zone_id}, notes, ntp_servers[], oob_ip_config{gateway, ip, netmask, node1{…}, type, use_mgmt_vrf:bool, use_mgmt_vrf_for_host_out:bool, vlan_id{…}}, org_id, orientation:int, ospf_areas{*:{include_loopback:bool, networks{*:{…}}, type}}, ospf_config{areas{*:{…}}, enabled:bool, export_policy, import_policy, reference_bandwidth{…}}, other_ip_configs{*:{evpn_anycast:bool, ip, ip6, netmask, netmask6, type, type6}}, path_preferences{*:{paths[]{…}, strategy}}, poe_passthrough:bool, port_config{*:{ae_disable_lacp:bool, ae_idx, ae_lacp_force_up:bool, aggregated:bool, critical:bool, description, disable_autoneg:bool, disabled:bool, dsl_type, dsl_vci:int, dsl_vpi:int, duplex, ip_config{…}, lte_apn, lte_auth, lte_backup:bool, lte_password, lte_username, mtu:int, name, networks[], outer_vlan_id:int, poe_disabled:bool, poe_keep_state_when_reboot:bool, port_network, preserve_dscp:bool, redundant:bool, redundant_group:int, reth_idx{…}, reth_node, reth_nodes[], speed, ssr_no_virtual_mac:bool, svr_port_range, traffic_shaping{…}, usage, vlan_id{…}, vpn_paths{*:{…}}, wan_arp_policer, wan_ext_ip, wan_ext_ip6, wan_extra_routes{*:{…}}, wan_extra_routes6{*:{…}}, wan_networks[], wan_probe_override{…}, wan_source_nat{…}, wan_speedtest_mode, wan_type}}, port_config_overwrite{*:{description, disabled:bool, duplex, mac_limit{…}, poe_disabled:bool, poe_keep_state_when_reboot:bool, port_network, speed}}, port_mirroring{port_mirror{…}}, port_usages{*:{all_networks:bool, allow_dhcpd:bool, allow_multiple_supplicants:bool, bypass_auth_when_server_down:bool, bypass_auth_when_server_down_for_unknown_client:bool, bypass_auth_when_server_down_for_voip:bool, community_vlan_id:int, description, disable_autoneg:bool, disabled:bool, duplex, dynamic_vlan_networks[], enable_mac_auth:bool, enable_qos:bool, guest_network, inter_isolation_network_link:bool, inter_switch_link:bool, keep_session_for_idle_client:bool, mac_auth_only:bool, mac_auth_preferred:bool, mac_auth_protocol, mac_limit{…}, mcast_router_link:bool, mode, mtu{…}, networks[], no_local_port_config:bool, persist_mac:bool, poe_disabled:bool, poe_keep_state_when_reboot:bool, poe_priority, port_auth, port_network, reauth_interval{…}, reset_default_when, rules[]{…}, server_fail_network, server_fail_retry_interval:int, server_reject_network, speed, storm_control{…}, stp_disable:bool, stp_edge:bool, stp_no_root_port:bool, stp_p2p:bool, stp_required:bool, ui_evpntopo_id, use_vstp:bool, voip_network}}, pwr_config{base:int, prefer_usb_over_wifi:bool}, radio_config{allow_rrm_disable:bool, ant_gain_24:int, ant_gain_5:int, ant_gain_6:int, antenna_mode, antenna_select, band_24{…}, band_24_usage, band_5{…}, band_5_on_24_radio{…}, band_6{…}, full_automatic_rrm:bool, indoor_use:bool, rrm_managed:bool, scanning_enabled:bool}, radius_config{acct_immediate_update:bool, acct_interim_interval:int, acct_servers[]{…}, auth_server_selection, auth_servers[]{…}, auth_servers_retries:int, auth_servers_timeout:int, coa_enabled:bool, coa_port{…}, fast_dot1x_timers:bool, network, no_resolve_radius_hostname:bool, source_ip}, remote_syslog{archive{…}, cacerts[], console{…}, enabled:bool, files[]{…}, network, send_to_all_servers:bool, servers[]{…}, time_format, users[]{…}}, role, router_id, routing_policies{*:{terms[]{…}}}, serial, …+22}
GET /sites/{site_id}/devices/config_history/count — countSiteDeviceConfigHistory
  q: distinct, mac, start, end, duration, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /sites/{site_id}/devices/config_history/search — searchSiteDeviceConfigHistory
  q: type=ap|gateway|switch, mac, limit:int, start, end, duration, sort, search_after
  → {end:int, limit:int, next, results[]{channel_24:int, channel_5:int, radio_macs[], radios[]{band, channel:int}, secpolicy_violated:bool, ssids[], ssids_24[], ssids_5[], timestamp:num, version, wlans[]{auth, bands[], id, ssid, vlan_ids[]}}, start:int, total:int}
GET /sites/{site_id}/devices/count — countSiteDevices
  q: distinct, hostname, model, mac, version, mxtunnel_status, mxedge_id, lldp_system_name, lldp_system_desc, lldp_port_id, lldp_mgmt_addr, map_id, start, end, duration, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /sites/{site_id}/devices/events/count — countSiteDeviceEvents
  q: distinct=mac|model|type|type_code, model, type, type_code, start, end, duration, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /sites/{site_id}/devices/events/search — searchSiteDeviceEvents
  q: mac, model, text, type, last_by, includes, limit:int, start, end, duration, sort, search_after
  → {end:int, limit:int, next, results[]{ap, ap_name, apfw, audit_id, bandwidth:int, channel:int, chassis_mac, count:int, device_name, device_type, ev_type, ext_ip, job_id, mac, model, node, org_id, port_id, power:int, pre_bandwidth:int, pre_channel:int, pre_power:int, pre_usage:int, reason, site_id, site_name, status, template_id, text, timestamp:num, tunnel_name, type, usage:int, version}, start:int, total:int}
GET /sites/{site_id}/devices/export — exportSiteDevices
  → str
GET /sites/{site_id}/devices/last_config/count — countSiteDeviceLastConfig
  q: distinct=mac|name|site_id|version, start, end, duration, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /sites/{site_id}/devices/last_config/search — searchSiteDeviceLastConfigs
  q: cert_expiry_duration, device_type=ap|gateway|switch|mxedge, mac, version, name, limit:int, start, end, duration, sort, search_after
  → {end:int, limit:int, next, results[]{channel_24:int, channel_5:int, radio_macs[], radios[]{band, channel:int}, secpolicy_violated:bool, ssids[], ssids_24[], ssids_5[], timestamp:num, version, wlans[]{auth, bands[], id, ssid, vlan_ids[]}}, start:int, total:int}
GET /sites/{site_id}/devices/search — searchSiteDevices
  q: band_24_channel:int, band_5_channel:int, band_6_channel:int, band_24_bandwidth:int, band_5_bandwidth:int, band_6_bandwidth:int, band_24_power:int, band_5_power:int, band_6_power:int, clustered:bool, eth0_port_speed:int, evpntopo_id, ext_ip, hostname, ip, last_config_status, last_hostname, lldp_mgmt_addr, lldp_port_id, lldp_system_desc, lldp_system_name, mac, model, mxedge_id, mxedge_ids, mxtunnel_status=down|up, node=node0|node1, node0_mac, node1_mac, power_constrained:bool, radius_stats, stats:bool, t128agent_version, type=ap|gateway|switch, version, limit:int, start, end, duration, sort=mac|model|sku|timestamp, desc_sort=mac|model|sku|timestamp, search_after
  → {end:int, limit:int, next, results[]{band_24_bandwidth, band_24_channel:int, band_24_power:int, band_5_bandwidth, band_5_channel:int, band_5_power:int, band_6_bandwidth, band_6_channel:int, band_6_power:int, clustered:bool, eth0_port_speed:int, evpn_missing_links:bool, evpntopo_id, ext_ip, hostname[], inactive_wired_vlans[]:int, ip, last_config_status, last_hostname, last_trouble_code, last_trouble_timestamp:int, lldp_mgmt_addr, lldp_port_desc, lldp_port_id, lldp_power_allocated:int, lldp_power_draw:int, lldp_system_desc, lldp_system_name, mac, managed:bool, mist_configured:bool, model, mxedge_id, mxedge_ids, mxtunnel_status, node, node0_mac, node1_mac, num_members:int, org_id, power_constrained:bool, power_opmode, radius_stats{*:{auth_accepts:int, auth_rejects:int, auth_server_status, auth_timeouts:int}}, role, site_id, sku, t128agent_version, time_drifted:bool, timestamp:num, type, uptime:int, version, wlans[]{id, ssid}}, start:int, total:int}
GET /sites/{site_id}/devices/{device_id} — getSiteDevice
  → {acl_policies[]{actions[]{action, dst_tag}, disabled:bool, name, src_tags[]}, acl_tags{*:{ether_types[], gbp_tag:int, macs[], network, port_usage, radius_group, specs[]{port_range, protocol}, subnets[], type}}, additional_config_cmds[], aeroscout{enabled:bool, host, locate_ble:bool, locate_connected:bool, port:int}, aggregate_routes{*:{discard:bool, metric:int, preference:int}}, aggregate_routes6{*:{discard:bool, metric:int, preference:int}}, airista{enabled:bool, host, port:int}, aoscx_internal_vlan_range, bgp_config{*:{auth_key, bfd_minimum_interval:int, bfd_multiplier:int, disable_bfd:bool, export, export_policy, extended_v4_nexthop:bool, graceful_restart_time:int, hold_time:int, import, import_policy, local_as{}, neighbor_as{}, neighbors{*:{disabled:bool, export_policy, hold_time:int, import_policy, multihop_ttl:int, neighbor_as{…}, tunnel_via}}, networks[], no_private_as:bool, no_readvertise_to_overlay:bool, tunnel_name, type, via, vpn_name, wan_name}}, ble_config{beacon_enabled:bool, beacon_rate:int, beacon_rate_mode, beam_disabled[]:int, custom_ble_packet_enabled:bool, custom_ble_packet_frame, custom_ble_packet_freq_msec:int, eddystone_uid_adv_power:int, eddystone_uid_beams, eddystone_uid_enabled:bool, eddystone_uid_freq_msec:int, eddystone_uid_instance, eddystone_uid_namespace, eddystone_url_adv_power:int, eddystone_url_beams, eddystone_url_enabled:bool, eddystone_url_freq_msec:int, eddystone_url_url, ibeacon_adv_power:int, ibeacon_beams, ibeacon_enabled:bool, ibeacon_freq_msec:int, ibeacon_major:int, ibeacon_minor:int, ibeacon_uuid, power:int, power_mode}, centrak{enabled:bool}, client_bridge{auth{psk, type}, enabled:bool, ssid}, created_time:num, default_port_usage, deviceprofile_id, dhcp_snooping{all_networks:bool, enable_arp_spoof_check:bool, enable_ip_source_guard:bool, enabled:bool, networks[]}, dhcpd_config{enabled:bool}, disable_auto_config:bool, disable_eth1:bool, disable_eth2:bool, disable_eth3:bool, disable_module:bool, dns_servers[], dns_suffix[], enable_unii_4:bool, esl_config{cacert, channel:int, enabled:bool, host, port:int, type, verify_cert:bool, vlan_id:int}, evpn_config{enabled:bool, role}, extra_routes{*:{via}}, extra_routes6{*:{via}}, flow_control:bool, for_site:bool, gateway_mgmt{admin_sshkeys[], app_probing{apps[], custom_apps[]{…}, enabled:bool}, app_usage:bool, auto_signature_update{day_of_week, enable:bool, time_of_day}, config_revert_timer:int, disable_console:bool, disable_idp_pcap:bool, disable_oob:bool, disable_usb:bool, fips_enabled:bool, probe_hosts[], probe_hostsv6[], protect_re{allowed_services[], custom[]{…}, enabled:bool, hit_count:bool, trusted_hosts[]}, root_password, security_log_source_address, security_log_source_interface}, height:num, id, idp_profiles{*:{base_profile, created_time:num, id, modified_time:num, name, org_id, overwrites[]{action, matching{…}, name}}}, image1_url, image2_url, image3_url, iot_config{*:{alarm_class, enabled:bool, input_src, name}}, ip_config{dns[], dns_suffix[], gateway, ip, netmask, network, type}, ip_configs{*:{ip, ip6, netmask, netmask6, secondary_ips[], type, type6}}, lacp_config{enabled:bool}, led{brightness:int, enabled:bool}, local_port_config{*:{all_networks:bool, allow_dhcpd:bool, allow_multiple_supplicants:bool, bypass_auth_when_server_down:bool, bypass_auth_when_server_down_for_unknown_client:bool, description, disable_autoneg:bool, disabled:bool, duplex, dynamic_vlan_networks[], enable_mac_auth:bool, enable_qos:bool, guest_network, inter_switch_link:bool, mac_auth_only:bool, mac_auth_preferred:bool, mac_auth_protocol, mac_limit:int, mode, mtu:int, networks[], note, persist_mac:bool, poe_disabled:bool, port_auth, port_network, reauth_interval{}, server_fail_network, server_reject_network, speed, storm_control{disable_port:bool, no_broadcast:bool, no_multicast:bool, no_registered_multicast:bool, no_unknown_unicast:bool, percentage:int}, stp_edge:bool, stp_no_root_port:bool, stp_p2p:bool, usage, use_vstp:bool, voip_network}}, locked:bool, mac, managed:bool, map_id, mesh{bands[], enabled:bool, group:int, role, use_wpa3_on_5:bool}, mist_configured:bool, mist_nac{enabled:bool, network}, mnha_config{enabled:bool, icl{back_to_back:bool, encrypted:bool}, node_macs[], redundancy_groups{*:{primary_node, probe_host}}}, model, modified_time:num, mqtt_config{broker_host, broker_port:int, broker_proto, default_topic, enabled:bool, format, password, username}, msp_id, name, networks[]{created_time:num, disallow_mist_services:bool, gateway, gateway6, id, internal_access{enabled:bool}, internet_access{create_simple_service_policy:bool, destination_nat{*:{…}}, enabled:bool, restricted:bool, static_nat{*:{…}}}, isolation:bool, modified_time:num, multicast{disable_igmp:bool, enabled:bool, groups{*:{…}}}, name, org_id, routed_for_networks[], subnet, subnet6, tenants{*:{addresses[]}}, vlan_id{}, vpn_access{*:{advertised_subnet, allow_ping:bool, destination_nat{*:{…}}, nat_pool, no_readvertise_to_lan_bgp:bool, no_readvertise_to_lan_ospf:bool, no_readvertise_to_overlay:bool, other_vrfs[], routed:bool, source_nat{…}, static_nat{*:{…}}, summarized_subnet, summarized_subnet_to_lan_bgp, summarized_subnet_to_lan_ospf}}, zone_id}, notes, ntp_servers[], oob_ip_config{gateway, ip, netmask, node1{gateway, ip, netmask, type, use_mgmt_vrf:bool, use_mgmt_vrf_for_host_out:bool, vlan_id{…}}, type, use_mgmt_vrf:bool, use_mgmt_vrf_for_host_out:bool, vlan_id{}}, org_id, orientation:int, ospf_areas{*:{include_loopback:bool, networks{*:{auth_keys{*:str}, auth_password, auth_type, bfd_minimum_interval:int, dead_interval:int, export_policy, hello_interval:int, import_policy, interface_type, metric:int, no_readvertise_to_overlay:bool, passive:bool}}, type}}, ospf_config{areas{*:{no_summary:bool}}, enabled:bool, export_policy, import_policy, reference_bandwidth{}}, other_ip_configs{*:{evpn_anycast:bool, ip, ip6, netmask, netmask6, type, type6}}, path_preferences{*:{paths[]{cost:int, disabled:bool, gateway_ip, internet_access:bool, name, networks[], target_ips[], type, wan_name}, strategy}}, poe_passthrough:bool, port_config{*:{ae_disable_lacp:bool, ae_idx, ae_lacp_force_up:bool, aggregated:bool, critical:bool, description, disable_autoneg:bool, disabled:bool, dsl_type, dsl_vci:int, dsl_vpi:int, duplex, ip_config{dns[], dns_suffix[], gateway, gateway6, ip, ip6, mnha_vip, netmask, netmask6, network, poser_password, pppoe_auth, pppoe_username, type, type6}, lte_apn, lte_auth, lte_backup:bool, lte_password, lte_username, mtu:int, name, networks[], outer_vlan_id:int, poe_disabled:bool, poe_keep_state_when_reboot:bool, port_network, preserve_dscp:bool, redundant:bool, redundant_group:int, reth_idx{}, reth_node, reth_nodes[], speed, ssr_no_virtual_mac:bool, svr_port_range, traffic_shaping{class_percentages[]:int, enabled:bool, max_tx_kbps:int}, usage, vlan_id{}, vpn_paths{*:{bfd_profile, bfd_use_tunnel_mode:bool, preference:int, role, traffic_shaping{…}}}, wan_arp_policer, wan_ext_ip, wan_ext_ip6, wan_extra_routes{*:{via}}, wan_extra_routes6{*:{via}}, wan_networks[], wan_probe_override{hostnames[], http{…}, ip6s[], ips[], probe_profile}, wan_source_nat{disabled:bool, nat6_pool, nat_pool}, wan_speedtest_mode, wan_type}}, port_config_overwrite{*:{description, disabled:bool, duplex, mac_limit{}, poe_disabled:bool, poe_keep_state_when_reboot:bool, port_network, speed}}, port_mirroring{port_mirror{family_type, ingress_port_ids[], output_port_id, rate:int, run_length:int}}, port_usages{*:{all_networks:bool, allow_dhcpd:bool, allow_multiple_supplicants:bool, bypass_auth_when_server_down:bool, bypass_auth_when_server_down_for_unknown_client:bool, bypass_auth_when_server_down_for_voip:bool, community_vlan_id:int, description, disable_autoneg:bool, disabled:bool, duplex, dynamic_vlan_networks[], enable_mac_auth:bool, enable_qos:bool, guest_network, inter_isolation_network_link:bool, inter_switch_link:bool, keep_session_for_idle_client:bool, mac_auth_only:bool, mac_auth_preferred:bool, mac_auth_protocol, mac_limit{}, mcast_router_link:bool, mode, mtu{}, networks[], no_local_port_config:bool, persist_mac:bool, poe_disabled:bool, poe_keep_state_when_reboot:bool, poe_priority, port_auth, port_network, reauth_interval{}, reset_default_when, rules[]{description, equals, equals_any[], expression, src, usage}, server_fail_network, server_fail_retry_interval:int, server_reject_network, speed, storm_control{disable_port:bool, no_broadcast:bool, no_multicast:bool, no_registered_multicast:bool, no_unknown_unicast:bool, percentage:int}, stp_disable:bool, stp_edge:bool, stp_no_root_port:bool, stp_p2p:bool, stp_required:bool, ui_evpntopo_id, use_vstp:bool, voip_network}}, pwr_config{base:int, prefer_usb_over_wifi:bool}, radio_config{allow_rrm_disable:bool, ant_gain_24:int, ant_gain_5:int, ant_gain_6:int, antenna_mode, antenna_select, band_24{allow_rrm_disable:bool, ant_gain:int, antenna_mode, bandwidth:int, channel:int, channels[]:int, disabled:bool, power:int, power_max:int, power_min:int, preamble}, band_24_usage, band_5{allow_rrm_disable:bool, ant_gain:int, antenna_beam_pattern, antenna_mode, bandwidth:int, channel:int, channels[]:int, disabled:bool, power:int, power_max:int, power_min:int, preamble}, band_5_on_24_radio{allow_rrm_disable:bool, ant_gain:int, antenna_beam_pattern, antenna_mode, bandwidth:int, channel:int, channels[]:int, disabled:bool, power:int, power_max:int, power_min:int, preamble}, band_6{allow_rrm_disable:bool, ant_gain:int, antenna_beam_pattern, antenna_mode, bandwidth:int, channel:int, channels[]:int, disabled:bool, power:int, power_max:int, power_min:int, preamble, standard_power:bool}, full_automatic_rrm:bool, indoor_use:bool, rrm_managed:bool, scanning_enabled:bool}, radius_config{acct_immediate_update:bool, acct_interim_interval:int, acct_servers[]{host, keywrap_enabled:bool, keywrap_format, keywrap_kek, keywrap_mack, port{…}, secret}, auth_server_selection, auth_servers[]{host, keywrap_enabled:bool, keywrap_format, keywrap_kek, keywrap_mack, port{…}, require_message_authenticator:bool, secret}, auth_servers_retries:int, auth_servers_timeout:int, coa_enabled:bool, coa_port{}, fast_dot1x_timers:bool, network, no_resolve_radius_hostname:bool, source_ip}, remote_syslog{archive{files{…}, size}, cacerts[], console{contents[]{…}}, enabled:bool, files[]{archive{…}, contents[]{…}, enable_tls:bool, explicit_priority:bool, file, match, structured_data:bool}, network, send_to_all_servers:bool, servers[]{contents[]{…}, explicit_priority:bool, facility, host, match, port{…}, protocol, routing_instance, server_name, severity, source_address, structured_data:bool, tag}, time_format, users[]{contents[]{…}, match, user}}, role, router_id, routing_policies{*:{terms[]{actions{…}, matching{…}}}}, serial, …+22}
GET /sites/{site_id}/devices/{device_id}/derived — getSiteDeviceDerivedConfig
  → {}
```

### Sites Devices - Others

```
GET /sites/{site_id}/otherdevices — listSiteOtherDevices
  q: vendor, mac, serial, model, name, limit:int, page:int
  → []{created_time:num, device_mac, id, mac, model, modified_time:num, name, org_id, serial, site_id, state, vendor, vendor_api_id}
GET /sites/{site_id}/otherdevices/events/count — countSiteOtherDeviceEvents
  q: distinct=mac|site_id|type|vendor, type, start, end, duration, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /sites/{site_id}/otherdevices/events/search — searchSiteOtherDeviceEvents
  q: mac, device_mac, vendor, type, limit:int, start, end, duration, sort, search_after
  → {end:int, limit:int, next, results[]{device_mac, mac, org_id, site_id, text, timestamp:num, type, vendor}, start:int, total:int}
```

### Sites Devices - WAN Cluster

```
GET /sites/{site_id}/devices/{device_id}/ha — GetSiteDeviceHaClusterNode
  → {nodes[]{mac}}
```

### Sites Devices - Wired - Virtual Chassis

```
GET /sites/{site_id}/devices/{device_id}/vc — getSiteDeviceVirtualChassis
  → {config_type, id, locating:bool, mac, members[]{backup_version, bios_version, boot_partition, cpld_version, cpu_stat{idle:num, interrupt:num, load_avg[]:num, system:num, usage:num, user:num}, errors[]{feature, minimum_version, reason, since:int, type}, fans[]{airflow, name, rpm:int, status}, fpc_idx:int, fpga_version, last_seen:num, locating:bool, mac, memory_stat{usage:num}, model, optics_cpld_version, pending_version, pics[]{index:int, model_number, port_groups[]{…}}, poe{max_power:num, power_draw:num, status}, poe_version, power_cpld_version, psus[]{name, status}, re_fpga_version, recovery_version, serial, status, temperatures[]{celsius:num, name, status}, tmc_fpga_version, type, uboot_version, uptime:int, vc_links[]{neighbor_module_idx:int, neighbor_port_id, port_id}, vc_mode, vc_role, vc_state, version}, model, num_routing_engines:int, org_id, serial, site_id, status, type, vc_mac}
```

### Sites Devices - Wireless

```
GET /sites/{site_id}/devices/ap_channels — listSiteDeviceRadioChannels
  q: country_code
  → {band24_40mhz_allowed:bool, band24_channels{*:array}, band24_enabled:bool, band5_channels{*:array}, band5_enabled:bool, band6_channels{*:array}, band6_enabled:bool, certified:bool, code:int, dfs_ok:bool, key, name, uses}
GET /sites/{site_id}/devices/{device_id}/iot — getSiteDeviceIotPort
  → {*:int}
```

### Sites Events

```
GET /sites/{site_id}/events/fast_roam — listSiteRoamingEvents
  q: type=fail|none|success, limit:int, start, end, duration
  → {end:int, limit:int, next, results[]{ap_mac, client_mac, fromap, latency:num, ssid, subtype, timestamp:num, type}, start:int}
GET /sites/{site_id}/events/system/count — countSiteSystemEvents
  q: distinct=type, type, start, end, duration, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /sites/{site_id}/events/system/search — searchSiteSystemEvents
  q: type, limit:int, start, end, duration, sort, search_after
  → {end:int, limit:int, next, results[]{ap, ap_name, apfw, audit_id, bandwidth:int, channel:int, chassis_mac, count:int, device_name, device_type, ev_type, ext_ip, job_id, mac, model, node, org_id, port_id, power:int, pre_bandwidth:int, pre_channel:int, pre_power:int, pre_usage:int, reason, site_id, site_name, status, template_id, text, timestamp:num, tunnel_name, type, usage:int, version}, start:int, total:int}
```

### Sites EVPN Topologies

```
GET /sites/{site_id}/evpn_topologies — listSiteEvpnTopologies
  q: limit:int, page:int
  → []{created_time:num, evpn_options{auto_loopback_subnet, auto_loopback_subnet6, auto_router_id_subnet, auto_router_id_subnet6, core_as_border:bool, enable_inband_mgmt:bool, enable_inband_ztp:bool, overlay{…}, per_vlan_vga_v4_mac:bool, per_vlan_vga_v6_mac:bool, routed_at, underlay{…}, vs_instances{*:{…}}}, for_site:bool, id, modified_time:num, name, org_id, overwrite:bool, pod_names{*:str}, site_id}
GET /sites/{site_id}/evpn_topologies/{evpn_topology_id} — getSiteEvpnTopology
  → {created_time:num, evpn_options{auto_loopback_subnet, auto_loopback_subnet6, auto_router_id_subnet, auto_router_id_subnet6, core_as_border:bool, enable_inband_mgmt:bool, enable_inband_ztp:bool, overlay{as:int}, per_vlan_vga_v4_mac:bool, per_vlan_vga_v6_mac:bool, routed_at, underlay{as_base:int, routed_id_prefix, subnet, use_ipv6:bool}, vs_instances{*:{networks[]}}}, id, modified_time:num, name, org_id, overwrite:bool, pod_names{*:str}, site_id, switch_configs{*:{dhcpd_config{enabled:bool}, networks{*:{gateway, gateway6, isolation:bool, isolation_vlan_id, multicast{…}, subnet, subnet6, vlan_id{…}}}, other_ip_configs{*:{evpn_anycast:bool, ip, ip6, netmask, netmask6, type, type6}}, port_config{*:{ae_disable_lacp:bool, ae_idx:int, ae_lacp_force_up:bool, ae_lacp_passive:bool, ae_lacp_slow:bool, aggregated:bool, critical:bool, description, disable_autoneg:bool, duplex, dynamic_usage, esilag:bool, mtu:int, networks[], no_local_overwrite:bool, poe_disabled:bool, port_network, speed, usage}}, port_usages{*:{all_networks:bool, allow_dhcpd:bool, allow_multiple_supplicants:bool, bypass_auth_when_server_down:bool, bypass_auth_when_server_down_for_unknown_client:bool, bypass_auth_when_server_down_for_voip:bool, community_vlan_id:int, description, disable_autoneg:bool, disabled:bool, duplex, dynamic_vlan_networks[], enable_mac_auth:bool, enable_qos:bool, guest_network, inter_isolation_network_link:bool, inter_switch_link:bool, keep_session_for_idle_client:bool, mac_auth_only:bool, mac_auth_preferred:bool, mac_auth_protocol, mac_limit{…}, mcast_router_link:bool, mode, mtu{…}, networks[], no_local_port_config:bool, persist_mac:bool, poe_disabled:bool, poe_keep_state_when_reboot:bool, poe_priority, port_auth, port_network, reauth_interval{…}, reset_default_when, rules[]{…}, server_fail_network, server_fail_retry_interval:int, server_reject_network, speed, storm_control{…}, stp_disable:bool, stp_edge:bool, stp_no_root_port:bool, stp_p2p:bool, stp_required:bool, ui_evpntopo_id, use_vstp:bool, voip_network}}, router_id, vrf_config{enabled:bool}}}, switches[]{config{dhcpd_config{…}, networks{*:{…}}, other_ip_configs{*:{…}}, port_config{*:{…}}, port_usages{*:{…}}, router_id, vrf_config{…}}, deviceprofile_id, downlink_ips[], downlinks[], esilaglinks[], evpn_id:int, mac, model, pod:int, pods[]:int, role, router_id, site_id, suggested_downlinks[], suggested_esilaglinks[], suggested_uplinks[], uplinks[]}}
```

### Sites Gateway Templates

```
GET /sites/{site_id}/gatewaytemplates/derived — listSiteGatewayTemplatesDerived
  q: resolve:bool
  → []{additional_config_cmds[], bgp_config{*:{auth_key, bfd_minimum_interval:int, bfd_multiplier:int, disable_bfd:bool, export, export_policy, extended_v4_nexthop:bool, graceful_restart_time:int, hold_time:int, import, import_policy, local_as{…}, neighbor_as{…}, neighbors{*:{…}}, networks[], no_private_as:bool, no_readvertise_to_overlay:bool, tunnel_name, type, via, vpn_name, wan_name}}, created_time:num, dhcpd_config{enabled:bool}, dnsOverride:bool, dns_servers[], dns_suffix[], enable_zone_based_policies:bool, extra_routes{*:{via}}, extra_routes6{*:{via}}, gateway_matching{enable:bool, rules[]{…}}, gateway_mgmt{admin_sshkeys[], app_probing{…}, app_usage:bool, auto_signature_update{…}, config_revert_timer:int, disable_console:bool, disable_idp_pcap:bool, disable_oob:bool, disable_usb:bool, fips_enabled:bool, probe_hosts[], probe_hostsv6[], protect_re{…}, root_password, security_log_source_address, security_log_source_interface}, id, idp_profiles{*:{base_profile, created_time:num, id, modified_time:num, name, org_id, overwrites[]{…}}}, ip_configs{*:{ip, ip6, netmask, netmask6, secondary_ips[], type, type6}}, mnha_config{enabled:bool, icl{…}, node_macs[], redundancy_groups{*:{…}}}, modified_time:num, name, networks[]{created_time:num, disallow_mist_services:bool, gateway, gateway6, id, internal_access{…}, internet_access{…}, isolation:bool, modified_time:num, multicast{…}, name, org_id, routed_for_networks[], subnet, subnet6, tenants{*:{…}}, vlan_id{…}, vpn_access{*:{…}}, zone_id}, ntpOverride:bool, ntp_servers[], oob_ip_config{gateway, ip, netmask, node1{…}, type, use_mgmt_vrf:bool, use_mgmt_vrf_for_host_out:bool, vlan_id{…}}, org_id, path_preferences{*:{paths[]{…}, strategy}}, port_config{*:{ae_disable_lacp:bool, ae_idx, ae_lacp_force_up:bool, aggregated:bool, critical:bool, description, disable_autoneg:bool, disabled:bool, dsl_type, dsl_vci:int, dsl_vpi:int, duplex, ip_config{…}, lte_apn, lte_auth, lte_backup:bool, lte_password, lte_username, mtu:int, name, networks[], outer_vlan_id:int, poe_disabled:bool, poe_keep_state_when_reboot:bool, port_network, preserve_dscp:bool, redundant:bool, redundant_group:int, reth_idx{…}, reth_node, reth_nodes[], speed, ssr_no_virtual_mac:bool, svr_port_range, traffic_shaping{…}, usage, vlan_id{…}, vpn_paths{*:{…}}, wan_arp_policer, wan_ext_ip, wan_ext_ip6, wan_extra_routes{*:{…}}, wan_extra_routes6{*:{…}}, wan_networks[], wan_probe_override{…}, wan_source_nat{…}, wan_speedtest_mode, wan_type}}, router_id, routing_policies{*:{terms[]{…}}}, service_policies[]{action, antivirus{…}, appqoe{…}, ewf[]{…}, idp{…}, local_routing:bool, name, path_preference, secintel{…}, servicepolicy_id, services[], skyatp{…}, ssl_proxy{…}, syslog{…}, tenants[]}, snmp_config{client_list[]{…}, contact, description, enabled:bool, engine_id, engine_id_type, location, name, network, trap_groups[]{…}, v2c_config[]{…}, v3_config{…}, views[]{…}}, tunnel_configs{*:{auto_provision{…}, ike_lifetime:int, ike_mode, ike_proposals[]{…}, ipsec_lifetime:int, ipsec_proposals[]{…}, local_id, local_subnets[], mode, networks[], primary{…}, probe{…}, protocol, provider, psk, remote_subnets[], secondary{…}, version}}, tunnel_provider_options{jse{…}, prisma{…}, zscaler{…}}, type, url_filtering_deny_msg, vrf_config{enabled:bool}, vrf_instances{*:{networks[]}}}
```

### Sites Guests

```
GET /sites/{site_id}/guests — listSiteAllGuestAuthorizations
  q: wlan_id
  → []{access_code_email, ap_mac, auth_method, authorized:bool, authorized_expiring_time:num, authorized_time:num, company, email, field1, field2, field3, field4, mac, minutes:int, name, random_mac:bool, ssid, wlan_id}
GET /sites/{site_id}/guests/count — countSiteGuestAuthorizations
  q: distinct=auth_method|company|ssid, start, end, duration, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /sites/{site_id}/guests/derived — listSiteAllGuestAuthorizationsDerived
  q: wlan_id, cross_site:bool
  → []{access_code_email, ap_mac, auth_method, authorized:bool, authorized_expiring_time:num, authorized_time:num, company, email, field1, field2, field3, field4, mac, minutes:int, name, random_mac:bool, ssid, wlan_id}
GET /sites/{site_id}/guests/search — searchSiteGuestAuthorization
  q: wlan_id, auth_method, ssid, limit:int, start, end, duration, sort, search_after
  → {end:int, limit:int, next, results[]{access_code_email, ap_mac, auth_method, authorized:bool, authorized_expiring_time:num, authorized_time:num, company, email, field1, field2, field3, field4, mac, minutes:int, name, random_mac:bool, ssid, wlan_id}, start:int, total:int}
GET /sites/{site_id}/guests/{guest_mac} — getSiteGuestAuthorization
  → {access_code_email, ap_mac, auth_method, authorized:bool, authorized_expiring_time:num, authorized_time:num, company, email, field1, field2, field3, field4, mac, minutes:int, name, random_mac:bool, ssid, wlan_id}
```

### Sites IDP Profiles

```
GET /sites/{site_id}/idpprofiles/derived — listSiteIdpProfilesDerived
  q: limit:int, page:int
  → []{created_time:num, fallback_action, id, max_filesize:int, mime_whitelist[], modified_time:num, name, org_id, protocols[], site_id, url_whitelist[]}
```

### Sites Insights

```
GET /sites/{site_id}/insights — getSiteInsightMetrics
  q: metrics*, start, end, duration, interval, limit:int, page:int
  → {end:int, interval:int, limit:int, results[]{}, start:int}
GET /sites/{site_id}/insights/ap/{device_id}/stats — getSiteInsightMetricsForAP
  q: metrics*, start, end, duration, interval, limit:int, page:int
  → {end:int, interval:int, limit:int, page:int, results[]{}, rt[], start:int}
GET /sites/{site_id}/insights/client/{client_mac} — getSiteInsightMetricsForClient
  q: metrics*, start, end, duration, interval, limit:int, page:int
  → {end:int, interval:int, limit:int, results[]{}, start:int}
GET /sites/{site_id}/insights/device/{device_mac}/{metric} — getSiteInsightMetricsForDevice
  q: port_id, start, end, duration, interval, limit:int, page:int
  → {end:int, interval:int, limit:int, page:int, results[]{}, rt[], start:int}
GET /sites/{site_id}/insights/gateway/{device_id}/stats — getSiteInsightMetricsForGateway
  q: metrics*, port_id, start, end, duration, interval, limit:int, page:int
  → {end:int, interval:int, limit:int, page:int, results[]{}, rt[], start:int}
GET /sites/{site_id}/insights/mxedge/{device_mac}/{metric} — getSiteInsightMetricsForMxEdge
  q: port_id, start, end, duration, interval, limit:int, page:int
  → {end:int, interval:int, limit:int, page:int, results[]{}, rt[], start:int}
GET /sites/{site_id}/insights/switch/{device_mac}/{metric} — getSiteInsightMetricsForSwitch
  q: port_id, start, end, duration, interval, limit:int, page:int
  → {end:int, interval:int, limit:int, page:int, results[]{}, rt[], start:int}
```

### Sites JSE

```
GET /sites/{site_id}/setting/jse/info — getSiteJseInfo
  → {cloud_name, org_names[], username}
```

### Sites Licenses

```
GET /sites/{site_id}/licenses/usages — getSiteLicenseUsage
  → {org_entitled{*:int}, svna_enabled:bool, trial_enabled:bool, usages{*:int}, vna_eligible:bool, vna_ui:bool, wvna_eligible:bool}
```

### Sites Location

```
GET /sites/{site_id}/location/coverage — getSiteBeamCoverageOverview
  q: map_id, type=asset|client|sdkclient, client_type, duration, resolution=default|fine, start, end
  → {beams_means[][]:num, end:int, gridsize:num, result_def[], results[][]:num, start:int}
GET /sites/{site_id}/location/ml/current — getSiteMachineLearningCurrentStat
  q: map_id
  → []{}
GET /sites/{site_id}/location/ml/defaults — getSiteDefaultPlfForModels
  → []{}
```

### Sites Map Stacks

```
GET /sites/{site_id}/mapstacks — listSiteMapStacks
  q: limit:int, page:int, name
  → []{created_time:num, id, modified_time:num, name, org_id, site_id}
GET /sites/{site_id}/mapstacks/{mapstack_id} — getSiteMapStack
  → {created_time:num, id, modified_time:num, name, org_id, site_id}
```

### Sites Maps

```
GET /sites/{site_id}/maps — listSiteMaps
  q: mapstack_id, limit:int, page:int
  → []{created_time:num, flags{*:int}, for_site:bool, geofences[]{name, vertices[]{…}}, height:int, height_m:num, id, latlng_br{lat, lng}, latlng_tl{lat, lng}, locked:bool, mapstack_floor:int, mapstack_id, modified_time:num, name, occupancy_limit:int, org_id, orientation:int, origin_x:int, origin_y:int, ppm:num, site_id, sitesurvey_path[]{coordinate, id, name, nodes[]{…}}, thumbnail_url, type, url, view, wall_path{coordinate, nodes[]{…}}, wayfinding{micello{…}, snap_to_path:bool}, wayfinding_path{coordinate, nodes[]{…}}, width:int, width_m:num}
GET /sites/{site_id}/maps/{map_id} — getSiteMap
  → {created_time:num, flags{*:int}, for_site:bool, geofences[]{name, vertices[]{X:num, Y:num}}, height:int, height_m:num, id, latlng_br{lat, lng}, latlng_tl{lat, lng}, locked:bool, mapstack_floor:int, mapstack_id, modified_time:num, name, occupancy_limit:int, org_id, orientation:int, origin_x:int, origin_y:int, ppm:num, site_id, sitesurvey_path[]{coordinate, id, name, nodes[]{edges{*:str}, name, position{…}}}, thumbnail_url, type, url, view, wall_path{coordinate, nodes[]{edges{*:str}, name, position{…}}}, wayfinding{micello{account_key, default_level_id:int, map_id}, snap_to_path:bool}, wayfinding_path{coordinate, nodes[]{edges{*:str}, name, position{…}}}, width:int, width_m:num}
```

### Sites Maps - Auto-placement

```
GET /sites/{site_id}/maps/{map_id}/auto_orient — getSiteApAutoOrientation
  → {est_time_left:num, start_time:num, status, stop_time:num}
GET /sites/{site_id}/maps/{map_id}/auto_placement — getSiteApAutoplacement
  → {end_time:num, est_time_left:num, start_time:int, status}
```

### Sites Maps - Auto-Zone

```
GET /sites/{site_id}/maps/{map_id}/auto_zones — getSiteMapAutoZoneStatus
  → {status, zones[]{name, vertices[]{x:int, y:int}}}
```

### Sites Marvis Configs

```
GET /sites/{site_id}/marvis_configs/count — countSiteMarvisConfigActions
  q: distinct, mac, type, src, admin_id, op, port_id, vlan_ids:int, reason, limit:int, start, end, duration
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /sites/{site_id}/marvis_configs/search — searchSiteMarvisConfigActions
  q: mac, type, src, admin_id, op, port_id, vlan_ids:int, reason, limit:int, start, end, duration
  → {end:int, limit:int, results[]{admin_id, id, mac, op, org_id, port_id, reason, site_id, src, timestamp:num, type, vlan_ids[]:int}, start:int, total:int}
```

### Sites MxEdges

```
GET /sites/{site_id}/mxedges — listSiteMxEdges
  q: limit:int, page:int
  → []{created_time:num, for_site:bool, id, mac, magic, model, modified_time:num, mxagent_registered:bool, mxcluster_id, mxedge_mgmt{config_auto_revert:bool, fips_enabled:bool, mist_password, oob_ip_type, oob_ip_type6, root_password}, name, notes, ntp_servers[], oob_ip_config{autoconf6:bool, dhcp6:bool, dns[], gateway, gateway6, ip, ip6, netmask, netmask6, type, type6}, org_id, proxy{disabled:bool, url}, services[], site_id, tunterm_dhcpd_config{enabled:bool, servers[], type}, tunterm_extra_routes{*:{via}}, tunterm_igmp_snooping_config{enabled:bool, querier{…}, vlan_ids{…}}, tunterm_ip_config{gateway, gateway6, ip, ip6, netmask, netmask6}, tunterm_monitoring[][]{host, port:int, protocol, src_vlan_id:int, timeout:int}, tunterm_multicast_config{mdns{…}, ssdp{…}}, tunterm_other_ip_configs{*:{ip, netmask}}, tunterm_port_config{downstream_ports[], separate_upstream_downstream:bool, upstream_port_vlan_id{…}, upstream_ports[]}, tunterm_registered:bool, tunterm_switch_config{enabled:bool}, versions{mxagent, tunterm}}
GET /sites/{site_id}/mxedges/events/count — countSiteMxEdgeEvents
  q: distinct=mxcluster_id|mxedge_id|package|type, mxedge_id, mxcluster_id, type, service, start, end, duration, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /sites/{site_id}/mxedges/events/search — searchSiteMistEdgeEvents
  q: mxedge_id, mxcluster_id, type, service, component, limit:int, start, end, duration, sort, search_after
  → {end:int, limit:int, next, page:int, results[]{audit_id, component, device_id, device_type, from_version, mac, mxcluster_id, mxedge_id, mxedge_name, org_id, package, service, severity, sys_info.usage{resource, severity}, text, timestamp:num, to_version, type}, start:int}
GET /sites/{site_id}/mxedges/{mxedge_id} — getSiteMxEdge
```

### Sites Network Templates

```
GET /sites/{site_id}/networktemplates/derived — listSiteNetworkTemplatesDerived
  q: resolve:bool
  → {acl_policies[]{actions[]{action, dst_tag}, disabled:bool, name, src_tags[]}, acl_tags{*:{ether_types[], gbp_tag:int, macs[], network, port_usage, radius_group, specs[]{port_range, protocol}, subnets[], type}}, additional_config_cmds[], bgp_config{*:{auth_key, bfd_minimum_interval:int, export_policy, hold_time{}, import_policy, local_as{}, neighbors{*:{export_policy, hold_time{…}, import_policy, multihop_ttl:int, neighbor_as{…}}}, networks[], type}}, created_time:num, dhcp_snooping{all_networks:bool, enable_arp_spoof_check:bool, enable_ip_source_guard:bool, enabled:bool, networks[]}, dns_servers[], dns_suffix[], extra_routes{*:{discard:bool, metric:int, next_qualified{*:{metric:int, preference:int}}, no_resolve:bool, preference:int, tag:int, via{}}}, extra_routes6{*:{discard:bool, metric:int, next_qualified{*:{metric:int, preference:int}}, no_resolve:bool, preference:int, via{}}}, id, import_org_networks[], mist_nac{enabled:bool, network}, modified_time:num, multicast_config{anycast_rp:bool, peg_enabled:bool, rp_ip, rp_mac, sbd_subnet, sbd_vlan_id:int, sbd_wan_rpf:bool}, name, networks{*:{gateway, gateway6, isolation:bool, isolation_vlan_id, multicast{disable_pim{…}, enabled:bool, igmp_version}, subnet, subnet6, vlan_id{}}}, ntp_servers[], org_id, ospf_areas{*:{include_loopback:bool, networks{*:{auth_keys{*:str}, auth_password, auth_type, bfd_minimum_interval:int, dead_interval:int, export_policy, hello_interval:int, import_policy, interface_type, metric:int, no_readvertise_to_overlay:bool, passive:bool}}, type}}, port_mirroring{*:{input_networks_ingress[], input_port_ids_egress[], input_port_ids_ingress[], output_ip_address, output_network, output_port_id}}, port_usages{*:{all_networks:bool, allow_dhcpd:bool, allow_multiple_supplicants:bool, bypass_auth_when_server_down:bool, bypass_auth_when_server_down_for_unknown_client:bool, bypass_auth_when_server_down_for_voip:bool, community_vlan_id:int, description, disable_autoneg:bool, disabled:bool, duplex, dynamic_vlan_networks[], enable_mac_auth:bool, enable_qos:bool, guest_network, inter_isolation_network_link:bool, inter_switch_link:bool, keep_session_for_idle_client:bool, mac_auth_only:bool, mac_auth_preferred:bool, mac_auth_protocol, mac_limit{}, mcast_router_link:bool, mode, mtu{}, networks[], no_local_port_config:bool, persist_mac:bool, poe_disabled:bool, poe_keep_state_when_reboot:bool, poe_priority, port_auth, port_network, reauth_interval{}, reset_default_when, rules[]{description, equals, equals_any[], expression, src, usage}, server_fail_network, server_fail_retry_interval:int, server_reject_network, speed, storm_control{disable_port:bool, no_broadcast:bool, no_multicast:bool, no_registered_multicast:bool, no_unknown_unicast:bool, percentage:int}, stp_disable:bool, stp_edge:bool, stp_no_root_port:bool, stp_p2p:bool, stp_required:bool, ui_evpntopo_id, use_vstp:bool, voip_network}}, radius_config{acct_immediate_update:bool, acct_interim_interval:int, acct_servers[]{host, keywrap_enabled:bool, keywrap_format, keywrap_kek, keywrap_mack, port{…}, secret}, auth_server_selection, auth_servers[]{host, keywrap_enabled:bool, keywrap_format, keywrap_kek, keywrap_mack, port{…}, require_message_authenticator:bool, secret}, auth_servers_retries:int, auth_servers_timeout:int, coa_enabled:bool, coa_port{}, fast_dot1x_timers:bool, network, no_resolve_radius_hostname:bool, source_ip}, remote_syslog{archive{files{…}, size}, cacerts[], console{contents[]{…}}, enabled:bool, files[]{archive{…}, contents[]{…}, enable_tls:bool, explicit_priority:bool, file, match, structured_data:bool}, network, send_to_all_servers:bool, servers[]{contents[]{…}, explicit_priority:bool, facility, host, match, port{…}, protocol, routing_instance, server_name, severity, source_address, structured_data:bool, tag}, time_format, users[]{contents[]{…}, match, user}}, remove_existing_configs:bool, routing_policies{*:{terms[]{actions{…}, matching{…}, name}}}, snmp_config{client_list[]{client_list_name, clients[]}, contact, description, enabled:bool, engine_id, engine_id_type, location, name, network, trap_groups[]{categories[], group_name, targets[], version}, v2c_config[]{authorization, client_list_name, community_name, view}, v3_config{notify[]{…}, notify_filter[]{…}, target_address[]{…}, target_parameters[]{…}, usm[]{…}, vacm{…}}, views[]{include:bool, oid, view_name}}, switch_matching{enable:bool, rules[]{additional_config_cmds[], aoscx_internal_vlan_range, default_port_usage, ip_config{…}, name, oob_ip_config{…}, port_config{*:{…}}, port_mirroring{*:{…}}, stp_config{…}, switch_mgmt{…}}}, switch_mgmt{ap_affinity_threshold:int, cli_banner, cli_idle_timeout:int, config_revert_timer:int, dhcp_option_fqdn:bool, disable_oob_down_alarm:bool, enable_hw_resource_monitor:bool, fips_enabled:bool, local_accounts{*:{password, role}}, mxedge_proxy_host, mxedge_proxy_port{}, protect_re{allowed_services[], custom[]{…}, enabled:bool, hit_count:bool, trusted_hosts[]}, radius{auth_servers[]{…}, auth_servers_retries:int, auth_servers_timeout:int, enabled:bool, network, use_different_radius:bool}, remove_existing_configs:bool, root_password, tacacs{acct_servers[]{…}, default_role, enabled:bool, network, tacplus_servers[]{…}}, use_mxedge_proxy:bool}, vrf_config{enabled:bool}, vrf_instances{*:{aggregate_routes{*:{discard:bool, metric:int, preference:int}}, aggregate_routes6{*:{discard:bool, metric:int, preference:int}}, evpn_auto_loopback_subnet, evpn_auto_loopback_subnet6, extra_routes{*:{via}}, extra_routes6{*:{via}}, multicast_config{anycast_rp:bool, peg_enabled:bool, rp_ip, rp_mac, sbd_subnet, sbd_vlan_id:int, sbd_wan_rpf:bool}, networks[]}}}
```

### Sites Networks

```
GET /sites/{site_id}/networks/derived — listSiteNetworksDerived
  q: resolve:bool
  → []{created_time:num, disallow_mist_services:bool, gateway, gateway6, id, internal_access{enabled:bool}, internet_access{create_simple_service_policy:bool, destination_nat{*:{…}}, enabled:bool, restricted:bool, static_nat{*:{…}}}, isolation:bool, modified_time:num, multicast{disable_igmp:bool, enabled:bool, groups{*:{…}}}, name, org_id, routed_for_networks[], subnet, subnet6, tenants{*:{addresses[]}}, vlan_id{}, vpn_access{*:{advertised_subnet, allow_ping:bool, destination_nat{*:{…}}, nat_pool, no_readvertise_to_lan_bgp:bool, no_readvertise_to_lan_ospf:bool, no_readvertise_to_overlay:bool, other_vrfs[], routed:bool, source_nat{…}, static_nat{*:{…}}, summarized_subnet, summarized_subnet_to_lan_bgp, summarized_subnet_to_lan_ospf}}, zone_id}
```

### Sites Psks

```
GET /sites/{site_id}/psks — listSitePsks
  q: ssid, role, name, limit:int, page:int
  → []{admin_sso_id, created_time:num, email, expire_time:int, expiry_notification_time:int, id, mac, macs[], max_usage:int, modified_time:num, name, note, notify_expiry:bool, notify_on_create_or_edit:bool, old_passphrase, org_id, passphrase, role, site_id, ssid, usage, usermac_labels[], vlan_id{}, vlan_name}
GET /sites/{site_id}/psks/{psk_id} — getSitePsk
  → {admin_sso_id, created_time:num, email, expire_time:int, expiry_notification_time:int, id, mac, macs[], max_usage:int, modified_time:num, name, note, notify_expiry:bool, notify_on_create_or_edit:bool, old_passphrase, org_id, passphrase, role, site_id, ssid, usage, usermac_labels[], vlan_id{}, vlan_name}
```

### Sites RF Templates

```
GET /sites/{site_id}/rftemplates/derived — listSiteRfTemplatesDerived
  q: resolve:bool
  → []{ant_gain_24:int, ant_gain_5:int, ant_gain_6:int, band_24{allow_rrm_disable:bool, ant_gain:int, antenna_mode, bandwidth:int, channels[]:int, disabled:bool, power:int, power_max:int, power_min:int, preamble}, band_24_usage, band_5{allow_rrm_disable:bool, ant_gain:int, antenna_mode, bandwidth:int, channels[]:int, disabled:bool, power:int, power_max:int, power_min:int, preamble}, band_5_on_24_radio{allow_rrm_disable:bool, ant_gain:int, antenna_mode, bandwidth:int, channels[]:int, disabled:bool, power:int, power_max:int, power_min:int, preamble}, band_6{allow_rrm_disable:bool, ant_gain:int, antenna_mode, bandwidth:int, channels[]:int, disabled:bool, power:int, power_max:int, power_min:int, preamble, standard_power:bool}, country_code, created_time:num, enable_unii_4:bool, for_site:bool, id, model_specific{*:{ant_gain_24:int, ant_gain_5:int, ant_gain_6:int, band_24{…}, band_24_usage, band_5{…}, band_5_on_24_radio{…}, band_6{…}}}, modified_time:num, name, org_id, scanning_enabled:bool}
```

### Sites Rfdiags

```
GET /sites/{site_id}/rfdiags — getSiteSiteRfdiagRecording
  q: start, end, duration, limit:int, page:int
  → [][]{asset_id, asset_name, client_name, duration:int, end_time:int, frame_count:int, id, mac, map_id, name, next, raw_events, ready:bool, sdkclient_id, sdkclient_name, sdkclient_uuid, start_time:int, type, url}
GET /sites/{site_id}/rfdiags/{rfdiag_id} — getSiteRfdiagRecording
  → []{asset_id, asset_name, client_name, duration:int, end_time:int, frame_count:int, id, mac, map_id, name, next, raw_events, ready:bool, sdkclient_id, sdkclient_name, sdkclient_uuid, start_time:int, type, url}
GET /sites/{site_id}/rfdiags/{rfdiag_id}/download — downloadSiteRfdiagRecording
  → str
```

### Sites Rogues

```
GET /sites/{site_id}/insights/rogues — listSiteRogueAPs
  q: type=honeypot|lan|others|spoof, limit:int, start, end, duration, interval
  → {end:int, limit:int, next, results[]{ap_mac, avg_rssi:num, bssid, channel, delta_x:num, delta_y:num, num_aps:int, seen_on_lan:bool, ssid, times_heard:int}, start:int}
GET /sites/{site_id}/insights/rogues/clients — listSiteRogueClients
  q: limit:int, start, end, duration, interval
  → {end:int, limit:int, next, results[]{annotation, ap_mac, avg_rssi:num, band, bssid, client_mac, num_aps:int}, start:int}
GET /sites/{site_id}/rogues/events/count — countSiteRogueEvents
  q: distinct=ap|bssid|ssid|type, type=honeypot|lan|others|spoof, ssid, bssid, ap_mac, channel, seen_on_lan:bool, start, end, duration, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /sites/{site_id}/rogues/events/search — searchSiteRogueEvents
  q: type=honeypot|lan|others|spoof, ssid, bssid, ap_mac, channel:int, seen_on_lan:bool, limit:int, start, end, duration, sort, search_after
  → {end:int, limit:int, next, results[]{ap, bssid, channel:int, rssi:int, ssid, timestamp:num}, start:int, total:int}
GET /sites/{site_id}/rogues/{rogue_bssid} — getSiteRogueAP
  → {manufacture, seen_as_client:bool}
```

### Sites RRM

```
GET /sites/{site_id}/rrm/channel_scores/band/{band} — getSiteChannelScores
  q: ap, start, end
  → {results[]{channel:int, util_score:num, util_score_noise_floor:num, util_score_non_wifi:num, util_score_other:num, util_score_radar:num, util_score_undecodable_wifi:num, util_score_unknown_wifi:num}}
GET /sites/{site_id}/rrm/current — getSiteCurrentChannelPlanning
  → {band_24{*:{bandwidth:int, channel:int, curr_bandwidth:int, curr_channel:int, curr_power:int, curr_usage, power:int, usage}}, band_24_metric{avg_aps_per_channel:num, channel_distribution_uniformity:num, cochannel_neighbors:num, density:num, interferences{*:{radar:num}}, naps_by_channel{*:num}, naps_by_power{*:num}, neighbors:num, noise:num}, band_5{*:{bandwidth:int, channel:int, curr_bandwidth:int, curr_channel:int, curr_power:int, curr_usage, power:int, usage}}, band_5_metric{avg_aps_per_channel:num, channel_distribution_uniformity:num, cochannel_neighbors:num, density:num, interferences{*:{radar:num}}, naps_by_channel{*:num}, naps_by_power{*:num}, neighbors:num, noise:num}, band_6{*:{bandwidth:int, channel:int, curr_bandwidth:int, curr_channel:int, curr_power:int, curr_usage, power:int, usage}}, band_6_metric{avg_aps_per_channel:num, channel_distribution_uniformity:num, cochannel_neighbors:num, density:num, interferences{*:{radar:num}}, naps_by_channel{*:num}, naps_by_power{*:num}, neighbors:num, noise:num}, rftemplate{ant_gain_24:int, ant_gain_5:int, ant_gain_6:int, band_24{allow_rrm_disable:bool, ant_gain:int, antenna_mode, bandwidth:int, channels[]:int, disabled:bool, power:int, power_max:int, power_min:int, preamble}, band_24_usage, band_5{allow_rrm_disable:bool, ant_gain:int, antenna_mode, bandwidth:int, channels[]:int, disabled:bool, power:int, power_max:int, power_min:int, preamble}, band_5_on_24_radio{allow_rrm_disable:bool, ant_gain:int, antenna_mode, bandwidth:int, channels[]:int, disabled:bool, power:int, power_max:int, power_min:int, preamble}, band_6{allow_rrm_disable:bool, ant_gain:int, antenna_mode, bandwidth:int, channels[]:int, disabled:bool, power:int, power_max:int, power_min:int, preamble, standard_power:bool}, country_code, created_time:num, enable_unii_4:bool, for_site:bool, id, model_specific{*:{ant_gain_24:int, ant_gain_5:int, ant_gain_6:int, band_24{…}, band_24_usage, band_5{…}, band_5_on_24_radio{…}, band_6{…}}}, modified_time:num, name, org_id, scanning_enabled:bool}, rftemplate_id, rftemplate_name, status, timestamp:num}
GET /sites/{site_id}/rrm/current/devices/{device_id}/band/{band} — getSiteCurrentRrmConsiderations
  → {results[]{channel:int, noise:num, other_rssi:num, other_ssid, rssi:num, util_score:num, util_score_non_wifi:num, util_score_other:num}}
GET /sites/{site_id}/rrm/events — listSiteRrmEvents
  q: band=24|5|5-dedicated|5-selectable|6|6-dedicated|6-selectable, start, end, duration, limit:int, page:int
  → {end:int, limit:int, next, results[]{ap, audit_id, band, bandwidth:int, channel:int, event, power:int, pre_bandwidth:int, pre_channel:int, pre_power:num, pre_usage, timestamp:num, usage}, start:int}
GET /sites/{site_id}/rrm/neighbors/band/{band} — listSiteCurrentRrmNeighbors
  q: limit:int, page:int
  → {end:int, limit:int, next, results[]{mac, neighbors[]{mac, rssi:int}}, start:int}
```

### Sites RSSI Zones

```
GET /sites/{site_id}/rssizones — listSiteRssiZones
  q: limit:int, page:int
  → []{created_time:num, devices[]{device_id, rssi:int}, for_site:bool, id, modified_time:num, name, org_id, site_id}
GET /sites/{site_id}/rssizones/{rssizone_id} — getSiteRssiZone
  → []{created_time:num, devices[]{device_id, rssi:int}, for_site:bool, id, modified_time:num, name, org_id, site_id}
```

### Sites SecIntel Profiles

```
GET /sites/{site_id}/secintelprofiles/derived — listSiteSecIntelProfilesDerived
  q: resolve:bool
  → []{name, profiles[]{action, category}}
```

### Sites Security Zones

```
GET /sites/{site_id}/securityzones/derived — listSiteSecurityZonesDerived
  q: resolve:bool
  → []{created_time:num, id, modified_time:num, name, org_id}
```

### Sites Service Policies

```
GET /sites/{site_id}/servicepolicies/derived — listSiteServicePoliciesDerived
  q: resolve:bool
  → []{aamw{aamwprofile_id, enabled:bool, profile}, action, antivirus{avprofile_id, enabled:bool, profile}, appqoe{enabled:bool}, created_time:num, ewf[]{alert_only:bool, block_message, enabled:bool, profile}, id, idp{alert_only:bool, enabled:bool, idpprofile_id, profile}, local_routing:bool, modified_time:num, name, org_id, path_preference, secintel{enabled:bool, profile, secintelprofile_id}, services[], ssl_proxy{ciphers_category, enabled:bool}, tenants[]}
```

### Sites Services

```
GET /sites/{site_id}/services/derived — listSiteServicesDerived
  q: resolve:bool
  → []{addresses[], app_categories[], app_subcategories[], apps[], client_limit_down:int, client_limit_up:int, created_time:num, description, dscp{}, failover_policy, hostnames[], id, max_jitter{}, max_latency{}, max_loss{}, modified_time:num, name, org_id, service_limit_down:int, service_limit_up:int, sle_enabled:bool, specs[]{port_range, protocol}, ssr_relaxed_tcp_state_enforcement:bool, traffic_class, traffic_type, type, urls[]}
GET /sites/{site_id}/services/events/count — countSiteServicePathEvents
  q: distinct=mac|model|policy|port_id|site_id|type|vpn_name|vpn_path, type, text, vpn_name, vpn_path, policy, port_id, model, version, mac, start, end, duration, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /sites/{site_id}/services/events/search — searchSiteServicePathEvents
  q: type, text, peer_port_id, peer_mac, vpn_name, vpn_path, policy, port_id, model, version, mac, limit:int, start, end, duration, sort, search_after
  → {end:int, limit:int, next, results[]{mac, model, org_id, policy, port_id, site_id, text, timestamp:num, type, version, vpn_name, vpn_path}, start:int, total:int}
```

### Sites Setting

```
GET /sites/{site_id}/setting — getSiteSetting
  → {acl_policies[]{actions[]{action, dst_tag}, disabled:bool, name, src_tags[]}, acl_tags{*:{ether_types[], gbp_tag:int, macs[], network, port_usage, radius_group, specs[]{port_range, protocol}, subnets[], type}}, additional_config_cmds[], allow_mist:bool, analytic{enabled:bool}, ap_matching{enabled:bool, rules[]{match_model, name, port_config{*:{…}}}}, ap_port_config{model_specific{*:{}}}, ap_synthetic_test{additional_vlan_ids{}}, ap_updown_threshold:int, auto_placement{orientation:int, x:num, y:num}, auto_upgrade{custom_versions{*:str}, day_of_week, enabled:bool, time_of_day, version}, auto_upgrade_esl{allow_downgrade:bool, custom_versions{*:str}, day_of_week, enabled:bool, time_of_day, version}, auto_upgrade_linecard:bool, bgp_neighbor_updown_threshold:int, blacklist_url, ble_config{beacon_enabled:bool, beacon_rate:int, beacon_rate_mode, beam_disabled[]:int, custom_ble_packet_enabled:bool, custom_ble_packet_frame, custom_ble_packet_freq_msec:int, eddystone_uid_adv_power:int, eddystone_uid_beams, eddystone_uid_enabled:bool, eddystone_uid_freq_msec:int, eddystone_uid_instance, eddystone_uid_namespace, eddystone_url_adv_power:int, eddystone_url_beams, eddystone_url_enabled:bool, eddystone_url_freq_msec:int, eddystone_url_url, ibeacon_adv_power:int, ibeacon_beams, ibeacon_enabled:bool, ibeacon_freq_msec:int, ibeacon_major:int, ibeacon_minor:int, ibeacon_uuid, power:int, power_mode}, config_auto_revert:bool, config_push_policy{no_push:bool, push_window{enabled:bool, hours{…}}}, created_time:num, critical_url_monitoring{enabled:bool, monitors[]{url, vlan_id{…}}}, device_updown_threshold:int, dhcp_snooping{all_networks:bool, enable_arp_spoof_check:bool, enable_ip_source_guard:bool, enabled:bool, networks[]}, disabled_system_defined_port_usages[], dns_servers[], dns_suffix[], enable_unii_4:bool, engagement{dwell_tag_names{bounce, engaged, passerby, stationed}, dwell_tags{bounce, engaged, passerby, stationed}, hours{fri, mon, sat, sun, thu, tue, wed}, max_dwell:int, min_dwell:int}, evpn_options{auto_loopback_subnet, auto_loopback_subnet6, auto_router_id_subnet, auto_router_id_subnet6, core_as_border:bool, enable_inband_mgmt:bool, enable_inband_ztp:bool, overlay{as:int}, per_vlan_vga_v4_mac:bool, per_vlan_vga_v6_mac:bool, routed_at, underlay{as_base:int, routed_id_prefix, subnet, use_ipv6:bool}, vs_instances{*:{networks[]}}}, extra_routes{*:{discard:bool, metric:int, next_qualified{*:{metric:int, preference:int}}, no_resolve:bool, preference:int, tag:int, via{}}}, extra_routes6{*:{discard:bool, metric:int, next_qualified{*:{metric:int, preference:int}}, no_resolve:bool, preference:int, via{}}}, flags{*:str}, for_site:bool, gateway{additional_config_cmds[], bgp_config{*:{auth_key, bfd_minimum_interval:int, bfd_multiplier:int, disable_bfd:bool, export, export_policy, extended_v4_nexthop:bool, graceful_restart_time:int, hold_time:int, import, import_policy, local_as{…}, neighbor_as{…}, neighbors{*:{…}}, networks[], no_private_as:bool, no_readvertise_to_overlay:bool, tunnel_name, type, via, vpn_name, wan_name}}, created_time:num, dhcpd_config{enabled:bool}, dnsOverride:bool, dns_servers[], dns_suffix[], enable_zone_based_policies:bool, extra_routes{*:{via}}, extra_routes6{*:{via}}, gateway_matching{enable:bool, rules[]{…}}, gateway_mgmt{admin_sshkeys[], app_probing{…}, app_usage:bool, auto_signature_update{…}, config_revert_timer:int, disable_console:bool, disable_idp_pcap:bool, disable_oob:bool, disable_usb:bool, fips_enabled:bool, probe_hosts[], probe_hostsv6[], protect_re{…}, root_password, security_log_source_address, security_log_source_interface}, id, idp_profiles{*:{base_profile, created_time:num, id, modified_time:num, name, org_id, overwrites[]{…}}}, ip_configs{*:{ip, ip6, netmask, netmask6, secondary_ips[], type, type6}}, mnha_config{enabled:bool, icl{…}, node_macs[], redundancy_groups{*:{…}}}, modified_time:num, name, networks[]{created_time:num, disallow_mist_services:bool, gateway, gateway6, id, internal_access{…}, internet_access{…}, isolation:bool, modified_time:num, multicast{…}, name, org_id, routed_for_networks[], subnet, subnet6, tenants{*:{…}}, vlan_id{…}, vpn_access{*:{…}}, zone_id}, ntpOverride:bool, ntp_servers[], oob_ip_config{gateway, ip, netmask, node1{…}, type, use_mgmt_vrf:bool, use_mgmt_vrf_for_host_out:bool, vlan_id{…}}, org_id, path_preferences{*:{paths[]{…}, strategy}}, port_config{*:{ae_disable_lacp:bool, ae_idx, ae_lacp_force_up:bool, aggregated:bool, critical:bool, description, disable_autoneg:bool, disabled:bool, dsl_type, dsl_vci:int, dsl_vpi:int, duplex, ip_config{…}, lte_apn, lte_auth, lte_backup:bool, lte_password, lte_username, mtu:int, name, networks[], outer_vlan_id:int, poe_disabled:bool, poe_keep_state_when_reboot:bool, port_network, preserve_dscp:bool, redundant:bool, redundant_group:int, reth_idx{…}, reth_node, reth_nodes[], speed, ssr_no_virtual_mac:bool, svr_port_range, traffic_shaping{…}, usage, vlan_id{…}, vpn_paths{*:{…}}, wan_arp_policer, wan_ext_ip, wan_ext_ip6, wan_extra_routes{*:{…}}, wan_extra_routes6{*:{…}}, wan_networks[], wan_probe_override{…}, wan_source_nat{…}, wan_speedtest_mode, wan_type}}, router_id, routing_policies{*:{terms[]{…}}}, service_policies[]{action, antivirus{…}, appqoe{…}, ewf[]{…}, idp{…}, local_routing:bool, name, path_preference, secintel{…}, servicepolicy_id, services[], skyatp{…}, ssl_proxy{…}, syslog{…}, tenants[]}, snmp_config{client_list[]{…}, contact, description, enabled:bool, engine_id, engine_id_type, location, name, network, trap_groups[]{…}, v2c_config[]{…}, v3_config{…}, views[]{…}}, tunnel_configs{*:{auto_provision{…}, ike_lifetime:int, ike_mode, ike_proposals[]{…}, ipsec_lifetime:int, ipsec_proposals[]{…}, local_id, local_subnets[], mode, networks[], primary{…}, probe{…}, protocol, provider, psk, remote_subnets[], secondary{…}, version}}, tunnel_provider_options{jse{…}, prisma{…}, zscaler{…}}, type, url_filtering_deny_msg, vrf_config{enabled:bool}, vrf_instances{*:{networks[]}}}, gateway_additional_config_cmds[], gateway_mgmt{admin_sshkeys[], app_probing{apps[], custom_apps[]{…}, enabled:bool}, app_usage:bool, auto_signature_update{day_of_week, enable:bool, time_of_day}, config_revert_timer:int, disable_console:bool, disable_idp_pcap:bool, disable_oob:bool, disable_usb:bool, fips_enabled:bool, probe_hosts[], probe_hostsv6[], protect_re{allowed_services[], custom[]{…}, enabled:bool, hit_count:bool, trusted_hosts[]}, root_password, security_log_source_address, security_log_source_interface}, gateway_tunnel_updown_threshold:int, gateway_updown_threshold:int, id, iotproxy{enabled:bool, visionline{access_id, cacerts[], enabled:bool, host, password, port:int, username}}, juniper_srx{auto_upgrade{custom_versions{*:str}, enabled:bool, snapshot:bool, version}, gateways[]{api_key, api_password, api_url}, mist_nac_user_role_source, send_mist_nac_user_info:bool}, led{brightness:int, enabled:bool}, marvis{auto_operations{ap_insufficient_capacity:bool, ap_loop:bool, ap_non_compliant:bool, bounce_port_for_abnormal_poe_client:bool, disable_port_when_ddos_protocol_violation:bool, disable_port_when_rogue_dhcp_server_detected:bool, gateway_non_compliant:bool, switch_misconfigured_port:bool, switch_port_stuck:bool}}, mist_nac{enabled:bool, network}, mnha_config{enabled:bool, icl{back_to_back:bool, encrypted:bool}, node_macs[], redundancy_groups{*:{primary_node, probe_host}}}, modified_time:num, mxedge{mist_das{coa_servers[]{…}, enabled:bool}, mist_nac{acct_server_port:int, auth_server_port:int, client_ips{*:{…}}, enabled:bool, secret}, mist_nacedge{auth_ttl:int, caching_site_ids[], default_dot1x_vlan, default_vlan, enabled:bool, mxedge_hosts[]}, radsec{acct_servers[]{…}, auth_servers[]{…}, enabled:bool, match_ssid:bool, nas_ip_source, proxy_hosts[], server_selection, src_ip_source}}, mxedge_mgmt{config_auto_revert:bool, fips_enabled:bool, mist_password, oob_ip_type, oob_ip_type6, root_password}, mxtunnel{additional_mxtunnels{*:{clusters[]{…}, hello_interval:int, hello_retries:int, protocol, vlan_ids[]:int}}, ap_subnets[], auto_preemption{day_of_week, enabled:bool, time_of_day}, clusters[]{name, tunterm_hosts[]}, created_time:num, enabled:bool, for_site:bool, hello_interval:int, hello_retries:int, hosts[], id, modified_time:num, mtu:int, org_id, protocol, radsec{acct_servers[]{…}, auth_servers[]{…}, enabled:bool, use_mxedge:bool}, site_id, vlan_ids[]:int}, networks{*:{gateway, gateway6, isolation:bool, isolation_vlan_id, multicast{disable_pim{…}, enabled:bool, igmp_version}, subnet, subnet6, vlan_id{}}}, ntp_servers[], occupancy{assets_enabled:bool, clients_enabled:bool, min_duration:int, sdkclients_enabled:bool, unconnected_clients_enabled:bool}, org_id, ospf_areas{*:{include_loopback:bool, networks{*:{auth_keys{*:str}, auth_password, auth_type, bfd_minimum_interval:int, dead_interval:int, export_policy, hello_interval:int, import_policy, interface_type, metric:int, no_readvertise_to_overlay:bool, passive:bool}}, type}}, paloalto_networks{gateways[]{api_key, api_url}, mist_nac_user_role_source, send_mist_nac_user_info:bool}, persist_config_on_device:bool, port_mirroring{*:{input_networks_ingress[], input_port_ids_egress[], input_port_ids_ingress[], output_ip_address, output_network, output_port_id}}, port_usages{*:{all_networks:bool, allow_dhcpd:bool, allow_multiple_supplicants:bool, bypass_auth_when_server_down:bool, bypass_auth_when_server_down_for_unknown_client:bool, bypass_auth_when_server_down_for_voip:bool, community_vlan_id:int, description, disable_autoneg:bool, disabled:bool, duplex, dynamic_vlan_networks[], enable_mac_auth:bool, enable_qos:bool, guest_network, inter_isolation_network_link:bool, inter_switch_link:bool, keep_session_for_idle_client:bool, mac_auth_only:bool, mac_auth_preferred:bool, mac_auth_protocol, mac_limit{}, mcast_router_link:bool, mode, mtu{}, networks[], no_local_port_config:bool, persist_mac:bool, poe_disabled:bool, poe_keep_state_when_reboot:bool, poe_priority, port_auth, port_network, reauth_interval{}, reset_default_when, rules[]{description, equals, equals_any[], expression, src, usage}, server_fail_network, server_fail_retry_interval:int, server_reject_network, speed, storm_control{disable_port:bool, no_broadcast:bool, no_multicast:bool, no_registered_multicast:bool, no_unknown_unicast:bool, percentage:int}, stp_disable:bool, stp_edge:bool, stp_no_root_port:bool, stp_p2p:bool, stp_required:bool, ui_evpntopo_id, use_vstp:bool, voip_network}}, proxy{disabled:bool, url}, radio_config{allow_rrm_disable:bool, ant_gain_24:int, ant_gain_5:int, ant_gain_6:int, antenna_mode, antenna_select, band_24{allow_rrm_disable:bool, ant_gain:int, antenna_mode, bandwidth:int, channel:int, channels[]:int, disabled:bool, power:int, power_max:int, power_min:int, preamble}, band_24_usage, band_5{allow_rrm_disable:bool, ant_gain:int, antenna_beam_pattern, antenna_mode, bandwidth:int, channel:int, channels[]:int, disabled:bool, power:int, power_max:int, power_min:int, preamble}, band_5_on_24_radio{allow_rrm_disable:bool, ant_gain:int, antenna_beam_pattern, antenna_mode, bandwidth:int, channel:int, channels[]:int, disabled:bool, power:int, power_max:int, power_min:int, preamble}, band_6{allow_rrm_disable:bool, ant_gain:int, antenna_beam_pattern, antenna_mode, bandwidth:int, channel:int, channels[]:int, disabled:bool, power:int, power_max:int, power_min:int, preamble, standard_power:bool}, full_automatic_rrm:bool, indoor_use:bool, rrm_managed:bool, scanning_enabled:bool}, radius_config{acct_immediate_update:bool, acct_interim_interval:int, acct_servers[]{host, keywrap_enabled:bool, keywrap_format, keywrap_kek, keywrap_mack, port{…}, secret}, auth_server_selection, auth_servers[]{host, keywrap_enabled:bool, keywrap_format, keywrap_kek, keywrap_mack, port{…}, require_message_authenticator:bool, secret}, auth_servers_retries:int, auth_servers_timeout:int, coa_enabled:bool, coa_port{}, fast_dot1x_timers:bool, network, no_resolve_radius_hostname:bool, source_ip}, remote_syslog{archive{files{…}, size}, cacerts[], console{contents[]{…}}, enabled:bool, files[]{archive{…}, contents[]{…}, enable_tls:bool, explicit_priority:bool, file, match, structured_data:bool}, network, send_to_all_servers:bool, servers[]{contents[]{…}, explicit_priority:bool, facility, host, match, port{…}, protocol, routing_instance, server_name, severity, source_address, structured_data:bool, tag}, time_format, users[]{contents[]{…}, match, user}}, remove_existing_configs:bool, report_gatt:bool, rogue{allowed_vlan_ids[]:int, enabled:bool, honeypot_enabled:bool, min_duration:int, min_rogue_duration:int, min_rogue_rssi:int, min_rssi:int, whitelisted_bssids[], whitelisted_ssids[]}, routing_policies{*:{terms[]{actions{…}, matching{…}, name}}}, rtsa{app_waking:bool, disable_dead_reckoning:bool, disable_pressure_sensor:bool, enabled:bool, track_asset:bool}, simple_alert{arp_failure{client_count:int, duration:int, incident_count:int}, dhcp_failure{client_count:int, duration:int, incident_count:int}, dns_failure{client_count:int, duration:int, incident_count:int}}, site_id, skyatp{enabled:bool, send_ip_mac_mapping:bool}, sle_thresholds{capacity:int, coverage:int, throughput:int, time-to-connect:int}, snmp_config{client_list[]{client_list_name, clients[]}, contact, description, enabled:bool, engine_id, engine_id_type, location, name, network, trap_groups[]{categories[], group_name, targets[], version}, v2c_config[]{authorization, client_list_name, community_name, view}, v3_config{notify[]{…}, notify_filter[]{…}, target_address[]{…}, target_parameters[]{…}, usm[]{…}, vacm{…}}, views[]{include:bool, oid, view_name}}, srx_app{enabled:bool}, ssh_keys[], ssr{auto_upgrade{channel, custom_versions{*:str}, enabled:bool, version}, conductor_hosts[], conductor_token, disable_stats:bool, proxy{disabled:bool, url}}, status_portal{enabled:bool, hostnames[]}, switch{acl_policies[]{actions[]{…}, disabled:bool, name, src_tags[]}, acl_tags{*:{ether_types[], gbp_tag:int, macs[], network, port_usage, radius_group, specs[]{…}, subnets[], type}}, additional_config_cmds[], auto_upgrade{custom_versions{*:str}, enabled:bool, snapshot:bool}, bgp_config{*:{auth_key, bfd_minimum_interval:int, export_policy, hold_time{…}, import_policy, local_as{…}, neighbors{*:{…}}, networks[], type}}, created_time:num, dhcp_snooping{all_networks:bool, enable_arp_spoof_check:bool, enable_ip_source_guard:bool, enabled:bool, networks[]}, dns_servers[], dns_suffix[], extra_routes{*:{discard:bool, metric:int, next_qualified{*:{…}}, no_resolve:bool, preference:int, tag:int, via{…}}}, extra_routes6{*:{discard:bool, metric:int, next_qualified{*:{…}}, no_resolve:bool, preference:int, via{…}}}, id, import_org_networks[], mist_nac{enabled:bool, network}, modified_time:num, multicast_config{anycast_rp:bool, peg_enabled:bool, rp_ip, rp_mac, sbd_subnet, sbd_vlan_id:int, sbd_wan_rpf:bool}, name, networks{*:{gateway, gateway6, isolation:bool, isolation_vlan_id, multicast{…}, subnet, subnet6, vlan_id{…}}}, ntp_servers[], org_id, ospf_areas{*:{include_loopback:bool, networks{*:{…}}, type}}, port_mirroring{*:{input_networks_ingress[], input_port_ids_egress[], input_port_ids_ingress[], output_ip_address, output_network, output_port_id}}, port_usages{*:{all_networks:bool, allow_dhcpd:bool, allow_multiple_supplicants:bool, bypass_auth_when_server_down:bool, bypass_auth_when_server_down_for_unknown_client:bool, bypass_auth_when_server_down_for_voip:bool, community_vlan_id:int, description, disable_autoneg:bool, disabled:bool, duplex, dynamic_vlan_networks[], enable_mac_auth:bool, enable_qos:bool, guest_network, inter_isolation_network_link:bool, inter_switch_link:bool, keep_session_for_idle_client:bool, mac_auth_only:bool, mac_auth_preferred:bool, mac_auth_protocol, mac_limit{…}, mcast_router_link:bool, mode, mtu{…}, networks[], no_local_port_config:bool, persist_mac:bool, poe_disabled:bool, poe_keep_state_when_reboot:bool, poe_priority, port_auth, port_network, reauth_interval{…}, reset_default_when, rules[]{…}, server_fail_network, server_fail_retry_interval:int, server_reject_network, speed, storm_control{…}, stp_disable:bool, stp_edge:bool, stp_no_root_port:bool, stp_p2p:bool, stp_required:bool, ui_evpntopo_id, use_vstp:bool, voip_network}}, radius_config{acct_immediate_update:bool, acct_interim_interval:int, acct_servers[]{…}, auth_server_selection, auth_servers[]{…}, auth_servers_retries:int, auth_servers_timeout:int, coa_enabled:bool, coa_port{…}, fast_dot1x_timers:bool, network, no_resolve_radius_hostname:bool, source_ip}, remote_syslog{archive{…}, cacerts[], console{…}, enabled:bool, files[]{…}, network, send_to_all_servers:bool, servers[]{…}, time_format, users[]{…}}, remove_existing_configs:bool, routing_policies{*:{terms[]{…}}}, snmp_config{client_list[]{…}, contact, description, enabled:bool, engine_id, engine_id_type, location, name, network, trap_groups[]{…}, v2c_config[]{…}, v3_config{…}, views[]{…}}, switch_matching{enable:bool, rules[]{…}}, switch_mgmt{ap_affinity_threshold:int, cli_banner, cli_idle_timeout:int, config_revert_timer:int, dhcp_option_fqdn:bool, disable_oob_down_alarm:bool, enable_hw_resource_monitor:bool, fips_enabled:bool, local_accounts{*:{…}}, mxedge_proxy_host, mxedge_proxy_port{…}, protect_re{…}, radius{…}, remove_existing_configs:bool, root_password, tacacs{…}, use_mxedge_proxy:bool}, vrf_config{enabled:bool}, vrf_instances{*:{aggregate_routes{*:{…}}, aggregate_routes6{*:{…}}, evpn_auto_loopback_subnet, evpn_auto_loopback_subnet6, extra_routes{*:{…}}, extra_routes6{*:{…}}, multicast_config{…}, networks[]}}}, switch_matching{enable:bool, rules[]{additional_config_cmds[], aoscx_internal_vlan_range, default_port_usage, ip_config{…}, name, oob_ip_config{…}, port_config{*:{…}}, port_mirroring{*:{…}}, stp_config{…}, switch_mgmt{…}}}, switch_mgmt{ap_affinity_threshold:int, cli_banner, cli_idle_timeout:int, config_revert_timer:int, dhcp_option_fqdn:bool, disable_oob_down_alarm:bool, enable_hw_resource_monitor:bool, fips_enabled:bool, local_accounts{*:{password, role}}, mxedge_proxy_host, mxedge_proxy_port{}, protect_re{allowed_services[], custom[]{…}, enabled:bool, hit_count:bool, trusted_hosts[]}, radius{auth_servers[]{…}, auth_servers_retries:int, auth_servers_timeout:int, enabled:bool, network, use_different_radius:bool}, remove_existing_configs:bool, root_password, tacacs{acct_servers[]{…}, default_role, enabled:bool, network, tacplus_servers[]{…}}, use_mxedge_proxy:bool}, switch_updown_threshold:int, synthetic_test{aggressiveness, custom_probes{*:{aggressiveness, target, threshold:int, type}}, disabled:bool, lan_networks[]{networks[], probes[]}, vlans[]{custom_test_urls[], disabled:bool, probes[], vlan_ids[]{…}}, wan_speedtest{disabled:bool, time_of_day}}, …+23}
GET /sites/{site_id}/setting/derived — getSiteSettingDerived
  q: device_type
  → {acl_policies[]{actions[]{action, dst_tag}, disabled:bool, name, src_tags[]}, acl_tags{*:{ether_types[], gbp_tag:int, macs[], network, port_usage, radius_group, specs[]{port_range, protocol}, subnets[], type}}, additional_config_cmds[], allow_mist:bool, analytic{enabled:bool}, ap_matching{enabled:bool, rules[]{match_model, name, port_config{*:{…}}}}, ap_port_config{model_specific{*:{}}}, ap_synthetic_test{additional_vlan_ids{}}, ap_updown_threshold:int, auto_placement{orientation:int, x:num, y:num}, auto_upgrade{custom_versions{*:str}, day_of_week, enabled:bool, time_of_day, version}, auto_upgrade_esl{allow_downgrade:bool, custom_versions{*:str}, day_of_week, enabled:bool, time_of_day, version}, auto_upgrade_linecard:bool, bgp_neighbor_updown_threshold:int, blacklist_url, ble_config{beacon_enabled:bool, beacon_rate:int, beacon_rate_mode, beam_disabled[]:int, custom_ble_packet_enabled:bool, custom_ble_packet_frame, custom_ble_packet_freq_msec:int, eddystone_uid_adv_power:int, eddystone_uid_beams, eddystone_uid_enabled:bool, eddystone_uid_freq_msec:int, eddystone_uid_instance, eddystone_uid_namespace, eddystone_url_adv_power:int, eddystone_url_beams, eddystone_url_enabled:bool, eddystone_url_freq_msec:int, eddystone_url_url, ibeacon_adv_power:int, ibeacon_beams, ibeacon_enabled:bool, ibeacon_freq_msec:int, ibeacon_major:int, ibeacon_minor:int, ibeacon_uuid, power:int, power_mode}, config_auto_revert:bool, config_push_policy{no_push:bool, push_window{enabled:bool, hours{…}}}, created_time:num, critical_url_monitoring{enabled:bool, monitors[]{url, vlan_id{…}}}, device_updown_threshold:int, dhcp_snooping{all_networks:bool, enable_arp_spoof_check:bool, enable_ip_source_guard:bool, enabled:bool, networks[]}, disabled_system_defined_port_usages[], dns_servers[], dns_suffix[], enable_unii_4:bool, engagement{dwell_tag_names{bounce, engaged, passerby, stationed}, dwell_tags{bounce, engaged, passerby, stationed}, hours{fri, mon, sat, sun, thu, tue, wed}, max_dwell:int, min_dwell:int}, evpn_options{auto_loopback_subnet, auto_loopback_subnet6, auto_router_id_subnet, auto_router_id_subnet6, core_as_border:bool, enable_inband_mgmt:bool, enable_inband_ztp:bool, overlay{as:int}, per_vlan_vga_v4_mac:bool, per_vlan_vga_v6_mac:bool, routed_at, underlay{as_base:int, routed_id_prefix, subnet, use_ipv6:bool}, vs_instances{*:{networks[]}}}, extra_routes{*:{discard:bool, metric:int, next_qualified{*:{metric:int, preference:int}}, no_resolve:bool, preference:int, tag:int, via{}}}, extra_routes6{*:{discard:bool, metric:int, next_qualified{*:{metric:int, preference:int}}, no_resolve:bool, preference:int, via{}}}, flags{*:str}, for_site:bool, gateway{additional_config_cmds[], bgp_config{*:{auth_key, bfd_minimum_interval:int, bfd_multiplier:int, disable_bfd:bool, export, export_policy, extended_v4_nexthop:bool, graceful_restart_time:int, hold_time:int, import, import_policy, local_as{…}, neighbor_as{…}, neighbors{*:{…}}, networks[], no_private_as:bool, no_readvertise_to_overlay:bool, tunnel_name, type, via, vpn_name, wan_name}}, created_time:num, dhcpd_config{enabled:bool}, dnsOverride:bool, dns_servers[], dns_suffix[], enable_zone_based_policies:bool, extra_routes{*:{via}}, extra_routes6{*:{via}}, gateway_matching{enable:bool, rules[]{…}}, gateway_mgmt{admin_sshkeys[], app_probing{…}, app_usage:bool, auto_signature_update{…}, config_revert_timer:int, disable_console:bool, disable_idp_pcap:bool, disable_oob:bool, disable_usb:bool, fips_enabled:bool, probe_hosts[], probe_hostsv6[], protect_re{…}, root_password, security_log_source_address, security_log_source_interface}, id, idp_profiles{*:{base_profile, created_time:num, id, modified_time:num, name, org_id, overwrites[]{…}}}, ip_configs{*:{ip, ip6, netmask, netmask6, secondary_ips[], type, type6}}, mnha_config{enabled:bool, icl{…}, node_macs[], redundancy_groups{*:{…}}}, modified_time:num, name, networks[]{created_time:num, disallow_mist_services:bool, gateway, gateway6, id, internal_access{…}, internet_access{…}, isolation:bool, modified_time:num, multicast{…}, name, org_id, routed_for_networks[], subnet, subnet6, tenants{*:{…}}, vlan_id{…}, vpn_access{*:{…}}, zone_id}, ntpOverride:bool, ntp_servers[], oob_ip_config{gateway, ip, netmask, node1{…}, type, use_mgmt_vrf:bool, use_mgmt_vrf_for_host_out:bool, vlan_id{…}}, org_id, path_preferences{*:{paths[]{…}, strategy}}, port_config{*:{ae_disable_lacp:bool, ae_idx, ae_lacp_force_up:bool, aggregated:bool, critical:bool, description, disable_autoneg:bool, disabled:bool, dsl_type, dsl_vci:int, dsl_vpi:int, duplex, ip_config{…}, lte_apn, lte_auth, lte_backup:bool, lte_password, lte_username, mtu:int, name, networks[], outer_vlan_id:int, poe_disabled:bool, poe_keep_state_when_reboot:bool, port_network, preserve_dscp:bool, redundant:bool, redundant_group:int, reth_idx{…}, reth_node, reth_nodes[], speed, ssr_no_virtual_mac:bool, svr_port_range, traffic_shaping{…}, usage, vlan_id{…}, vpn_paths{*:{…}}, wan_arp_policer, wan_ext_ip, wan_ext_ip6, wan_extra_routes{*:{…}}, wan_extra_routes6{*:{…}}, wan_networks[], wan_probe_override{…}, wan_source_nat{…}, wan_speedtest_mode, wan_type}}, router_id, routing_policies{*:{terms[]{…}}}, service_policies[]{action, antivirus{…}, appqoe{…}, ewf[]{…}, idp{…}, local_routing:bool, name, path_preference, secintel{…}, servicepolicy_id, services[], skyatp{…}, ssl_proxy{…}, syslog{…}, tenants[]}, snmp_config{client_list[]{…}, contact, description, enabled:bool, engine_id, engine_id_type, location, name, network, trap_groups[]{…}, v2c_config[]{…}, v3_config{…}, views[]{…}}, tunnel_configs{*:{auto_provision{…}, ike_lifetime:int, ike_mode, ike_proposals[]{…}, ipsec_lifetime:int, ipsec_proposals[]{…}, local_id, local_subnets[], mode, networks[], primary{…}, probe{…}, protocol, provider, psk, remote_subnets[], secondary{…}, version}}, tunnel_provider_options{jse{…}, prisma{…}, zscaler{…}}, type, url_filtering_deny_msg, vrf_config{enabled:bool}, vrf_instances{*:{networks[]}}}, gateway_additional_config_cmds[], gateway_mgmt{admin_sshkeys[], app_probing{apps[], custom_apps[]{…}, enabled:bool}, app_usage:bool, auto_signature_update{day_of_week, enable:bool, time_of_day}, config_revert_timer:int, disable_console:bool, disable_idp_pcap:bool, disable_oob:bool, disable_usb:bool, fips_enabled:bool, probe_hosts[], probe_hostsv6[], protect_re{allowed_services[], custom[]{…}, enabled:bool, hit_count:bool, trusted_hosts[]}, root_password, security_log_source_address, security_log_source_interface}, gateway_tunnel_updown_threshold:int, gateway_updown_threshold:int, id, iotproxy{enabled:bool, visionline{access_id, cacerts[], enabled:bool, host, password, port:int, username}}, juniper_srx{auto_upgrade{custom_versions{*:str}, enabled:bool, snapshot:bool, version}, gateways[]{api_key, api_password, api_url}, mist_nac_user_role_source, send_mist_nac_user_info:bool}, led{brightness:int, enabled:bool}, marvis{auto_operations{ap_insufficient_capacity:bool, ap_loop:bool, ap_non_compliant:bool, bounce_port_for_abnormal_poe_client:bool, disable_port_when_ddos_protocol_violation:bool, disable_port_when_rogue_dhcp_server_detected:bool, gateway_non_compliant:bool, switch_misconfigured_port:bool, switch_port_stuck:bool}}, mist_nac{enabled:bool, network}, mnha_config{enabled:bool, icl{back_to_back:bool, encrypted:bool}, node_macs[], redundancy_groups{*:{primary_node, probe_host}}}, modified_time:num, mxedge{mist_das{coa_servers[]{…}, enabled:bool}, mist_nac{acct_server_port:int, auth_server_port:int, client_ips{*:{…}}, enabled:bool, secret}, mist_nacedge{auth_ttl:int, caching_site_ids[], default_dot1x_vlan, default_vlan, enabled:bool, mxedge_hosts[]}, radsec{acct_servers[]{…}, auth_servers[]{…}, enabled:bool, match_ssid:bool, nas_ip_source, proxy_hosts[], server_selection, src_ip_source}}, mxedge_mgmt{config_auto_revert:bool, fips_enabled:bool, mist_password, oob_ip_type, oob_ip_type6, root_password}, mxtunnel{additional_mxtunnels{*:{clusters[]{…}, hello_interval:int, hello_retries:int, protocol, vlan_ids[]:int}}, ap_subnets[], auto_preemption{day_of_week, enabled:bool, time_of_day}, clusters[]{name, tunterm_hosts[]}, created_time:num, enabled:bool, for_site:bool, hello_interval:int, hello_retries:int, hosts[], id, modified_time:num, mtu:int, org_id, protocol, radsec{acct_servers[]{…}, auth_servers[]{…}, enabled:bool, use_mxedge:bool}, site_id, vlan_ids[]:int}, networks{*:{gateway, gateway6, isolation:bool, isolation_vlan_id, multicast{disable_pim{…}, enabled:bool, igmp_version}, subnet, subnet6, vlan_id{}}}, ntp_servers[], occupancy{assets_enabled:bool, clients_enabled:bool, min_duration:int, sdkclients_enabled:bool, unconnected_clients_enabled:bool}, org_id, ospf_areas{*:{include_loopback:bool, networks{*:{auth_keys{*:str}, auth_password, auth_type, bfd_minimum_interval:int, dead_interval:int, export_policy, hello_interval:int, import_policy, interface_type, metric:int, no_readvertise_to_overlay:bool, passive:bool}}, type}}, paloalto_networks{gateways[]{api_key, api_url}, mist_nac_user_role_source, send_mist_nac_user_info:bool}, persist_config_on_device:bool, port_mirroring{*:{input_networks_ingress[], input_port_ids_egress[], input_port_ids_ingress[], output_ip_address, output_network, output_port_id}}, port_usages{*:{all_networks:bool, allow_dhcpd:bool, allow_multiple_supplicants:bool, bypass_auth_when_server_down:bool, bypass_auth_when_server_down_for_unknown_client:bool, bypass_auth_when_server_down_for_voip:bool, community_vlan_id:int, description, disable_autoneg:bool, disabled:bool, duplex, dynamic_vlan_networks[], enable_mac_auth:bool, enable_qos:bool, guest_network, inter_isolation_network_link:bool, inter_switch_link:bool, keep_session_for_idle_client:bool, mac_auth_only:bool, mac_auth_preferred:bool, mac_auth_protocol, mac_limit{}, mcast_router_link:bool, mode, mtu{}, networks[], no_local_port_config:bool, persist_mac:bool, poe_disabled:bool, poe_keep_state_when_reboot:bool, poe_priority, port_auth, port_network, reauth_interval{}, reset_default_when, rules[]{description, equals, equals_any[], expression, src, usage}, server_fail_network, server_fail_retry_interval:int, server_reject_network, speed, storm_control{disable_port:bool, no_broadcast:bool, no_multicast:bool, no_registered_multicast:bool, no_unknown_unicast:bool, percentage:int}, stp_disable:bool, stp_edge:bool, stp_no_root_port:bool, stp_p2p:bool, stp_required:bool, ui_evpntopo_id, use_vstp:bool, voip_network}}, proxy{disabled:bool, url}, radio_config{allow_rrm_disable:bool, ant_gain_24:int, ant_gain_5:int, ant_gain_6:int, antenna_mode, antenna_select, band_24{allow_rrm_disable:bool, ant_gain:int, antenna_mode, bandwidth:int, channel:int, channels[]:int, disabled:bool, power:int, power_max:int, power_min:int, preamble}, band_24_usage, band_5{allow_rrm_disable:bool, ant_gain:int, antenna_beam_pattern, antenna_mode, bandwidth:int, channel:int, channels[]:int, disabled:bool, power:int, power_max:int, power_min:int, preamble}, band_5_on_24_radio{allow_rrm_disable:bool, ant_gain:int, antenna_beam_pattern, antenna_mode, bandwidth:int, channel:int, channels[]:int, disabled:bool, power:int, power_max:int, power_min:int, preamble}, band_6{allow_rrm_disable:bool, ant_gain:int, antenna_beam_pattern, antenna_mode, bandwidth:int, channel:int, channels[]:int, disabled:bool, power:int, power_max:int, power_min:int, preamble, standard_power:bool}, full_automatic_rrm:bool, indoor_use:bool, rrm_managed:bool, scanning_enabled:bool}, radius_config{acct_immediate_update:bool, acct_interim_interval:int, acct_servers[]{host, keywrap_enabled:bool, keywrap_format, keywrap_kek, keywrap_mack, port{…}, secret}, auth_server_selection, auth_servers[]{host, keywrap_enabled:bool, keywrap_format, keywrap_kek, keywrap_mack, port{…}, require_message_authenticator:bool, secret}, auth_servers_retries:int, auth_servers_timeout:int, coa_enabled:bool, coa_port{}, fast_dot1x_timers:bool, network, no_resolve_radius_hostname:bool, source_ip}, remote_syslog{archive{files{…}, size}, cacerts[], console{contents[]{…}}, enabled:bool, files[]{archive{…}, contents[]{…}, enable_tls:bool, explicit_priority:bool, file, match, structured_data:bool}, network, send_to_all_servers:bool, servers[]{contents[]{…}, explicit_priority:bool, facility, host, match, port{…}, protocol, routing_instance, server_name, severity, source_address, structured_data:bool, tag}, time_format, users[]{contents[]{…}, match, user}}, remove_existing_configs:bool, report_gatt:bool, rogue{allowed_vlan_ids[]:int, enabled:bool, honeypot_enabled:bool, min_duration:int, min_rogue_duration:int, min_rogue_rssi:int, min_rssi:int, whitelisted_bssids[], whitelisted_ssids[]}, routing_policies{*:{terms[]{actions{…}, matching{…}, name}}}, rtsa{app_waking:bool, disable_dead_reckoning:bool, disable_pressure_sensor:bool, enabled:bool, track_asset:bool}, simple_alert{arp_failure{client_count:int, duration:int, incident_count:int}, dhcp_failure{client_count:int, duration:int, incident_count:int}, dns_failure{client_count:int, duration:int, incident_count:int}}, site_id, skyatp{enabled:bool, send_ip_mac_mapping:bool}, sle_thresholds{capacity:int, coverage:int, throughput:int, time-to-connect:int}, snmp_config{client_list[]{client_list_name, clients[]}, contact, description, enabled:bool, engine_id, engine_id_type, location, name, network, trap_groups[]{categories[], group_name, targets[], version}, v2c_config[]{authorization, client_list_name, community_name, view}, v3_config{notify[]{…}, notify_filter[]{…}, target_address[]{…}, target_parameters[]{…}, usm[]{…}, vacm{…}}, views[]{include:bool, oid, view_name}}, srx_app{enabled:bool}, ssh_keys[], ssr{auto_upgrade{channel, custom_versions{*:str}, enabled:bool, version}, conductor_hosts[], conductor_token, disable_stats:bool, proxy{disabled:bool, url}}, status_portal{enabled:bool, hostnames[]}, switch{acl_policies[]{actions[]{…}, disabled:bool, name, src_tags[]}, acl_tags{*:{ether_types[], gbp_tag:int, macs[], network, port_usage, radius_group, specs[]{…}, subnets[], type}}, additional_config_cmds[], auto_upgrade{custom_versions{*:str}, enabled:bool, snapshot:bool}, bgp_config{*:{auth_key, bfd_minimum_interval:int, export_policy, hold_time{…}, import_policy, local_as{…}, neighbors{*:{…}}, networks[], type}}, created_time:num, dhcp_snooping{all_networks:bool, enable_arp_spoof_check:bool, enable_ip_source_guard:bool, enabled:bool, networks[]}, dns_servers[], dns_suffix[], extra_routes{*:{discard:bool, metric:int, next_qualified{*:{…}}, no_resolve:bool, preference:int, tag:int, via{…}}}, extra_routes6{*:{discard:bool, metric:int, next_qualified{*:{…}}, no_resolve:bool, preference:int, via{…}}}, id, import_org_networks[], mist_nac{enabled:bool, network}, modified_time:num, multicast_config{anycast_rp:bool, peg_enabled:bool, rp_ip, rp_mac, sbd_subnet, sbd_vlan_id:int, sbd_wan_rpf:bool}, name, networks{*:{gateway, gateway6, isolation:bool, isolation_vlan_id, multicast{…}, subnet, subnet6, vlan_id{…}}}, ntp_servers[], org_id, ospf_areas{*:{include_loopback:bool, networks{*:{…}}, type}}, port_mirroring{*:{input_networks_ingress[], input_port_ids_egress[], input_port_ids_ingress[], output_ip_address, output_network, output_port_id}}, port_usages{*:{all_networks:bool, allow_dhcpd:bool, allow_multiple_supplicants:bool, bypass_auth_when_server_down:bool, bypass_auth_when_server_down_for_unknown_client:bool, bypass_auth_when_server_down_for_voip:bool, community_vlan_id:int, description, disable_autoneg:bool, disabled:bool, duplex, dynamic_vlan_networks[], enable_mac_auth:bool, enable_qos:bool, guest_network, inter_isolation_network_link:bool, inter_switch_link:bool, keep_session_for_idle_client:bool, mac_auth_only:bool, mac_auth_preferred:bool, mac_auth_protocol, mac_limit{…}, mcast_router_link:bool, mode, mtu{…}, networks[], no_local_port_config:bool, persist_mac:bool, poe_disabled:bool, poe_keep_state_when_reboot:bool, poe_priority, port_auth, port_network, reauth_interval{…}, reset_default_when, rules[]{…}, server_fail_network, server_fail_retry_interval:int, server_reject_network, speed, storm_control{…}, stp_disable:bool, stp_edge:bool, stp_no_root_port:bool, stp_p2p:bool, stp_required:bool, ui_evpntopo_id, use_vstp:bool, voip_network}}, radius_config{acct_immediate_update:bool, acct_interim_interval:int, acct_servers[]{…}, auth_server_selection, auth_servers[]{…}, auth_servers_retries:int, auth_servers_timeout:int, coa_enabled:bool, coa_port{…}, fast_dot1x_timers:bool, network, no_resolve_radius_hostname:bool, source_ip}, remote_syslog{archive{…}, cacerts[], console{…}, enabled:bool, files[]{…}, network, send_to_all_servers:bool, servers[]{…}, time_format, users[]{…}}, remove_existing_configs:bool, routing_policies{*:{terms[]{…}}}, snmp_config{client_list[]{…}, contact, description, enabled:bool, engine_id, engine_id_type, location, name, network, trap_groups[]{…}, v2c_config[]{…}, v3_config{…}, views[]{…}}, switch_matching{enable:bool, rules[]{…}}, switch_mgmt{ap_affinity_threshold:int, cli_banner, cli_idle_timeout:int, config_revert_timer:int, dhcp_option_fqdn:bool, disable_oob_down_alarm:bool, enable_hw_resource_monitor:bool, fips_enabled:bool, local_accounts{*:{…}}, mxedge_proxy_host, mxedge_proxy_port{…}, protect_re{…}, radius{…}, remove_existing_configs:bool, root_password, tacacs{…}, use_mxedge_proxy:bool}, vrf_config{enabled:bool}, vrf_instances{*:{aggregate_routes{*:{…}}, aggregate_routes6{*:{…}}, evpn_auto_loopback_subnet, evpn_auto_loopback_subnet6, extra_routes{*:{…}}, extra_routes6{*:{…}}, multicast_config{…}, networks[]}}}, switch_matching{enable:bool, rules[]{additional_config_cmds[], aoscx_internal_vlan_range, default_port_usage, ip_config{…}, name, oob_ip_config{…}, port_config{*:{…}}, port_mirroring{*:{…}}, stp_config{…}, switch_mgmt{…}}}, switch_mgmt{ap_affinity_threshold:int, cli_banner, cli_idle_timeout:int, config_revert_timer:int, dhcp_option_fqdn:bool, disable_oob_down_alarm:bool, enable_hw_resource_monitor:bool, fips_enabled:bool, local_accounts{*:{password, role}}, mxedge_proxy_host, mxedge_proxy_port{}, protect_re{allowed_services[], custom[]{…}, enabled:bool, hit_count:bool, trusted_hosts[]}, radius{auth_servers[]{…}, auth_servers_retries:int, auth_servers_timeout:int, enabled:bool, network, use_different_radius:bool}, remove_existing_configs:bool, root_password, tacacs{acct_servers[]{…}, default_role, enabled:bool, network, tacplus_servers[]{…}}, use_mxedge_proxy:bool}, switch_updown_threshold:int, synthetic_test{aggressiveness, custom_probes{*:{aggressiveness, target, threshold:int, type}}, disabled:bool, lan_networks[]{networks[], probes[]}, vlans[]{custom_test_urls[], disabled:bool, probes[], vlan_ids[]{…}}, wan_speedtest{disabled:bool, time_of_day}}, …+23}
```

### Sites Site Templates

```
GET /sites/{site_id}/sitetemplates/derived — listSiteSiteTemplatesDerived
  q: resolve:bool
  → []{alarmtemplate_id, aptemplate_id, auto_upgrade{day_of_week, enabled:bool, time_of_day, version}, gatewaytemplate_id, name, networktemplate_id, rftemplate_id, routertemplate_id, secpolicy_id, sitegroup_ids[], vars{*:str}}
```

### Sites Skyatp

```
GET /sites/{site_id}/skyatp/events/count — countSiteSkyatpEvents
  q: distinct=device_mac|mac|threat_level|type, type, mac, device_mac, threat_level:int, ip, start, end, duration, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /sites/{site_id}/skyatp/events/search — searchSiteSkyatpEvents
  q: type, mac, device_mac, threat_level:int, ip, limit:int, start, end, duration, sort, search_after
  → {end:int, limit:int, next, results[]{device_mac, for_site:bool, ip, mac, org_id, site_id, threat_level:int, timestamp:num, type}, start:int, total:int}
```

### Sites SLEs

```
GET /sites/{site_id}/sle/{scope}/{scope_id}/metric/{metric}/classifier/{classifier}/summary — getSiteSleClassifierDetails
  q: start, end, duration
  → {classifier{impact{num_aps:num, num_users:num, total_aps:num, total_users:num}, interval:num, name, samples{degraded[]{…}, duration[]:num, total[]{…}}, x_label, y_label}, end:num, failures[]{}, impact{num_aps:num, num_users:num, total_aps:num, total_users:num}, metric, start:num}
GET /sites/{site_id}/sle/{scope}/{scope_id}/metric/{metric}/classifier/{classifier}/summary-trend — getSiteSleClassifierSummaryTrend
  q: start, end, duration
  → {classifier{interval:num, name, samples{degraded[]{…}, duration[]:num, total[]{…}}, x_label, y_label}, end:num, metric, start:num}
GET /sites/{site_id}/sle/{scope}/{scope_id}/metric/{metric}/classifiers — listSiteSleMetricClassifiers
  → []
GET /sites/{site_id}/sle/{scope}/{scope_id}/metric/{metric}/histogram — getSiteSleHistogram
  q: start, end, duration
  → {data[]{range[]:num, value:num}, end:num, metric, start:num, x_label, y_label}
GET /sites/{site_id}/sle/{scope}/{scope_id}/metric/{metric}/impact-summary — getSiteSleImpactSummary
  q: start, end, duration, fields, classifier
  → {ap[]{ap_mac, degraded:num, duration:num, name, total:num}, band[]{band, degraded:num, duration:num, name, total:num}, classifier, device_os[]{degraded:num, device_os, duration:num, name, total:num}, device_type[]{degraded:num, device_type, duration:num, name, total:num}, end:num, failure, metric, start:num, wlan[]{degraded:num, duration:num, name, total:num, wlan_id}}
GET /sites/{site_id}/sle/{scope}/{scope_id}/metric/{metric}/impacted-applications — listSiteSleImpactedApplications
  q: start, end, duration, classifier
  → {apps[]{app, degraded:int, duration:int, name, threshold:int, total:int}, classifier, end:int, failure, limit:int, metric, page:int, start:int, total_count:int}
GET /sites/{site_id}/sle/{scope}/{scope_id}/metric/{metric}/impacted-aps — listSiteSleImpactedAps
  q: start, end, duration, classifier
  → {aps[]{ap_mac, degraded:num, duration:num, name, total:num}, classifier, end:num, failure, limit:int, metric, page:num, start:num, total_count:num}
GET /sites/{site_id}/sle/{scope}/{scope_id}/metric/{metric}/impacted-chassis — listSiteSleImpactedChassis
  q: start, end, duration, classifier
  → {chassis[]{chassis, degraded:num, duration:num, role, switch_mac, switch_name, total:num}, classifier, end:int, failure, limit:int, metric, page:int, start:int, total_count:int}
GET /sites/{site_id}/sle/{scope}/{scope_id}/metric/{metric}/impacted-clients — listSiteSleImpactedWiredClients
  q: start, end, duration, classifier
  → {classifier, clients[]{degraded:int, duration:int, mac, name, switches[]{interfaces[], switch_mac, switch_name}, total:int}, end:int, failure, limit:int, metric, page:int, start:int, total_count:int}
GET /sites/{site_id}/sle/{scope}/{scope_id}/metric/{metric}/impacted-gateways — listSiteSleImpactedGateways
  q: start, end, duration, classifier
  → {classifier, end:int, failure, gateways[]{degraded:num, duration:int, gateway_mac, gateway_model, gateway_version, name, total:int}, limit:int, metric, page:int, start:int, total_count:int}
GET /sites/{site_id}/sle/{scope}/{scope_id}/metric/{metric}/impacted-interfaces — listSiteSleImpactedInterfaces
  q: start, end, duration, classifier
  → {classifier, end:int, failure, interfaces[]{degraded:num, duration:num, interface_name, switch_mac, switch_name, total:num}, limit:int, metric, page:int, start:int, total_count:int}
GET /sites/{site_id}/sle/{scope}/{scope_id}/metric/{metric}/impacted-switches — listSiteSleImpactedSwitches
  q: start, end, duration, classifier
  → {classifier, end:int, failure, limit:int, metric, page:int, start:int, switches[]{degraded:num, duration:num, interface[], name, switch_mac, switch_model, switch_version, total:num}, total_count:int}
GET /sites/{site_id}/sle/{scope}/{scope_id}/metric/{metric}/impacted-users — listSiteSleImpactedWirelessClients
  q: start, end, duration, classifier
  → {classifier, clients[]{degraded:num, duration:num, gateways[]{chassis_mac, gateway_mac, gateway_name, interfaces[]}, mac, name, src_ip, total:num}, end:num, failure, limit:int, metric, page:num, start:num, total_count:num, users[]{ap_mac, ap_name, degraded:num, device_os, device_type, duration:num, mac, name, ssid, total:num, wlan_id}}
GET /sites/{site_id}/sle/{scope}/{scope_id}/metric/{metric}/summary — getSiteSleSummary
  q: start, end, duration
  → {classifiers[]{impact{num_aps:num, num_users:num, total_aps:num, total_users:num}, interval:num, name, samples{degraded[]{…}, duration[]:num, total[]{…}}, x_label, y_label}, end:num, events[]{}, impact{num_aps:num, num_users:num, total_aps:num, total_users:num}, sle{interval:num, name, samples{degraded[]{…}, total[]{…}, value[]{…}}, x_label, y_label}, start:num}
GET /sites/{site_id}/sle/{scope}/{scope_id}/metric/{metric}/summary-trend — getSiteSleSummaryTrend
  q: start, end, duration
  → {classifiers[]{interval:num, name, samples{degraded[]{…}, duration[]:num, total[]{…}}, x_label, y_label}, end:num, sle{interval:num, name, samples{degraded[]{…}, total[]{…}, value[]{…}}, x_label, y_label}, start:num}
GET /sites/{site_id}/sle/{scope}/{scope_id}/metric/{metric}/threshold — getSiteSleThreshold
  → {default:num, direction, maximum:num, metric, minimum:num, threshold, units}
GET /sites/{site_id}/sle/{scope}/{scope_id}/metrics — listSiteSlesMetrics
  → {enabled[], supported[]}
```

### Sites Spectrum Analysis

```
GET /sites/{site_id}/analyze_spectrum — getSiteRunningSpectrumAnalysis
  → {band, channels[]:int, device_id, duration:int, format, started_time:int, width:int}
GET /sites/{site_id}/stats/analyze_spectrum — listSiteSpectrumAnalysis
  q: limit:int, start, end, duration
  → {end:int, limit:int, page:int, results[]{band, channel_usage[]{channel:int, noise:num, non_wifi:num, wifi:num}, device_id, device_ids[], fft_samples[]{frequency:num, rssi:num, signal7:num}, mac, org_id, spectrogram_url, timestamp:int}, start:int, total:int}
```

### Sites Stats

```
GET /sites/{site_id}/stats — getSiteStats
  → {address, alarmtemplate_id, analyticEnabled:bool, aptemplate_id, country_code, created_time:num, engagementEnabled:bool, gatewaytemplate_id, id, lat:num, latlng{lat:num, lng:num}, lng:num, modified_time:num, msp_id, name, networktemplate_id, notes, num_ap:int, num_ap_connected:int, num_clients:int, num_devices:int, num_devices_connected:int, num_gateway:int, num_gateway_connected:int, num_switch:int, num_switch_connected:int, org_id, rftemplate_id, secpolicy_id, sitegroup_ids[], sitetemplate_id, timezone, tzoffset:int}
```

### Sites Stats - Apps

```
GET /sites/{site_id}/stats/apps/count — countSiteApps
  q: distinct, device_mac, app, wired, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
```

### Sites Stats - Assets

```
GET /sites/{site_id}/stats/assets — listSiteAssetsStats
  q: map_id, start, end, duration, limit:int, page:int
  → []{_ttl:int, altbeacon_major:int, altbeacon_minor:int, altbeacon_uuid, battery_percent:int, battery_voltage:num, beam:int, by, device_id, device_name, duration:int, eddystone_uid_instance, eddystone_uid_namespace, eddystone_url_url, ibeacon_major:int, ibeacon_minor:int, ibeacon_uuid, id, last_seen:num, mac, manufacture, map_id, mfg_company_id:int, mfg_data, name, rssi:int, rssizones[]{id, since:num}, service_packets[]{data, last_rx_time:int, rx_cnt:int, uuid}, temperature:num, x:num, y:num, zones[]{id, since:num}}
GET /sites/{site_id}/stats/assets/count — countSiteAssets
  q: distinct, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /sites/{site_id}/stats/assets/search — searchSiteAssets
  q: mac, map_id, ibeacon_uuid, ibeacon_major:int, ibeacon_minor:int, altbeacon_uuid, altbeacon_major:int, altbeacon_minor:int, eddystone_uid_namespace, eddystone_uid_instance, eddystone_url, device_name, by, name, ap_mac, beam, rssi, limit:int, start, end, duration, sort, search_after
  → {end:int, limit:int, next, results[]{_ttl:int, altbeacon_major:int, altbeacon_minor:int, altbeacon_uuid, battery_percent:int, battery_voltage:num, beam:int, by, device_id, device_name, duration:int, eddystone_uid_instance, eddystone_uid_namespace, eddystone_url_url, ibeacon_major:int, ibeacon_minor:int, ibeacon_uuid, id, last_seen:num, mac, manufacture, map_id, mfg_company_id:int, mfg_data, name, rssi:int, rssizones[]{id, since:num}, service_packets[]{data, last_rx_time:int, rx_cnt:int, uuid}, temperature:num, x:num, y:num, zones[]{id, since:num}}, start:int, total:int}
GET /sites/{site_id}/stats/assets/{asset_id} — getSiteAssetStats
  q: start, end, duration
  → {_ttl:int, altbeacon_major:int, altbeacon_minor:int, altbeacon_uuid, battery_percent:int, battery_voltage:num, beam:int, by, device_id, device_name, duration:int, eddystone_uid_instance, eddystone_uid_namespace, eddystone_url_url, ibeacon_major:int, ibeacon_minor:int, ibeacon_uuid, id, last_seen:num, mac, manufacture, map_id, mfg_company_id:int, mfg_data, name, rssi:int, rssizones[]{id, since:num}, service_packets[]{data, last_rx_time:int, rx_cnt:int, uuid}, temperature:num, x:num, y:num, zones[]{id, since:num}}
GET /sites/{site_id}/stats/discovered_assets — listSiteDiscoveredAssets
  q: start, end, duration, limit:int, page:int
  → []{created_time:num, for_site:bool, id, mac, map_id, modified_time:num, name, org_id, site_id, tag_id}
GET /sites/{site_id}/stats/filtered_assets — getSiteAssetsOfInterest
  q: duration, start, end, limit:int, page:int
  → []{ap_mac, beam:num, by, curr_site, device_name, id, last_seen:num, mac, manufacture, map_id, name, rssi:num}
GET /sites/{site_id}/stats/maps/{map_id}/discovered_assets — getSiteDiscoveredAssetByMap
  q: duration:int
  → []{_ttl:int, altbeacon_major:int, altbeacon_minor:int, altbeacon_uuid, battery_percent:int, battery_voltage:num, beam:int, by, device_id, device_name, duration:int, eddystone_uid_instance, eddystone_uid_namespace, eddystone_url_url, ibeacon_major:int, ibeacon_minor:int, ibeacon_uuid, id, last_seen:num, mac, manufacture, map_id, mfg_company_id:int, mfg_data, name, rssi:int, rssizones[]{id, since:num}, service_packets[]{data, last_rx_time:int, rx_cnt:int, uuid}, temperature:num, x:num, y:num, zones[]{id, since:num}}
```

### Sites Stats - Beacons

```
GET /sites/{site_id}/stats/beacons — listSiteBeaconsStats
  q: start, end, duration, limit:int, page:int
  → []{battery_voltage:num, eddystone_instance, eddystone_namespace, last_seen:num, mac, map_id, name, power:int, type, x:num, y:num}
```

### Sites Stats - BGP Peers

```
GET /sites/{site_id}/stats/bgp_peers/count — countSiteBgpStats
  q: state, distinct, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /sites/{site_id}/stats/bgp_peers/search — searchSiteBgpStats
  q: mac, neighbor_mac, vrf_name, limit:int, start, end, duration, sort, search_after
  → {end:num, limit:int, next, results[]{evpn_overlay:bool, flap_count:int, for_overlay:bool, local_as{}, mac, model, neighbor, neighbor_as{}, neighbor_mac, node, org_id, router_id, rx_pkts:int, rx_routes:int, site_id, state, timestamp:num, tx_pkts:int, tx_routes:int, up:bool, uptime:int, vrf_name}, start:num, total:int}
```

### Sites Stats - Calls

```
GET /sites/{site_id}/stats/calls/client/{client_mac}/troubleshoot — troubleshootSiteCall
  q: meeting_id*, mac, app, start, end, duration, limit:int, page:int
  → {mac, meeting_id, results[]{ap_num_clients:num, ap_rtt:num, audio_in{ap_num_clients:num, ap_rtt:num, client_cpu:num, client_n_streams:num, client_radio_band:num, client_rssi:num, client_rx_bytes:num, client_rx_rates:num, client_rx_retries:num, client_tx_bytes:num, client_tx_rates:num, client_tx_retries:num, client_vpn_distance:num, client_wifi_version:num, expected:num, radio_bandwidth:num, radio_channel:num, radio_tx_power:num, radio_util:num, radio_util_interference:num, site_num_clients:num, wan_avg_download_mbps:num, wan_avg_upload_mbps:num, wan_jitter:num, wan_max_download_mbps:num, wan_max_upload_mbps:num, wan_rtt:num}, audio_out{ap_num_clients:num, ap_rtt:num, client_cpu:num, client_n_streams:num, client_radio_band:num, client_rssi:num, client_rx_bytes:num, client_rx_rates:num, client_rx_retries:num, client_tx_bytes:num, client_tx_rates:num, client_tx_retries:num, client_vpn_distance:num, client_wifi_version:num, expected:num, radio_bandwidth:num, radio_channel:num, radio_tx_power:num, radio_util:num, radio_util_interference:num, site_num_clients:num, wan_avg_download_mbps:num, wan_avg_upload_mbps:num, wan_jitter:num, wan_max_download_mbps:num, wan_max_upload_mbps:num, wan_rtt:num}, client_cpu:num, client_n_streams:num, client_radio_band:num, client_rssi:num, client_rx_bytes:num, client_rx_rates:num, client_rx_retries:num, client_tx_bytes:num, client_tx_rates:num, client_tx_retries:num, client_vpn_distance:num, client_wifi_version:num, expected:num, radio_ap_change:num, radio_bandwidth:num, radio_channel:num, radio_rx_failed:num, radio_tx_power:num, radio_util:num, radio_util_interference:num, site_num_clients:num, site_wan_avg_download_mbps:num, site_wan_avg_upload_mbps:num, site_wan_download_mbps:num, site_wan_jitter:num, site_wan_rtt:num, site_wan_upload_mbps:num, timestamp:num, video_in{ap_num_clients:num, ap_rtt:num, client_cpu:num, client_n_streams:num, client_radio_band:num, client_rssi:num, client_rx_bytes:num, client_rx_rates:num, client_rx_retries:num, client_tx_bytes:num, client_tx_rates:num, client_tx_retries:num, client_vpn_distance:num, client_wifi_version:num, expected:num, radio_bandwidth:num, radio_channel:num, radio_tx_power:num, radio_util:num, radio_util_interference:num, site_num_clients:num, wan_avg_download_mbps:num, wan_avg_upload_mbps:num, wan_jitter:num, wan_max_download_mbps:num, wan_max_upload_mbps:num, wan_rtt:num}, video_out{ap_num_clients:num, ap_rtt:num, client_cpu:num, client_n_streams:num, client_radio_band:num, client_rssi:num, client_rx_bytes:num, client_rx_rates:num, client_rx_retries:num, client_tx_bytes:num, client_tx_rates:num, client_tx_retries:num, client_vpn_distance:num, client_wifi_version:num, expected:num, radio_bandwidth:num, radio_channel:num, radio_tx_power:num, radio_util:num, radio_util_interference:num, site_num_clients:num, wan_avg_download_mbps:num, wan_avg_upload_mbps:num, wan_jitter:num, wan_max_download_mbps:num, wan_max_upload_mbps:num, wan_rtt:num}}}
GET /sites/{site_id}/stats/calls/count — countSiteCalls
  q: distinct=mac, mac, ap_mac, rating, app, start, end, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /sites/{site_id}/stats/calls/search — searchSiteCalls
  q: mac, app, limit:int, start, end, duration, sort, search_after
  → {end:num, limit:int, next, results[]{app, audio_quality:int, end_time:int, mac, meeting_id, org_id, rating:int, screen_share_quality:int, site_id, start_time:int, video_quality:int}, start:num, total:int}
GET /sites/{site_id}/stats/calls/summary — getSiteCallsSummary
  q: ap_mac, app, wired:bool, start, end
  → {bad_minutes:num, bad_minutes_client:num, bad_minutes_site_wan:num, bad_minutes_wireless:num, num_aps:int, num_users:int, total_minutes:num}
GET /sites/{site_id}/stats/calls/troubleshoot — listSiteTroubleshootCalls
  q: ap, meeting_id, mac, app, wired:bool, start, end, duration, limit:int, page:int
  → {mac, meeting_id, results[]{ap_num_clients:num, ap_rtt:num, audio_in{ap_num_clients:num, ap_rtt:num, client_cpu:num, client_n_streams:num, client_radio_band:num, client_rssi:num, client_rx_bytes:num, client_rx_rates:num, client_tx_bytes:num, client_tx_rates:num, client_tx_retries:num, client_vpn_distance:num, client_wifi_version:num, expected:num, radio_bandwidth:num, radio_channel:num, radio_tx_power:num, radio_util:num, radio_util_interference:num, site_num_clients:num, site_wan_avg_download_mbps:num, site_wan_avg_upload_mbps:num, site_wan_download_mbps:num, site_wan_jitter:num, site_wan_rtt:num, site_wan_upload_mbps:num, wan_avg_download_mbps:num, wan_avg_upload_mbps:num, wan_jitter:num, wan_max_download_mbps:num, wan_max_upload_mbps:num, wan_rtt:num}, audio_out{ap_num_clients:num, ap_rtt:num, client_cpu:num, client_n_streams:num, client_radio_band:num, client_rssi:num, client_rx_bytes:num, client_rx_rates:num, client_tx_bytes:num, client_tx_rates:num, client_tx_retries:num, client_vpn_distance:num, client_wifi_version:num, expected:num, radio_bandwidth:num, radio_channel:num, radio_tx_power:num, radio_util:num, radio_util_interference:num, site_num_clients:num, site_wan_avg_download_mbps:num, site_wan_avg_upload_mbps:num, site_wan_download_mbps:num, site_wan_jitter:num, site_wan_rtt:num, site_wan_upload_mbps:num, wan_avg_download_mbps:num, wan_avg_upload_mbps:num, wan_jitter:num, wan_max_download_mbps:num, wan_max_upload_mbps:num, wan_rtt:num}, client_cpu:num, client_n_streams:num, client_radio_band:num, client_rssi:num, client_rx_bytes:num, client_rx_exhausted:num, client_rx_rates:num, client_rx_retries:num, client_tx_bytes:num, client_tx_rates:num, client_tx_retries:num, client_vpn_distance:num, client_wifi_version:num, expected:num, radio_ap_change:num, radio_bandwidth:num, radio_channel:num, radio_noise_floor:num, radio_rx_failed:num, radio_tx_power:num, radio_util:num, radio_util_interference:num, site_num_clients:num, site_wan_avg_download_mbps:num, site_wan_avg_upload_mbps:num, site_wan_download_mbps:num, site_wan_jitter:num, site_wan_rtt:num, site_wan_upload_mbps:num, switch_if_flap:num, switch_if_rx_errors_per_gb:num, timestamp:num, video_in{ap_num_clients:num, ap_rtt:num, client_cpu:num, client_n_streams:num, client_radio_band:num, client_rssi:num, client_rx_bytes:num, client_rx_rates:num, client_tx_bytes:num, client_tx_rates:num, client_tx_retries:num, client_vpn_distance:num, client_wifi_version:num, expected:num, radio_bandwidth:num, radio_channel:num, radio_tx_power:num, radio_util:num, radio_util_interference:num, site_num_clients:num, site_wan_avg_download_mbps:num, site_wan_avg_upload_mbps:num, site_wan_download_mbps:num, site_wan_jitter:num, site_wan_rtt:num, site_wan_upload_mbps:num, wan_avg_download_mbps:num, wan_avg_upload_mbps:num, wan_jitter:num, wan_max_download_mbps:num, wan_max_upload_mbps:num, wan_rtt:num}, video_out{ap_num_clients:num, ap_rtt:num, client_cpu:num, client_n_streams:num, client_radio_band:num, client_rssi:num, client_rx_bytes:num, client_rx_rates:num, client_tx_bytes:num, client_tx_rates:num, client_tx_retries:num, client_vpn_distance:num, client_wifi_version:num, expected:num, radio_bandwidth:num, radio_channel:num, radio_tx_power:num, radio_util:num, radio_util_interference:num, site_num_clients:num, site_wan_avg_download_mbps:num, site_wan_avg_upload_mbps:num, site_wan_download_mbps:num, site_wan_jitter:num, site_wan_rtt:num, site_wan_upload_mbps:num, wan_avg_download_mbps:num, wan_avg_upload_mbps:num, wan_jitter:num, wan_max_download_mbps:num, wan_max_upload_mbps:num, wan_rtt:num}}}
```

### Sites Stats - Clients SDK

```
GET /sites/{site_id}/stats/maps/{map_id}/sdkclients — getSiteSdkStatsByMap
  → []{id, last_seen:num, map_id, name, network_connection{mac, rssi:num, signal_level:num, type}, uuid, x:num, y:num}
GET /sites/{site_id}/stats/sdkclients/{sdkclient_id} — getSiteSdkStats
  → {id, last_seen:num, map_id, name, network_connection{mac, rssi:num, signal_level:num, type}, uuid, vbeacons[]{id, since:num}, x:num, y:num, zones[]{id, since:num}}
```

### Sites Stats - Clients Wireless

```
GET /sites/{site_id}/stats/clients — listSiteWirelessClientsStats
  q: wired:bool, limit:int, start, end, duration
  → []{accuracy:int, airespace_ifname, airwatch{authorized:bool}, annotation, ap_id, ap_mac, assoc_time:int, auth_state, band, bssid, channel:int, device_id, dual_band:bool, eth_port, family, firmware, group, guest{access_code_email, ap_mac, auth_method, authorized:bool, authorized_expiring_time:num, authorized_time:num, company, email, field1, field2, field3, field4, mac, minutes:int, name, random_mac:bool, ssid, wlan_id}, hardware, hostname, idle_time:num, ip, is_guest:bool, key_mgmt, last_seen:num, mac, manufacture, map_id, model, mxedge_id, num_locating_aps:int, os, os_type, os_version, power_saving:bool, proto, psk_id, rssi:num, rssizones[]{id, since:num}, rx_bps:int, rx_bytes:int, rx_pkts:int, rx_rate:num, rx_retries:int, site_id, snr:num, ssid, tx_bps:int, tx_bytes:int, tx_pkts:int, tx_rate:num, tx_retries:int, type, uptime:num, username, vbeacons[]{id, since:num}, vlan_id:num, wlan_id, wxrule_id, wxrule_usage[]{tag_id, usage:int}, x:num, x_m:num, y:num, y_m:num, zones[]{id, since:num}}
GET /sites/{site_id}/stats/clients/{client_mac} — getSiteWirelessClientStats
  q: wired:bool
  → {accuracy:int, airespace_ifname, airwatch{authorized:bool}, annotation, ap_id, ap_mac, assoc_time:int, auth_state, band, bssid, channel:int, device_id, dual_band:bool, eth_port, family, firmware, group, guest{access_code_email, ap_mac, auth_method, authorized:bool, authorized_expiring_time:num, authorized_time:num, company, email, field1, field2, field3, field4, mac, minutes:int, name, random_mac:bool, ssid, wlan_id}, hardware, hostname, idle_time:num, ip, is_guest:bool, key_mgmt, last_seen:num, mac, manufacture, map_id, model, mxedge_id, num_locating_aps:int, os, os_type, os_version, power_saving:bool, proto, psk_id, rssi:num, rssizones[]{id, since:num}, rx_bps:int, rx_bytes:int, rx_pkts:int, rx_rate:num, rx_retries:int, site_id, snr:num, ssid, tx_bps:int, tx_bytes:int, tx_pkts:int, tx_rate:num, tx_retries:int, type, uptime:num, username, vbeacons[]{id, since:num}, vlan_id:num, wlan_id, wxrule_id, wxrule_usage[]{tag_id, usage:int}, x:num, x_m:num, y:num, y_m:num, zones[]{id, since:num}}
GET /sites/{site_id}/stats/maps/{map_id}/clients — getSiteWirelessClientsStatsByMap
  q: start, end, duration, limit:int, page:int
  → []{accuracy:int, airespace_ifname, airwatch{authorized:bool}, annotation, ap_id, ap_mac, assoc_time:int, band, bssid, channel:int, dual_band:bool, family, firmware, group, guest{access_code_email, ap_mac, auth_method, authorized:bool, authorized_expiring_time:num, authorized_time:num, company, email, field1, field2, field3, field4, mac, minutes:int, name, random_mac:bool, ssid, wlan_id}, hardware, hostname, idle_time:num, ip, is_guest:bool, key_mgmt, last_seen:num, mac, manufacture, map_id, model, mxedge_id, num_locating_aps:int, os, os_type, os_version, power_saving:bool, proto, psk_id, rssi:num, rssizones[]{id, since:num}, rx_bps:int, rx_bytes:int, rx_pkts:int, rx_rate:num, rx_retries:int, site_id, snr:num, ssid, tx_bps:int, tx_bytes:int, tx_pkts:int, tx_rate:num, tx_retries:int, type, uptime:num, username, vbeacons[]{id, since:num}, vlan_id, wlan_id, wxrule_id, wxrule_usage[]{tag_id, usage:int}, x:num, x_m:num, y:num, y_m:num, zones[]{id, since:num}}
GET /sites/{site_id}/stats/maps/{map_id}/unconnected_clients — listSiteUnconnectedClientStats
  → []{ap_mac, last_seen:num, mac, manufacture, map_id, rssi:int, x:num, y:num}
```

### Sites Stats - Devices

```
GET /sites/{site_id}/stats/devices — listSiteDevicesStats
  q: type, status=all|connected|disconnected, limit:int, page:int
  → []{antenna_select, ap_redundancy{modules{*:{…}}, num_aps:int, num_aps_with_switch_redundancy:int}, arp_table_stats{arp_table_count:int, max_entries_supported:int}, auto_placement{info{…}, recommended_anchor:bool, status, status_detail, x:num, x_m:num, y:num, y_m:num}, auto_upgrade_stat{lastcheck:int}, bgp_peers[]{evpn_overlay:bool, for_overlay:bool, local_as{…}, neighbor, neighbor_as{…}, neighbor_mac, node, rx_pkts:int, rx_routes:int, state, timestamp:num, tx_pkts:int, tx_routes:int, up:bool, uptime:int, vrf_name}, ble_stat{beacon_enabled:bool, beacon_rate:int, eddystone_uid_enabled:bool, eddystone_uid_freq_msec:int, eddystone_uid_instance, eddystone_uid_namespace, eddystone_url_enabled:bool, eddystone_url_freq_msec:int, eddystone_url_url, ibeacon_enabled:bool, ibeacon_freq_msec:int, ibeacon_major:int, ibeacon_minor:int, ibeacon_uuid, major:int, minors[]:int, power:int, rx_bytes:int, rx_pkts:int, tx_bytes:int, tx_pkts:int, tx_resets:int, uuid}, cert_expiry:int, clients[]{device_mac, hostname, mac, port_id}, clients_stats{total{…}}, cluster_config{configuration, control_link_info{…}, ethernet_connection[]{…}, fabric_link_info{…}, last_status_change_reason, operational, primary_node_health, redundancy_group_information[]{…}, secondary_node_health, status}, cluster_stat{state}, conductor_name, config_reverted:bool, config_status, config_timestamp:int, config_version:int, cpu2_stat{idle:num, interrupt:num, load_avg[]:num, system:num, usage:num, user:num}, cpu_stat{idle:num, interrupt:num, load_avg[]:num, system:num, usage:num, user:num}, cpu_system:int, cpu_user:int, cpu_util:int, created_time:num, deviceprofile_id, deviceprofile_name, dhcpd2_stat{*:{num_ips:int, num_leased:int}}, dhcpd_stat{*:{num_ips:int, num_leased:int}}, env_stat{accel_x:num, accel_y:num, accel_z:num, ambient_temp:int, attitude:int, cpu_temp:int, humidity:int, magne_x:num, magne_y:num, magne_z:num, pressure:num, vcore_voltage:int}, esl_stat{channel:int, connected:bool, ip, mac, product_id, type, up:bool, vendor_id}, evpntopo_id, expiring_certs{*:int}, ext_ip, fw_versions_outofsync:bool, fwupdate{progress:int, status, status_id:int, timestamp:num, will_retry:bool}, gps_stat{accuracy:num, altitude:num, latitude:num, longitude:num, src, timestamp:num}, has_pcap:bool, hostname, hw_rev, id, if2_stat{*:{address_mode, ips[], nat_addresses[], network_name, port_id, port_usage, redundancy_state, rx_bytes:int, rx_pkts:int, servp_info{…}, tx_bytes:int, tx_pkts:int, up:bool, vlan:int, wan_name, wan_type}}, if_stat{*:{address_mode, ips[], nat_addresses[], network_name, port_id, port_usage, redundancy_state, rx_bytes:int, rx_pkts:int, servp_info{…}, tx_bytes:int, tx_pkts:int, up:bool, vlan:int, wan_name, wan_type}}, inactive_wired_vlans[]:int, iot_stat{*:{value:int}}, ip, ip2_stat{dhcp_server, dns[], dns_suffix[], gateway, gateway6, ip, ip6, ips{*:str}, netmask, netmask6}, ip_config{dns[], dns_suffix[], gateway, gateway6, ip, ip6, mtu:int, netmask, netmask6, type, type6, vlan_id:int}, ip_stat{dhcp_server, dns[], dns_suffix[], gateway, gateway6, ip, ip6, ips{*:str}, netmask, netmask6}, is_ha:bool, l2tp_stat{*:{sessions[]{…}, state, uptime:int, wxtunnel_id}}, last_seen:num, last_trouble{code, timestamp:num}, led{brightness:int, enabled:bool}, lldp_stat{chassis_id, lldp_med_supported:bool, mgmt_addr, mgmt_addrs[], port_desc, port_id, power_allocated:num, power_avail:int, power_budget:int, power_constrained:bool, power_draw:num, power_needed:int, power_opmode, power_request_count:int, power_requested:num, power_src, power_srcs[], system_desc, system_name}, lldp_stats{*:{chassis_id, lldp_med_supported:bool, mgmt_addr, mgmt_addrs[], port_desc, port_id, power_allocated:num, power_avail:int, power_budget:int, power_constrained:bool, power_draw:num, power_needed:int, power_opmode, power_request_count:int, power_requested:num, power_src, power_srcs[], system_desc, system_name}}, locating:bool, locked:bool, mac, mac_table_stats{mac_table_count:int, max_mac_entries_supported:int}, map_id, mem_total_kb:int, mem_used_kb:int, memory2_stat{usage:num}, memory_stat{usage:num}, mesh_downlinks{*:{band, channel:int, idle_time:int, last_seen:num, proto, rssi:int, rx_bps:int, rx_bytes:int, rx_packets:int, rx_rate:num, rx_retries:int, site_id, snr:int, tx_bps:int, tx_bytes:int, tx_packets:int, tx_rate:num, tx_retries:int}}, mesh_uplink{band, channel:int, idle_time:int, last_seen:num, proto, rssi:int, rx_bps:int, rx_bytes:int, rx_packets:int, rx_rate:num, rx_retries:int, site_id, snr:int, tx_bps:int, tx_bytes:int, tx_packets:int, tx_rate:num, tx_retries:int, uplink_ap_id}, model, modified_time:num, module2_stat[]{backup_version, bios_version, boot_partition, cpld_version, fans[]{…}, fpga_version, last_seen:num, locating:bool, mac, memory_stat{…}, model, network_resources[]{…}, optics_cpld_version, pending_version, poe{…}, poe_version, power_cpld_version, psus[]{…}, re_fpga_version, recovery_version, serial, status, temperatures[]{…}, tmc_fpga_version, uboot_version, uptime:int, vc_links[]{…}, vc_mode, vc_role, vc_state, version}, module_stat[]{backup_version, bios_version, boot_partition, cpld_version, fans[]{…}, fpga_version, last_seen:num, locating:bool, mac, memory_stat{…}, model, network_resources[]{…}, optics_cpld_version, pending_version, poe{…}, poe_version, power_cpld_version, psus[]{…}, re_fpga_version, recovery_version, serial, status, temperatures[]{…}, tmc_fpga_version, uboot_version, uptime:int, vc_links[]{…}, vc_mode, vc_role, vc_state, version}, mount, name, node_name, notes, num_clients:int, num_wlans:int, org_id, port_stat{*:{full_duplex:bool, rx_bytes:int, rx_errors:int, rx_peak_bps:int, rx_pkts:int, speed:int, tx_bytes:int, tx_peak_bps:int, tx_pkts:int, up:bool}}, ports[]{active:bool, auth_state, disabled:bool, for_site:bool, full_duplex:bool, jitter:num, latency:num, loss:num, lte_iccid, lte_imei, lte_imsi, mac_count:int, mac_limit:int, neighbor_mac, neighbor_port_desc, neighbor_system_name, poe_disabled:bool, poe_mode, poe_on:bool, port_id, port_ips[], port_mac, port_usage, power_draw:num, rx_bcast_pkts:int, rx_bps:int, rx_bytes:int, rx_errors:int, rx_mcast_pkts:int, rx_pkts:int, speed:int, stp_role, stp_state, tx_bcast_pkts:int, tx_bps:int, tx_bytes:int, tx_errors:int, tx_mcast_pkts:int, tx_pkts:int, type, unconfigured:bool, up:bool, xcvr_model, xcvr_part_number, xcvr_serial}, power_budget:int, power_constrained:bool, …+34}
GET /sites/{site_id}/stats/devices/{device_id} — getSiteDeviceStats
  q: fields
  → {antenna_select, ap_redundancy{modules{*:{num_aps:int, num_aps_with_switch_redundancy:int}}, num_aps:int, num_aps_with_switch_redundancy:int}, arp_table_stats{arp_table_count:int, max_entries_supported:int}, auto_placement{info{cluster_number:int, orientation_stats:int, probability_surface{…}}, recommended_anchor:bool, status, status_detail, x:num, x_m:num, y:num, y_m:num}, auto_upgrade_stat{lastcheck:int}, bgp_peers[]{evpn_overlay:bool, for_overlay:bool, local_as{}, neighbor, neighbor_as{}, neighbor_mac, node, rx_pkts:int, rx_routes:int, state, timestamp:num, tx_pkts:int, tx_routes:int, up:bool, uptime:int, vrf_name}, ble_stat{beacon_enabled:bool, beacon_rate:int, eddystone_uid_enabled:bool, eddystone_uid_freq_msec:int, eddystone_uid_instance, eddystone_uid_namespace, eddystone_url_enabled:bool, eddystone_url_freq_msec:int, eddystone_url_url, ibeacon_enabled:bool, ibeacon_freq_msec:int, ibeacon_major:int, ibeacon_minor:int, ibeacon_uuid, major:int, minors[]:int, power:int, rx_bytes:int, rx_pkts:int, tx_bytes:int, tx_pkts:int, tx_resets:int, uuid}, cert_expiry:int, clients[]{device_mac, hostname, mac, port_id}, clients_stats{total{num_aps[]:int, num_wired_clients:int}}, cluster_config{configuration, control_link_info{name, status}, ethernet_connection[]{name, status}, fabric_link_info{DataPlaneNotifiedStatus, Interface[], InternalStatus, State, Status}, last_status_change_reason, operational, primary_node_health, redundancy_group_information[]{Id:int, MonitoringFailure, Threshold:int}, secondary_node_health, status}, cluster_stat{state}, conductor_name, config_reverted:bool, config_status, config_timestamp:int, config_version:int, cpu2_stat{idle:num, interrupt:num, load_avg[]:num, system:num, usage:num, user:num}, cpu_stat{idle:num, interrupt:num, load_avg[]:num, system:num, usage:num, user:num}, cpu_system:int, cpu_user:int, cpu_util:int, created_time:num, deviceprofile_id, deviceprofile_name, dhcpd2_stat{*:{num_ips:int, num_leased:int}}, dhcpd_stat{*:{num_ips:int, num_leased:int}}, env_stat{accel_x:num, accel_y:num, accel_z:num, ambient_temp:int, attitude:int, cpu_temp:int, humidity:int, magne_x:num, magne_y:num, magne_z:num, pressure:num, vcore_voltage:int}, esl_stat{channel:int, connected:bool, ip, mac, product_id, type, up:bool, vendor_id}, evpntopo_id, expiring_certs{*:int}, ext_ip, fw_versions_outofsync:bool, fwupdate{progress:int, status, status_id:int, timestamp:num, will_retry:bool}, gps_stat{accuracy:num, altitude:num, latitude:num, longitude:num, src, timestamp:num}, has_pcap:bool, hostname, hw_rev, id, if2_stat{*:{address_mode, ips[], nat_addresses[], network_name, port_id, port_usage, redundancy_state, rx_bytes:int, rx_pkts:int, servp_info{asn, city, country_code, latitude:num, longitude:num, org, region_code}, tx_bytes:int, tx_pkts:int, up:bool, vlan:int, wan_name, wan_type}}, if_stat{*:{address_mode, ips[], nat_addresses[], network_name, port_id, port_usage, redundancy_state, rx_bytes:int, rx_pkts:int, servp_info{asn, city, country_code, latitude:num, longitude:num, org, region_code}, tx_bytes:int, tx_pkts:int, up:bool, vlan:int, wan_name, wan_type}}, inactive_wired_vlans[]:int, iot_stat{*:{value:int}}, ip, ip2_stat{dhcp_server, dns[], dns_suffix[], gateway, gateway6, ip, ip6, ips{*:str}, netmask, netmask6}, ip_config{dns[], dns_suffix[], gateway, gateway6, ip, ip6, mtu:int, netmask, netmask6, type, type6, vlan_id:int}, ip_stat{dhcp_server, dns[], dns_suffix[], gateway, gateway6, ip, ip6, ips{*:str}, netmask, netmask6}, is_ha:bool, l2tp_stat{*:{sessions[]{local_sid:int, remote_id, remote_sid:int, state}, state, uptime:int, wxtunnel_id}}, last_seen:num, last_trouble{code, timestamp:num}, led{brightness:int, enabled:bool}, lldp_stat{chassis_id, lldp_med_supported:bool, mgmt_addr, mgmt_addrs[], port_desc, port_id, power_allocated:num, power_avail:int, power_budget:int, power_constrained:bool, power_draw:num, power_needed:int, power_opmode, power_request_count:int, power_requested:num, power_src, power_srcs[], system_desc, system_name}, lldp_stats{*:{chassis_id, lldp_med_supported:bool, mgmt_addr, mgmt_addrs[], port_desc, port_id, power_allocated:num, power_avail:int, power_budget:int, power_constrained:bool, power_draw:num, power_needed:int, power_opmode, power_request_count:int, power_requested:num, power_src, power_srcs[], system_desc, system_name}}, locating:bool, locked:bool, mac, mac_table_stats{mac_table_count:int, max_mac_entries_supported:int}, map_id, mem_total_kb:int, mem_used_kb:int, memory2_stat{usage:num}, memory_stat{usage:num}, mesh_downlinks{*:{band, channel:int, idle_time:int, last_seen:num, proto, rssi:int, rx_bps:int, rx_bytes:int, rx_packets:int, rx_rate:num, rx_retries:int, site_id, snr:int, tx_bps:int, tx_bytes:int, tx_packets:int, tx_rate:num, tx_retries:int}}, mesh_uplink{band, channel:int, idle_time:int, last_seen:num, proto, rssi:int, rx_bps:int, rx_bytes:int, rx_packets:int, rx_rate:num, rx_retries:int, site_id, snr:int, tx_bps:int, tx_bytes:int, tx_packets:int, tx_rate:num, tx_retries:int, uplink_ap_id}, model, modified_time:num, module2_stat[]{backup_version, bios_version, boot_partition, cpld_version, fans[]{airflow, name, rpm:int, status}, fpga_version, last_seen:num, locating:bool, mac, memory_stat{usage:num}, model, network_resources[]{count:int, limit:int, type}, optics_cpld_version, pending_version, poe{max_power:num, power_draw:num, status}, poe_version, power_cpld_version, psus[]{name, status}, re_fpga_version, recovery_version, serial, status, temperatures[]{celsius:num, name, status}, tmc_fpga_version, uboot_version, uptime:int, vc_links[]{neighbor_module_idx:int, neighbor_port_id, port_id}, vc_mode, vc_role, vc_state, version}, module_stat[]{backup_version, bios_version, boot_partition, cpld_version, fans[]{airflow, name, rpm:int, status}, fpga_version, last_seen:num, locating:bool, mac, memory_stat{usage:num}, model, network_resources[]{count:int, limit:int, type}, optics_cpld_version, pending_version, poe{max_power:num, power_draw:num, status}, poe_version, power_cpld_version, psus[]{name, status}, re_fpga_version, recovery_version, serial, status, temperatures[]{celsius:num, name, status}, tmc_fpga_version, uboot_version, uptime:int, vc_links[]{neighbor_module_idx:int, neighbor_port_id, port_id}, vc_mode, vc_role, vc_state, version}, mount, name, node_name, notes, num_clients:int, num_wlans:int, org_id, port_stat{*:{full_duplex:bool, rx_bytes:int, rx_errors:int, rx_peak_bps:int, rx_pkts:int, speed:int, tx_bytes:int, tx_peak_bps:int, tx_pkts:int, up:bool}}, ports[]{active:bool, auth_state, disabled:bool, for_site:bool, full_duplex:bool, jitter:num, latency:num, loss:num, lte_iccid, lte_imei, lte_imsi, mac_count:int, mac_limit:int, neighbor_mac, neighbor_port_desc, neighbor_system_name, poe_disabled:bool, poe_mode, poe_on:bool, port_id, port_ips[], port_mac, port_usage, power_draw:num, rx_bcast_pkts:int, rx_bps:int, rx_bytes:int, rx_errors:int, rx_mcast_pkts:int, rx_pkts:int, speed:int, stp_role, stp_state, tx_bcast_pkts:int, tx_bps:int, tx_bytes:int, tx_errors:int, tx_mcast_pkts:int, tx_pkts:int, type, unconfigured:bool, up:bool, xcvr_model, xcvr_part_number, xcvr_serial}, power_budget:int, power_constrained:bool, …+34}
GET /sites/{site_id}/stats/devices/{device_id}/clients — getSiteAllClientsStatsByDevice
  → []{accuracy:int, airespace_ifname, airwatch{authorized:bool}, annotation, ap_id, ap_mac, assoc_time:int, band, bssid, channel:int, dual_band:bool, family, firmware, group, guest{access_code_email, ap_mac, auth_method, authorized:bool, authorized_expiring_time:num, authorized_time:num, company, email, field1, field2, field3, field4, mac, minutes:int, name, random_mac:bool, ssid, wlan_id}, hardware, hostname, idle_time:num, ip, is_guest:bool, key_mgmt, last_seen:num, mac, manufacture, map_id, model, mxedge_id, num_locating_aps:int, os, os_type, os_version, power_saving:bool, proto, psk_id, rssi:num, rssizones[]{id, since:num}, rx_bps:int, rx_bytes:int, rx_pkts:int, rx_rate:num, rx_retries:int, site_id, snr:num, ssid, tx_bps:int, tx_bytes:int, tx_pkts:int, tx_rate:num, tx_retries:int, type, uptime:num, username, vbeacons[]{id, since:num}, vlan_id, wlan_id, wxrule_id, wxrule_usage[]{tag_id, usage:int}, x:num, x_m:num, y:num, y_m:num, zones[]{id, since:num}}
GET /sites/{site_id}/stats/gateways/metrics — getSiteGatewayMetrics
  → {config_success:num, version_compliance{major_version{*:{major_count:int, major_version}}, score:num, type}}
GET /sites/{site_id}/stats/switches/metrics — getSiteSwitchesMetrics
  q: type=active_ports_summary, scope=site|switch, switch_mac
  → {active_ports_summary{details{active_port_count:int, total_port_count:int}, score:int, total_switch_count:int}, config_success{details{config_success_count:int}, score:int, total_switch_count:int}, version_compliance{details{major_versions[]{…}}, score:int, total_switch_count:int}}
```

### Sites Stats - Discovered Switches

```
GET /sites/{site_id}/stats/discovered_switch_metrics/search — searchSiteDiscoveredSwitchesMetrics
  q: scope=site|switch, type=inactive_wired_vlans|poe_compliance|switch_ap_affinity|version_compliance, limit:int, start, end, duration, sort, search_after
  → {end:num, limit:int, next, results[]{adopted:bool, aps[]{hostname, mac, poe_status:bool, port, port_id, power_draw:int, when}, chassis_id[], hostname, mgmt_addr, model, org_id, scope, score:int, site_id, system_desc, system_name, timestamp:num, type, vendor, version}, start:num, total:int}
GET /sites/{site_id}/stats/discovered_switches/count — countSiteDiscoveredSwitches
  q: distinct=device_type|hostname|mgmt_addr|model|system_name|vendor|version, device_type=ap|camera|digital_signage|endpoint|gateway|switch|unknown|voip, start, end, duration, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /sites/{site_id}/stats/discovered_switches/metrics — listSiteDiscoveredSwitchesMetrics
  q: threshold, system_name
  → {inactive_wired_vlans{details{}, score:num}, poe_compliance{details{total_aps:int, total_power:num}, score:num}, switch_ap_affinity{details{system_name[], threshold:num}, score:num}, version_compliance{details{major_versions[]{…}, total_switch_count:int}, score:num}}
GET /sites/{site_id}/stats/discovered_switches/search — searchSiteDiscoveredSwitches
  q: adopted:bool, system_name, hostname, vendor, model, version, device_type=ap|camera|digital_signage|endpoint|gateway|switch|unknown|voip, limit:int, start, end, duration, sort, search_after
  → {end:num, limit:int, next, results[]{adopted:bool, ap_redundancy{modules{*:{…}}, num_aps:int, num_aps_with_switch_redundancy:int}, aps[]{hostname, inactive_wired_vlans[]:int, mac, poe_status:bool, port, port_id, power_draw:num, when}, chassis_id[], device_type, for_site:bool, hostname, mgmt_addr, model, org_id, site_id, system_desc, system_name, timestamp:num, vendor, version}, start:num, total:int}
```

### Sites Stats - IoT Endpoints

```
GET /sites/{site_id}/iotendpoints/count — countSiteIotEndpoints
  q: distinct=ap_mac|mac|site_id|type, start, end, duration, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /sites/{site_id}/iotendpoints/search — searchSiteIotEndpoints
  q: ap_mac, mac, type, mfg, limit:int, start, end, duration
  → {end:num, results[]{ap_mac, id, lqi:int, mac, mfg, model, timestamp:num, type}, start:num, total:int}
```

### Sites Stats - MxEdges

```
GET /sites/{site_id}/stats/mxedges — listSiteMxEdgesStats
  q: start, end, duration, limit:int, page:int
  → []{cpu_stat{cpus{*:{…}}, idle:int, interrupt:int, system:int, usage:int, user:int}, created_time:num, drop_stat{drop_ip4_must_fragment:int, drop_ipsec_no_sa:int, drop_ipsec_unknown_spi:int, drop_l2tp_no_session:int, drop_protected_svi:int, drop_vlan_not_on_port:int}, fips_enabled:bool, for_site:bool, fwupdate{progress:int, status, status_id:int, timestamp:num, will_retry:bool}, id, idrac_version, inactive_vlan_strs{l2tp[], wired[]}, ip_stat{ip, ip6, ips{*:str}, macs{*:str}, netmask, netmask6}, kernel_abi, kernel_version, lag_stat{*:{active_ports[]}}, last_seen:num, mac, magic, memory_stat{active:int, available:int, buffers:int, cached:int, free:int, inactive:int, swap_cached:int, swap_free:int, swap_total:int, total:int, usage:int}, model, modified_time:num, mxagent_registered:bool, mxcluster_id, name, num_tunnels:int, oob_ip_config{autoconf6:bool, dhcp6:bool, dns[], gateway, gateway6, ip, ip6, netmask, netmask6, type, type6}, oob_ip_stat{dns[], full_duplex:bool, gateway, gateway6, ifname, ip, ip6, lldp_nd[]{…}, mac, mtu:int, netmask, netmask6, rx_bytes:int, rx_dropped:int, rx_errors:int, rx_multicast:int, rx_pkts:int, speed:int, tx_bytes:int, tx_dropped:int, tx_errors:int, tx_pkts:int, type, type6}, org_id, port_stat{*:{full_duplex:bool, lacp{…}, lldp_stats{…}, mac, rx_bytes:int, rx_errors:int, rx_pkts:int, sfp{…}, speed:int, state, tx_bytes:int, tx_errors:int, tx_pkts:int, up:bool}}, serial, service_stat{*:{ext_ip, last_seen:num, package_state, package_version, running_state, uptime:int}}, services[], site_id, status, tunterm_ip_config{gateway, ip, netmask}, tunterm_mac, tunterm_port_config{downstream_ports[], separate_upstream_downstream:bool, upstream_ports[]}, tunterm_registered:bool, tunterm_stat{monitoring_failed:bool}, uptime:int, virtualization_type}
GET /sites/{site_id}/stats/mxedges/{mxedge_id} — getSiteMxEdgeStats
  q: start, end, duration
  → {cpu_stat{cpus{*:{idle:num, interrupt:num, load_avg[]:num, system:num, usage:num, user:num}}, idle:int, interrupt:int, system:int, usage:int, user:int}, created_time:num, drop_stat{drop_ip4_must_fragment:int, drop_ipsec_no_sa:int, drop_ipsec_unknown_spi:int, drop_l2tp_no_session:int, drop_protected_svi:int, drop_vlan_not_on_port:int}, fips_enabled:bool, for_site:bool, fwupdate{progress:int, status, status_id:int, timestamp:num, will_retry:bool}, id, idrac_version, inactive_vlan_strs{l2tp[], wired[]}, ip_stat{ip, ip6, ips{*:str}, macs{*:str}, netmask, netmask6}, kernel_abi, kernel_version, lag_stat{*:{active_ports[]}}, last_seen:num, mac, magic, memory_stat{active:int, available:int, buffers:int, cached:int, free:int, inactive:int, swap_cached:int, swap_free:int, swap_total:int, total:int, usage:int}, model, modified_time:num, mxagent_registered:bool, mxcluster_id, name, num_tunnels:int, oob_ip_config{autoconf6:bool, dhcp6:bool, dns[], gateway, gateway6, ip, ip6, netmask, netmask6, type, type6}, oob_ip_stat{dns[], full_duplex:bool, gateway, gateway6, ifname, ip, ip6, lldp_nd[]{capabilities, chassis_id, link, port_desc, port_id, system_name}, mac, mtu:int, netmask, netmask6, rx_bytes:int, rx_dropped:int, rx_errors:int, rx_multicast:int, rx_pkts:int, speed:int, tx_bytes:int, tx_dropped:int, tx_errors:int, tx_pkts:int, type, type6}, org_id, port_stat{*:{full_duplex:bool, lacp{mux_state, rx_lacpdu:int, rx_state, tx_lacpdu:int}, lldp_stats{chassis_id, mgmt_addr, port_desc, port_id, system_desc, system_name}, mac, rx_bytes:int, rx_errors:int, rx_pkts:int, sfp{codes, mbps:int, part_no, serial_no, type:int, vendor}, speed:int, state, tx_bytes:int, tx_errors:int, tx_pkts:int, up:bool}}, serial, service_stat{*:{ext_ip, last_seen:num, package_state, package_version, running_state, uptime:int}}, services[], site_id, status, tunterm_ip_config{gateway, ip, netmask}, tunterm_mac, tunterm_port_config{downstream_ports[], separate_upstream_downstream:bool, upstream_ports[]}, tunterm_registered:bool, tunterm_stat{monitoring_failed:bool}, uptime:int, virtualization_type}
```

### Sites Stats - Ospf

```
GET /sites/{site_id}/stats/ospf_peers/count — countOrgOspfStats
  q: distinct=site_id|org_id|mac|peer_ip|port_id|state|vrf_name, state, start, end, limit:int, sort, search_after
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /sites/{site_id}/stats/ospf_peers/search — searchSiteOspfStats
  q: mac, vrf_name, peer_ip, start, end, limit:int, sort, search_after
  → {end:int, limit:int, next, results[]{dead_time:int, mac, neighbor, neighbor_id, org_id, peer_ip, port_id, priority:int, site_id, state, timestamp:num, up:bool, vrf_name}, start:int, total:int}
```

### Sites Stats - Ports

```
GET /sites/{site_id}/stats/ports/count — countSiteSwOrGwPorts
  q: distinct, full_duplex:bool, mac, neighbor_mac, neighbor_port_desc, neighbor_system_name, poe_disabled:bool, poe_mode, poe_on:bool, port_id, port_mac, power_draw:num, tx_pkts:int, rx_pkts:int, rx_bytes:int, tx_bps:int, rx_bps:int, tx_mcast_pkts:int, tx_bcast_pkts:int, rx_mcast_pkts:int, rx_bcast_pkts:int, speed:int, stp_state=|blocking|disabled|forwarding|learning|listening, stp_role=|alternate|backup|designated|disabled|root|root-prevented, auth_state=|authenticated|authenticating|held|init, up:bool, start, end, duration, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /sites/{site_id}/stats/ports/search — searchSiteSwOrGwPorts
  q: device_type=switch|gateway|all, auth_state=|authenticated|authenticating|held|init, full_duplex:bool, lte_imsi, lte_iccid, lte_imei, mac, neighbor_mac, neighbor_port_desc, neighbor_system_name, poe_disabled:bool, poe_mode, poe_on:bool, poe_priority=low|high, port_id, port_ips, port_mac, speed:int, stp_state=|blocking|disabled|forwarding|learning|listening, stp_role=|alternate|backup|designated|disabled|root|root-prevented, up:bool, xcvr_part_number, limit:int, sort, search_after
  → {end:int, limit:int, next, results[]{active:bool, auth_state, disabled:bool, for_site:bool, full_duplex:bool, jitter:num, last_flapped:num, latency:num, loss:num, lte_iccid, lte_imei, lte_imsi, mac, mac_count:int, mac_limit:int, neighbor_mac, neighbor_port_desc, neighbor_system_name, org_id, poe_disabled:bool, poe_mode, poe_on:bool, poe_priority, port_id, port_ips[], port_mac, port_usage, power_draw:num, rx_bcast_pkts:int, rx_bps:int, rx_bytes:int, rx_errors:int, rx_mcast_pkts:int, rx_pkts:int, site_id, speed:int, stp_role, stp_state, tx_bcast_pkts:int, tx_bps:int, tx_bytes:int, tx_errors:int, tx_mcast_pkts:int, tx_pkts:int, type, unconfigured:bool, up:bool, uplink:bool, xcvr_model, xcvr_part_number, xcvr_serial}, start:int, total:int}
```

### Sites Stats - VTEP Peers

```
GET /sites/{site_id}/stats/vtep_peers/count — countSiteVtepStats
  q: distinct=ip|mac|peer_ip|peer_mac|site_id, start, end, duration, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /sites/{site_id}/stats/vtep_peers/search — searchSiteVtepStats
  q: mac, ip, peer_ip, peer_mac, limit:int, start, end, duration, sort, search_after
  → {end:num, limit:int, next, results[]{ip, mac, org_id, peer_ip, peer_mac, rx_bytes:int, rx_pkts:int, site_id, timestamp:num, tx_bytes:int, tx_pkts:int}, start:num, total:int}
```

### Sites Stats - WxRules

```
GET /sites/{site_id}/stats/wxrules — getSiteWxRulesUsage
  → []{action, client_mac[], dst_allow_wxtags[], dst_deny_wxtags[], dst_wxtags[], name, order:int, src_wxtags[], usage{*:{num_flows:int}}}
```

### Sites Stats - Zones

```
GET /sites/{site_id}/stats/rssizones — listSiteRssiZonesStats
  → []{assets_wait{avg:num, max:num, min:num, p95:num}, clients_wait{avg:num, max:num, min:num, p95:num}, created_time:num, devices[]{device_id, rssi:int}, discovered_assets_wait{avg:num, max:num, min:num, p95:num}, id, modified_time:num, name, num_assets:int, num_clients:int, num_discovered_assets:int, num_sdkclients:int, num_unconnected_clients:int, occupancy_limit:int, org_id, sdkclients_wait{avg:num, max:num, min:num, p95:num}, site_id, unconnected_clients_wait{avg:num, max:num, min:num, p95:num}}
GET /sites/{site_id}/stats/rssizones/{zone_id} — getSiteRssiZoneStats
  → {assets[], client_waits{avg:int, max:int, min:int, p95:int}, clients[], id, map_id, name, num_clients:int, num_sdkclients:int, sdkclients[]}
GET /sites/{site_id}/stats/zones — listSiteZonesStats
  q: map_id, min_duration:int
  → []{assets_wait{avg:num, max:num, min:num, p95:num}, clients_wait{avg:num, max:num, min:num, p95:num}, created_time:num, discovered_assets_wait{avg:num, max:num, min:num, p95:num}, id, map_id, modified_time:num, name, num_assets:int, num_clients:int, num_discovered_assets:int, num_sdkclients:int, num_unconnected_clients:int, occupancy_limit:int, org_id, sdkclients_wait{avg:num, max:num, min:num, p95:num}, site_id, unconnected_clients_wait{avg:num, max:num, min:num, p95:num}, vertices[]{x:num, y:num}, vertices_m[]{x:num, y:num}}
GET /sites/{site_id}/stats/zones/{zone_id} — getSiteZoneStats
  → {assets[], client_waits{avg:int, max:int, min:int, p95:int}, clients[], id, map_id, name, num_clients:int, num_sdkclients:int, sdkclients[]}
```

### Sites Synthetic Tests

```
GET /sites/{site_id}/devices/{device_id}/synthetic_test — getSiteDeviceSyntheticTest
  → {by, device_type, failed:bool, latency:int, mac, port_id, reason, rx_mbps:int, start_time:int, status, timestamp:num, tx_mbps:int, type, vlan_id:int}
GET /sites/{site_id}/synthetic_test/search — searchSiteSyntheticTest
  q: mac, port_id, vlan_id, by, reason, type=arp|curl|dhcp|dhcp6|dns|lan_connectivity|radius|speedtest, protocol=ping|traceroute, tenant, limit:int, start, end, duration, search_after
  → {end:int, limit:int, next, results[]{by, device_type, failed:bool, latency:int, mac, port_id, reason, rx_mbps:int, start_time:int, status, timestamp:num, tx_mbps:int, type, vlan_id:int}, start:int, total:int}
```

### Sites UI Settings

```
GET /sites/{site_id}/uisettings — listSiteUiSettings
  → []{created_time:num, defaultScopeId, defaultScopeType, defaultTimeRange{end:int, endDate, interval, name, shortName, start:int, usePreset:bool}, description, for_site:bool, id, isCustomDataboard:bool, isScopeLinked:bool, isTimeRangeLinked:bool, modified_time:num, name, org_id, purpose, site_id, tiles[]{chartBand, chartColor, chartDirection, chartRankBy, chartType, colspan:int, column:int, hideEmptyRows:bool, id, metric{…}, name, row:int, rowspan:int, scopeId, scopeType, sortedColumnIds[], timeRange{…}, trendType, vizType}}
GET /sites/{site_id}/uisettings/derived — listSiteUiSettingDerived
  → {created_time:num, defaultScopeId, defaultScopeType, defaultTimeRange{end:int, endDate, interval, name, shortName, start:int, usePreset:bool}, description, for_site:bool, id, isCustomDataboard:bool, isScopeLinked:bool, isTimeRangeLinked:bool, modified_time:num, name, org_id, purpose, site_id, tiles[]{chartBand, chartColor, chartDirection, chartRankBy, chartType, colspan:int, column:int, hideEmptyRows:bool, id, metric{apiName}, name, row:int, rowspan:int, scopeId, scopeType, sortedColumnIds[], timeRange{end:num, endDate, interval, name, shortName, start:int, usePreset:bool}, trendType, vizType}}
GET /sites/{site_id}/uisettings/{uisetting_id} — getSiteUiSetting
  → {created_time:num, defaultScopeId, defaultScopeType, defaultTimeRange{end:int, endDate, interval, name, shortName, start:int, usePreset:bool}, description, for_site:bool, id, isCustomDataboard:bool, isScopeLinked:bool, isTimeRangeLinked:bool, modified_time:num, name, org_id, purpose, site_id, tiles[]{chartBand, chartColor, chartDirection, chartRankBy, chartType, colspan:int, column:int, hideEmptyRows:bool, id, metric{apiName}, name, row:int, rowspan:int, scopeId, scopeType, sortedColumnIds[], timeRange{end:num, endDate, interval, name, shortName, start:int, usePreset:bool}, trendType, vizType}}
```

### Sites vBeacons

```
GET /sites/{site_id}/vbeacons — listSiteVBeacons
  q: limit:int, page:int
  → []{created_time:num, for_site:bool, id, major:int, map_id, message, minor:int, modified_time:num, name, org_id, power:int, power_mode, site_id, url, uuid, wayfinding_nodename, x:num, y:num}
GET /sites/{site_id}/vbeacons/{vbeacon_id} — getSiteVBeacon
  → {created_time:num, for_site:bool, id, major:int, map_id, message, minor:int, modified_time:num, name, org_id, power:int, power_mode, site_id, url, uuid, wayfinding_nodename, x:num, y:num}
```

### Sites VPNs

```
GET /sites/{site_id}/vpns/derived — listSiteVpnsDerived
  q: resolve:bool
  → []{created_time:num, id, modified_time:num, name, org_id, path_selection{strategy}, paths{*:{bfd_profile, bfd_use_tunnel_mode:bool, ip, peer_paths{*:{…}}, pod:int, traffic_shaping{…}}}, type}
```

### Sites WAN Usages

```
GET /sites/{site_id}/wan_usages/count — countSiteWanUsage
  q: mac, peer_mac, port_id, peer_port_id, policy, tenant, path_type, distinct=mac|path_type|peer_mac|peer_port_id|policy|port_id|tenant, start, end, duration, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /sites/{site_id}/wan_usages/search — searchSiteWanUsage
  q: mac, peer_mac, port_id, peer_port_id, policy, tenant, path_type, limit:int, start, end, duration, sort
  → {end:num, limit:int, results[]{mac, path_type, path_weight:int, peer_mac, peer_port_id, policy, port_id, tenant}, start:num}
```

### Sites Webhooks

```
GET /sites/{site_id}/webhooks — listSiteWebhooks
  q: limit:int, page:int
  → []{assetfilter_ids[], created_time:num, default_action, enabled:bool, for_site:bool, headers{*:str}, id, modified_time:num, name, oauth2_client_id, oauth2_client_secret, oauth2_grant_type, oauth2_password, oauth2_scopes[], oauth2_token_url, oauth2_username, org_id, rules{*:array}, secret, single_event_per_message:bool, site_id, splunk_token, topics[], type, url, verify_cert:bool}
GET /sites/{site_id}/webhooks/{webhook_id} — getSiteWebhook
  → {assetfilter_ids[], created_time:num, default_action, enabled:bool, for_site:bool, headers{*:str}, id, modified_time:num, name, oauth2_client_id, oauth2_client_secret, oauth2_grant_type, oauth2_password, oauth2_scopes[], oauth2_token_url, oauth2_username, org_id, rules{*:array}, secret, single_event_per_message:bool, site_id, splunk_token, topics[], type, url, verify_cert:bool}
GET /sites/{site_id}/webhooks/{webhook_id}/events/count — countSiteWebhooksDeliveries
  q: error, status_code:int, topic=alarms|audits|device-updowns|occupancy-alerts|ping, distinct=status|status_code|topic|webhook_id, start, end, duration, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /sites/{site_id}/webhooks/{webhook_id}/events/search — searchSiteWebhooksDeliveries
  q: error, status_code:int, topic=alarms|audits|device-updowns|occupancy-alerts|ping, limit:int, start, end, duration, sort, search_after
  → {end:int, limit:int, next, results[]{error, id, org_id, req_headers, req_payload, req_url, resp_body, resp_headers, site_id, status, status_code:int, timestamp:num, topic, webhook_id}, start:int, total:int}
```

### Sites Wlans

```
GET /sites/{site_id}/wlans — listSiteWlans
  q: limit:int, page:int
  → []{acct_immediate_update:bool, acct_interim_interval:int, acct_servers[]{host, keywrap_enabled:bool, keywrap_format, keywrap_kek, keywrap_mack, port{…}, secret}, airwatch{api_key, console_url, enabled:bool, password, username}, allow_ipv6_ndp:bool, allow_mdns:bool, allow_ssdp:bool, ap_ids[], app_limit{apps{*:int}, enabled:bool, wxtag_ids{*:int}}, app_qos{apps{*:{…}}, enabled:bool, others[]{…}}, apply_to, arp_filter:bool, auth{anticlog_threshold:int, disable_gtk_rekey:bool, eap_reauth:bool, enable_beacon_protection:bool, enable_gcmp256:bool, enable_mac_auth:bool, key_idx:int, keys[], multi_psk_only:bool, owe, pairwise[], private_wlan:bool, psk, type, wep_as_secondary_auth:bool}, auth_server_selection, auth_servers[]{host, keywrap_enabled:bool, keywrap_format, keywrap_kek, keywrap_mack, port{…}, require_message_authenticator:bool, secret}, auth_servers_nas_id, auth_servers_nas_ip, auth_servers_retries:int, auth_servers_timeout:int, band, band_steer:bool, band_steer_force_band5:bool, bands[], block_blacklist_clients:bool, bonjour{additional_vlan_ids{…}, enabled:bool, services{*:{…}}}, cisco_cwa{allowed_hostnames[], allowed_subnets[], blocked_subnets[], enabled:bool}, client_limit_down{}, client_limit_down_enabled:bool, client_limit_up{}, client_limit_up_enabled:bool, coa_servers[]{disable_event_timestamp_check:bool, enabled:bool, ip, port{…}, secret}, created_time:num, disable_11ax:bool, disable_11be:bool, disable_ht_vht_rates:bool, disable_message_authenticator_check:bool, disable_uapsd:bool, disable_v1_roam_notify:bool, disable_v2_roam_notify:bool, disable_when_gateway_unreachable:bool, disable_when_mxtunnel_down:bool, disable_wmm:bool, dns_server_rewrite{enabled:bool, radius_groups{*:str}}, dtim:int, dynamic_psk{default_psk, default_vlan_id{…}, enabled:bool, force_lookup:bool, local_vlan_ids[]{…}, source}, dynamic_vlan{default_vlan_id{…}, default_vlan_ids[]{…}, enabled:bool, local_vlan_ids[]{…}, type, vlans{*:str}}, enable_ftm:bool, enable_local_keycaching:bool, enable_mlo:bool, enable_wireless_bridging:bool, enable_wireless_bridging_dhcp_tracking:bool, enabled:bool, fast_dot1x_timers:bool, for_site:bool, hide_ssid:bool, hostname_ie:bool, hotspot20{domain_name[], enabled:bool, nai_realms[], operators[], rcoi[], venue_name}, id, inject_dhcp_option_82{circuit_id, enabled:bool}, interface, isolation:bool, l2_isolation:bool, legacy_overds:bool, limit_bcast:bool, limit_probe_response:bool, max_idletime:int, max_num_clients:int, mist_nac{acct_interim_interval:int, auth_servers_retries:int, auth_servers_timeout:int, coa_enabled:bool, coa_port:int, enabled:bool, fast_dot1x_timers:bool, network, source_ip}, modified_time:num, msp_id, mxtunnel_id, mxtunnel_ids[], mxtunnel_name[], no_static_dns:bool, no_static_ip:bool, org_id, portal{allow_wlan_id_roam:bool, amazon_client_id, amazon_client_secret, amazon_email_domains[], amazon_enabled:bool, amazon_expire:int, auth, azure_client_id, azure_client_secret, azure_enabled:bool, azure_expire:int, azure_tenant_id, broadnet_password, broadnet_sid, broadnet_user_id, bypass_when_cloud_down:bool, clickatell_api_key, cross_site:bool, email_enabled:bool, enabled:bool, expire:int, external_portal_url, facebook_client_id, facebook_client_secret, facebook_email_domains[], facebook_enabled:bool, facebook_expire:int, forward:bool, forward_url, google_client_id, google_client_secret, google_email_domains[], google_enabled:bool, google_expire:int, gupshup_password, gupshup_userid, microsoft_client_id, microsoft_client_secret, microsoft_email_domains[], microsoft_enabled:bool, microsoft_expire:int, passphrase_enabled:bool, passphrase_expire:int, password, predefined_sponsors_enabled:bool, predefined_sponsors_hide_email:bool, privacy:bool, puzzel_password, puzzel_service_id, puzzel_username, smsMessageFormat, sms_enabled:bool, sms_expire:int, sms_provider, smsglobal_api_key, smsglobal_api_secret, smsglobal_sender, sponsor_auto_approve:bool, sponsor_email_domains[], sponsor_enabled:bool, sponsor_expire:int, sponsor_link_validity_duration{…}, sponsor_notify_all:bool, sponsor_status_notify:bool, sponsors{…}, sso_default_role, sso_forced_role, sso_idp_cert, sso_idp_sign_algo, sso_idp_sso_url, sso_issuer, sso_nameid_format, telstra_client_id, telstra_client_secret, twilio_auth_token, twilio_phone_number, twilio_sid}, portal_allowed_hostnames[], portal_allowed_subnets[], portal_api_secret, …+28}
GET /sites/{site_id}/wlans/derived — listSiteWlansDerived
  q: resolve:bool, wlan_id
  → []{acct_immediate_update:bool, acct_interim_interval:int, acct_servers[]{host, keywrap_enabled:bool, keywrap_format, keywrap_kek, keywrap_mack, port{…}, secret}, airwatch{api_key, console_url, enabled:bool, password, username}, allow_ipv6_ndp:bool, allow_mdns:bool, allow_ssdp:bool, ap_ids[], app_limit{apps{*:int}, enabled:bool, wxtag_ids{*:int}}, app_qos{apps{*:{…}}, enabled:bool, others[]{…}}, apply_to, arp_filter:bool, auth{anticlog_threshold:int, disable_gtk_rekey:bool, eap_reauth:bool, enable_beacon_protection:bool, enable_gcmp256:bool, enable_mac_auth:bool, key_idx:int, keys[], multi_psk_only:bool, owe, pairwise[], private_wlan:bool, psk, type, wep_as_secondary_auth:bool}, auth_server_selection, auth_servers[]{host, keywrap_enabled:bool, keywrap_format, keywrap_kek, keywrap_mack, port{…}, require_message_authenticator:bool, secret}, auth_servers_nas_id, auth_servers_nas_ip, auth_servers_retries:int, auth_servers_timeout:int, band, band_steer:bool, band_steer_force_band5:bool, bands[], block_blacklist_clients:bool, bonjour{additional_vlan_ids{…}, enabled:bool, services{*:{…}}}, cisco_cwa{allowed_hostnames[], allowed_subnets[], blocked_subnets[], enabled:bool}, client_limit_down{}, client_limit_down_enabled:bool, client_limit_up{}, client_limit_up_enabled:bool, coa_servers[]{disable_event_timestamp_check:bool, enabled:bool, ip, port{…}, secret}, created_time:num, disable_11ax:bool, disable_11be:bool, disable_ht_vht_rates:bool, disable_message_authenticator_check:bool, disable_uapsd:bool, disable_v1_roam_notify:bool, disable_v2_roam_notify:bool, disable_when_gateway_unreachable:bool, disable_when_mxtunnel_down:bool, disable_wmm:bool, dns_server_rewrite{enabled:bool, radius_groups{*:str}}, dtim:int, dynamic_psk{default_psk, default_vlan_id{…}, enabled:bool, force_lookup:bool, local_vlan_ids[]{…}, source}, dynamic_vlan{default_vlan_id{…}, default_vlan_ids[]{…}, enabled:bool, local_vlan_ids[]{…}, type, vlans{*:str}}, enable_ftm:bool, enable_local_keycaching:bool, enable_mlo:bool, enable_wireless_bridging:bool, enable_wireless_bridging_dhcp_tracking:bool, enabled:bool, fast_dot1x_timers:bool, for_site:bool, hide_ssid:bool, hostname_ie:bool, hotspot20{domain_name[], enabled:bool, nai_realms[], operators[], rcoi[], venue_name}, id, inject_dhcp_option_82{circuit_id, enabled:bool}, interface, isolation:bool, l2_isolation:bool, legacy_overds:bool, limit_bcast:bool, limit_probe_response:bool, max_idletime:int, max_num_clients:int, mist_nac{acct_interim_interval:int, auth_servers_retries:int, auth_servers_timeout:int, coa_enabled:bool, coa_port:int, enabled:bool, fast_dot1x_timers:bool, network, source_ip}, modified_time:num, msp_id, mxtunnel_id, mxtunnel_ids[], mxtunnel_name[], no_static_dns:bool, no_static_ip:bool, org_id, portal{allow_wlan_id_roam:bool, amazon_client_id, amazon_client_secret, amazon_email_domains[], amazon_enabled:bool, amazon_expire:int, auth, azure_client_id, azure_client_secret, azure_enabled:bool, azure_expire:int, azure_tenant_id, broadnet_password, broadnet_sid, broadnet_user_id, bypass_when_cloud_down:bool, clickatell_api_key, cross_site:bool, email_enabled:bool, enabled:bool, expire:int, external_portal_url, facebook_client_id, facebook_client_secret, facebook_email_domains[], facebook_enabled:bool, facebook_expire:int, forward:bool, forward_url, google_client_id, google_client_secret, google_email_domains[], google_enabled:bool, google_expire:int, gupshup_password, gupshup_userid, microsoft_client_id, microsoft_client_secret, microsoft_email_domains[], microsoft_enabled:bool, microsoft_expire:int, passphrase_enabled:bool, passphrase_expire:int, password, predefined_sponsors_enabled:bool, predefined_sponsors_hide_email:bool, privacy:bool, puzzel_password, puzzel_service_id, puzzel_username, smsMessageFormat, sms_enabled:bool, sms_expire:int, sms_provider, smsglobal_api_key, smsglobal_api_secret, smsglobal_sender, sponsor_auto_approve:bool, sponsor_email_domains[], sponsor_enabled:bool, sponsor_expire:int, sponsor_link_validity_duration{…}, sponsor_notify_all:bool, sponsor_status_notify:bool, sponsors{…}, sso_default_role, sso_forced_role, sso_idp_cert, sso_idp_sign_algo, sso_idp_sso_url, sso_issuer, sso_nameid_format, telstra_client_id, telstra_client_secret, twilio_auth_token, twilio_phone_number, twilio_sid}, portal_allowed_hostnames[], portal_allowed_subnets[], portal_api_secret, …+28}
GET /sites/{site_id}/wlans/{wlan_id} — getSiteWlan
  → {acct_immediate_update:bool, acct_interim_interval:int, acct_servers[]{host, keywrap_enabled:bool, keywrap_format, keywrap_kek, keywrap_mack, port{}, secret}, airwatch{api_key, console_url, enabled:bool, password, username}, allow_ipv6_ndp:bool, allow_mdns:bool, allow_ssdp:bool, ap_ids[], app_limit{apps{*:int}, enabled:bool, wxtag_ids{*:int}}, app_qos{apps{*:{dscp{…}, dst_subnet, src_subnet}}, enabled:bool, others[]{dscp{…}, dst_subnet, port_ranges, protocol, src_subnet}}, apply_to, arp_filter:bool, auth{anticlog_threshold:int, disable_gtk_rekey:bool, eap_reauth:bool, enable_beacon_protection:bool, enable_gcmp256:bool, enable_mac_auth:bool, key_idx:int, keys[], multi_psk_only:bool, owe, pairwise[], private_wlan:bool, psk, type, wep_as_secondary_auth:bool}, auth_server_selection, auth_servers[]{host, keywrap_enabled:bool, keywrap_format, keywrap_kek, keywrap_mack, port{}, require_message_authenticator:bool, secret}, auth_servers_nas_id, auth_servers_nas_ip, auth_servers_retries:int, auth_servers_timeout:int, band, band_steer:bool, band_steer_force_band5:bool, bands[], block_blacklist_clients:bool, bonjour{additional_vlan_ids{}, enabled:bool, services{*:{disable_local:bool, radius_groups[], scope}}}, cisco_cwa{allowed_hostnames[], allowed_subnets[], blocked_subnets[], enabled:bool}, client_limit_down{}, client_limit_down_enabled:bool, client_limit_up{}, client_limit_up_enabled:bool, coa_servers[]{disable_event_timestamp_check:bool, enabled:bool, ip, port{}, secret}, created_time:num, disable_11ax:bool, disable_11be:bool, disable_ht_vht_rates:bool, disable_message_authenticator_check:bool, disable_uapsd:bool, disable_v1_roam_notify:bool, disable_v2_roam_notify:bool, disable_when_gateway_unreachable:bool, disable_when_mxtunnel_down:bool, disable_wmm:bool, dns_server_rewrite{enabled:bool, radius_groups{*:str}}, dtim:int, dynamic_psk{default_psk, default_vlan_id{}, enabled:bool, force_lookup:bool, local_vlan_ids[]{}, source}, dynamic_vlan{default_vlan_id{}, default_vlan_ids[]{}, enabled:bool, local_vlan_ids[]{}, type, vlans{*:str}}, enable_ftm:bool, enable_local_keycaching:bool, enable_mlo:bool, enable_wireless_bridging:bool, enable_wireless_bridging_dhcp_tracking:bool, enabled:bool, fast_dot1x_timers:bool, for_site:bool, hide_ssid:bool, hostname_ie:bool, hotspot20{domain_name[], enabled:bool, nai_realms[], operators[], rcoi[], venue_name}, id, inject_dhcp_option_82{circuit_id, enabled:bool}, interface, isolation:bool, l2_isolation:bool, legacy_overds:bool, limit_bcast:bool, limit_probe_response:bool, max_idletime:int, max_num_clients:int, mist_nac{acct_interim_interval:int, auth_servers_retries:int, auth_servers_timeout:int, coa_enabled:bool, coa_port:int, enabled:bool, fast_dot1x_timers:bool, network, source_ip}, modified_time:num, msp_id, mxtunnel_id, mxtunnel_ids[], mxtunnel_name[], no_static_dns:bool, no_static_ip:bool, org_id, portal{allow_wlan_id_roam:bool, amazon_client_id, amazon_client_secret, amazon_email_domains[], amazon_enabled:bool, amazon_expire:int, auth, azure_client_id, azure_client_secret, azure_enabled:bool, azure_expire:int, azure_tenant_id, broadnet_password, broadnet_sid, broadnet_user_id, bypass_when_cloud_down:bool, clickatell_api_key, cross_site:bool, email_enabled:bool, enabled:bool, expire:int, external_portal_url, facebook_client_id, facebook_client_secret, facebook_email_domains[], facebook_enabled:bool, facebook_expire:int, forward:bool, forward_url, google_client_id, google_client_secret, google_email_domains[], google_enabled:bool, google_expire:int, gupshup_password, gupshup_userid, microsoft_client_id, microsoft_client_secret, microsoft_email_domains[], microsoft_enabled:bool, microsoft_expire:int, passphrase_enabled:bool, passphrase_expire:int, password, predefined_sponsors_enabled:bool, predefined_sponsors_hide_email:bool, privacy:bool, puzzel_password, puzzel_service_id, puzzel_username, smsMessageFormat, sms_enabled:bool, sms_expire:int, sms_provider, smsglobal_api_key, smsglobal_api_secret, smsglobal_sender, sponsor_auto_approve:bool, sponsor_email_domains[], sponsor_enabled:bool, sponsor_expire:int, sponsor_link_validity_duration{}, sponsor_notify_all:bool, sponsor_status_notify:bool, sponsors{}, sso_default_role, sso_forced_role, sso_idp_cert, sso_idp_sign_algo, sso_idp_sso_url, sso_issuer, sso_nameid_format, telstra_client_id, telstra_client_secret, twilio_auth_token, twilio_phone_number, twilio_sid}, portal_allowed_hostnames[], portal_allowed_subnets[], portal_api_secret, …+28}
```

### Sites WxRules

```
GET /sites/{site_id}/wxrules — listSiteWxRules
  q: limit:int, page:int
  → []{action, apply_tags[], blocked_apps[], created_time:num, dst_allow_wxtags[], dst_deny_wxtags[], dst_wxtags[], enabled:bool, for_site:bool, id, modified_time:num, order:int, org_id, site_id, src_wxtags[], template_id}
GET /sites/{site_id}/wxrules/derived — ListSiteWxRulesDerived
  → []{action, apply_tags[], blocked_apps[], created_time:num, dst_allow_wxtags[], dst_deny_wxtags[], dst_wxtags[], enabled:bool, for_site:bool, id, modified_time:num, order:int, org_id, site_id, src_wxtags[], template_id}
GET /sites/{site_id}/wxrules/{wxrule_id} — getSiteWxRule
  → {action, apply_tags[], blocked_apps[], created_time:num, dst_allow_wxtags[], dst_deny_wxtags[], dst_wxtags[], enabled:bool, for_site:bool, id, modified_time:num, order:int, org_id, site_id, src_wxtags[], template_id}
```

### Sites WxTags

```
GET /sites/{site_id}/wxtags — listSiteWxTags
  q: limit:int, page:int
  → []{created_time:num, for_site:bool, gbp_tags[]:int, id, last_ips[], mac, match, modified_time:num, name, op, org_id, resource_mac, services[], site_id, specs[]{port_range, protocol, subnets[]}, subnet, type, values[], vlan_id{}}
GET /sites/{site_id}/wxtags/apps — getSiteApplicationList
  → []{group, key, name}
GET /sites/{site_id}/wxtags/{wxtag_id} — getSiteWxTag
  → {created_time:num, for_site:bool, gbp_tags[]:int, id, last_ips[], mac, match, modified_time:num, name, op, org_id, resource_mac, services[], site_id, specs[]{port_range, protocol, subnets[]}, subnet, type, values[], vlan_id{}}
```

### Sites WxTunnels

```
GET /sites/{site_id}/wxtunnels — listSiteWxTunnels
  q: limit:int, page:int
  → []{created_time:num, dmvpn{enabled:bool, holding_time:int, host_routes[]}, for_mgmt:bool, for_site:bool, hello_interval:int, hello_retries:int, hostname, id, ipsec{enabled:bool, psk}, is_static:bool, modified_time:num, mtu:int, name, org_id, peers[], router_id, secret, sessions[]{ap_as_session_id, comment, enable_cookie:bool, ethertype, local_session_id:int, pseudo_802.1ad_enabled:bool, remote_id, remote_session_id:int, use_ap_as_session_ids:bool}, site_id, udp_port:int, use_udp:bool}
GET /sites/{site_id}/wxtunnels/{wxtunnel_id} — getSiteWxTunnel
  → {created_time:num, dmvpn{enabled:bool, holding_time:int, host_routes[]}, for_mgmt:bool, for_site:bool, hello_interval:int, hello_retries:int, hostname, id, ipsec{enabled:bool, psk}, is_static:bool, modified_time:num, mtu:int, name, org_id, peers[], router_id, secret, sessions[]{ap_as_session_id, comment, enable_cookie:bool, ethertype, local_session_id:int, pseudo_802.1ad_enabled:bool, remote_id, remote_session_id:int, use_ap_as_session_ids:bool}, site_id, udp_port:int, use_udp:bool}
```

### Sites Zone Policies

```
GET /sites/{site_id}/zonepolicies/derived — listSiteZonePoliciesDerived
  q: resolve:bool
  → []{action, created_time:num, from_zones[], id, modified_time:num, name, org_id, services[], tenants[], to_zones[]}
```

### Sites Zones

```
GET /sites/{site_id}/zones — listSiteZones
  q: limit:int, page:int
  → []{created_time:num, for_site:bool, id, map_id, modified_time:num, name, org_id, site_id, vertices[]{x:num, y:num}}
GET /sites/{site_id}/zones/{zone_id} — getSiteZone
  → {created_time:num, for_site:bool, id, map_id, modified_time:num, name, org_id, site_id, vertices[]{x:num, y:num}}
GET /sites/{site_id}/{zone_type}/count — countSiteZoneSessions
  q: distinct=scope|scope_id|user|user_type, user_type=asset|client|sdkclient, scope_id, start, end, duration, limit:int
  → {distinct, end:int, limit:int, results[]{count:int}, start:int, total:int}
GET /sites/{site_id}/{zone_type}/visits/search — searchSiteZoneSessions
  q: user_type=asset|client|sdkclient, scope_id, limit:int, start, end, duration, sort, search_after
  → {end:num, limit:int, next, results[]{enter:int, scope, timestamp:num, user}, start:num, total:int}
```

### Utilities Common

```
GET /sites/{site_id}/devices/{device_id}/config_cmd — getSiteDeviceConfigCmd
  q: sort:bool
  → {cli[]}
```

### Utilities LAN

```
GET /sites/{site_id}/devices/{device_id}/flows/search — searchSiteDeviceFlows
  q: start, end, limit:int, sort, src_ip, dst_ip, src_port, dst_port, protocol, state, direction, search_after
  → {end:int, limit:int, results[]{device_mac, direction, dst_ip, dst_port:int, duration:int, end_time:int, flow_id:int, org_id, protocol, sampling_percentage:num, site_id, src_ip, src_port:int, start_time:int, state, timestamp:int, total_bytes:int, total_pkts:int}, search_after, start:int, total:int}
GET /sites/{site_id}/flows/search — searchSiteFlows
  q: start, end, limit:int, sort, device_mac, src_ip, dst_ip, src_port, dst_port, protocol, state, direction, search_after
  → {end:int, limit:int, results[]{device_mac, direction, dst_ip, dst_port:int, duration:int, end_time:int, flow_id:int, org_id, protocol, sampling_percentage:num, site_id, src_ip, src_port:int, start_time:int, state, timestamp:int, total_bytes:int, total_pkts:int}, search_after, start:int, total:int}
```

### Utilities PCAPs

```
GET /orgs/{org_id}/pcaps — listOrgPacketCaptures
  q: start, end, duration, limit:int, page:int
  → {end:int, limit:int, next, results[]{ap_macs[], aps[], duration:num, format, id, last_seen:num, max_num_packets:num, mxedges[], org_id, pcap_aps{*:{band, bandwidth, channel:int, tcpdump_expression}}, pcap_url, site_id, termination_reason, timestamp:num, type, url}, start:int, total:int}
GET /orgs/{org_id}/pcaps/capture — getOrgCapturingStatus
  → {ap_mac, aps[], client_mac, duration:int, enabled:bool, expiry:num, failed[], format, gateways[], id, includes_mcast:bool, invalid_mxedges{}, max_num_packets:int, max_pkt_len:int, mxedge_count:int, mxedges{*:{interfaces{*:{tcpdump_expression}}}}, num_packets:int, ok[], org_id, pcap_aps{*:{band:int, bandwidth:int, channel:int, tcpdump_expression}}, radiotap_tcpdump_expression, raw:bool, scan_tcpdump_expression, site_id, ssid, started_time:int, switches[], tcpdump_expression, timestamp:num, type, tzsp_host, tzsp_port:int, wired_tcpdump_expression, wireless_tcpdump_expression}
GET /sites/{site_id}/flow_capture — getSiteFlowCaptureStatus
  → {capture_filter{dst_ip, dst_port:int, protocol, src_ip, src_port:int}, duration:int, enabled:bool, expiry:int, id, invalid_switches{}, org_id, site_id, switch_count:int, timestamp:int}
GET /sites/{site_id}/pcaps — listSitePacketCaptures
  q: client_mac, start, end, duration, limit:int, page:int
  → {end:int, limit:int, next, results[]{ap_macs[], aps[], duration:num, format, id, last_seen:num, max_num_packets:num, mxedges[], org_id, pcap_aps{*:{band, bandwidth, channel:int, tcpdump_expression}}, pcap_url, site_id, termination_reason, timestamp:num, type, url}, start:int, total:int}
GET /sites/{site_id}/pcaps/capture — getSiteCapturingStatus
  → {ap_mac, aps[], client_mac, duration:int, enabled:bool, expiry:num, failed[], format, gateways[], id, includes_mcast:bool, invalid_mxedges{}, max_num_packets:int, max_pkt_len:int, mxedge_count:int, mxedges{*:{interfaces{*:{tcpdump_expression}}}}, num_packets:int, ok[], org_id, pcap_aps{*:{band:int, bandwidth:int, channel:int, tcpdump_expression}}, radiotap_tcpdump_expression, raw:bool, scan_tcpdump_expression, site_id, ssid, started_time:int, switches[], tcpdump_expression, timestamp:num, type, tzsp_host, tzsp_port:int, wired_tcpdump_expression, wireless_tcpdump_expression}
```

### Utilities Upgrade

```
GET /orgs/{org_id}/devices/upgrade — listOrgDeviceUpgrades
  → []{id, site_upgrades[]{site_id, upgrade_id}}
GET /orgs/{org_id}/devices/upgrade/{upgrade_id} — getOrgDeviceUpgrade
  → {enable_p2p:bool, force:bool, id, strategy, target_version, upgrades[]{site_id, upgrade{id, start_time:int, status, targets{…}}}}
GET /orgs/{org_id}/devices/versions — listOrgAvailableDeviceVersions
  q: type=ap|gateway|switch, model
  → []{model, tag, version}
GET /orgs/{org_id}/mxedges/upgrade — listOrgMxEdgeUpgrades
  → []{channel, counts{failed:int, queued:int, success:int, upgrading:int}, id, status, strategy, versions{}}
GET /orgs/{org_id}/mxedges/upgrade/{upgrade_id} — getOrgMxEdgeUpgrade
  → {channel, counts{failed:int, queued:int, success:int, upgrading:int}, id, status, strategy, versions{}}
GET /orgs/{org_id}/ssr/upgrade — listOrgSsrUpgrades
  → []{channel, counts{failed:int, queued:int, success:int, upgrading:int}, device_type, force:bool, id, status, strategy, versions{*:str}}
GET /orgs/{org_id}/ssr/upgrade/{upgrade_id}/cancel — getOrgSsrUpgrade
  → {channel, device_type, force:bool, id, status, strategy, targets{failed[], queued[], success[], upgrading[]}, versions{}}
GET /orgs/{org_id}/ssr/versions — listOrgAvailableSsrVersions
  q: channel=alpha|beta|stable, mac
  → []{default:bool, package, tags[], version}
GET /sites/{site_id}/devices/upgrade — listSiteDeviceUpgrades
  q: status=cancelled|completed|created|downloaded|downloading|failed|queued|upgrading
  → []{counts{download_requested:int, downloaded:int, failed:int, reboot_in_progress:int, rebooted:int, scheduled:int, skipped:int, total:int, upgraded:int}, current_phase:int, enable_p2p:bool, force:bool, id, max_failure_percentage:int, max_failures[]:int, reboot_at:int, start_time:int, status, strategy, target_version, upgrade_plan{}}
GET /sites/{site_id}/devices/upgrade/{upgrade_id} — getSiteDeviceUpgrade
  → {canary_phases[]:int, current_phase:int, enable_p2p:bool, force:bool, id, max_failure_percentage:int, max_failures[]:int, p2p_cluster_size:int, p2p_parallelism:int, reboot_at:int, start_time:int, status, strategy, target_version, targets{download_requested[], downloaded[], downloading[], failed[], reboot_in_progress[], rebooted[], scheduled[], skipped[], total:int, upgraded[]}, upgrade_plan{*:array}}
GET /sites/{site_id}/devices/versions — listSiteAvailableDeviceVersions
  q: type=ap|gateway|router|switch, family, model
  → []{model, tag, version}
GET /sites/{site_id}/mxedges/upgrade — listSiteMxEdgeUpgrades
  → []{channel, counts{failed:int, queued:int, success:int, upgrading:int}, id, status, strategy, versions{}}
GET /sites/{site_id}/mxedges/upgrade/{upgrade_id} — getSiteMxEdgeUpgrade
  → {channel, counts{failed:int, queued:int, success:int, upgrading:int}, id, status, strategy, versions{}}
GET /sites/{site_id}/ssr/upgrade/{upgrade_id} — getSiteSsrUpgrade
  → {channel, device_type, force:bool, id, status, strategy, targets{failed[], queued[], success[], upgrading[]}, versions{}}
```

<!-- MIST-API:END -->

--- PASTE YOUR SCRIPT BELOW THIS LINE ---
(Or, instead of a script, describe the tool you want: what it should find, for which sites, and what
the rows should show.)

