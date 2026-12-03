# Mist Provision Box

**A workbench for Juniper Mist and SSR workflows that you can extend yourself.**
Mist Provision Box is a Chrome/Edge extension that turns Mist API work into one-click tools: pick
an org, pick a site, run the tool, and get the answer on screen and as an Excel workbook. It ships
with 23 built-in tools for reports, troubleshooting, switch-port clean-up and firmware upgrades, and
they are only the starting point.

**Create your own.** A tool is one JavaScript file. The extension supplies everything around it:
the menu card, credentials, site picker, settings form, progress, preview and Excel output.
Describe the workflow you want (or paste a script you already have) to any AI assistant along with
the built-in prompt, install the file it gives you, and it appears in the menu. The prompt carries
Mist's whole read-only API (every GET endpoint, with its parameters and reply fields) so the AI
uses real endpoints and field names instead of guessing. [How to create a tool](#create-your-own-tools).

**No Python or backend dependencies.** Everything runs in your browser and talks straight to the
Mist API: there is no server to host and nothing to install beyond the extension.

<p align="center">
  <a href="https://github.com/InterconnectedSystems/mist-provision-box-public/releases/latest/download/mist-provision-box.zip"><img src=".github/download-button.svg" alt="Download mist-provision-box.zip (latest release)" width="440"></a>
</p>

## Install in four steps

Chrome or Edge, on Windows, macOS or Linux. It installs alongside the read-only Mist Toolbox.

1. **Download** [`mist-provision-box.zip`](https://github.com/InterconnectedSystems/mist-provision-box-public/releases/latest/download/mist-provision-box.zip) with the button above (always the latest
   release) and unzip it somewhere permanent: the browser runs the extension from that folder.
2. Open `chrome://extensions` (or `edge://extensions`) and turn on **Developer mode**.
3. Click **Load unpacked** and select the unzipped **`mist-provision-box`** folder.
4. Pin the icon, click it, choose your Mist region, paste an API token (a read-only Observer token
   is recommended) and click **Validate token**.

**Updating:** replace the files in your `mist-provision-box` folder with the new ones and press the
reload arrow on the extension's card (copy any tools you added from `tools/` first). Other ways to
get it (the [Releases page](https://github.com/InterconnectedSystems/mist-provision-box-public/releases/latest), `gh release download -R InterconnectedSystems/mist-provision-box-public -p mist-provision-box.zip`),
updating and troubleshooting: **[INSTALL.md](INSTALL.md)**.

> [!WARNING]
> **Use at your own risk.** Mist Provision Box includes tools that **make changes** to your Juniper
> Mist organization (firmware upgrades, banned and approved client lists, WLAN settings, disabling
> switch ports), and it
> lets you install your own tools and tools written by others or by an AI assistant.
> **InterconnectedSystems is not responsible for any misuse of this software, including malicious
> or unauthorized use of any tool, built in or added**, or for any outage, data loss or other
> damage that follows from running a tool. Read a tool before you install it, run it only against
> organizations you are authorized to change, and use a read-only (Observer) token unless you mean
> to make changes. The software is provided "as is", without warranty of any kind, under the
> [MIT License](LICENSE).

## About

**Read-only reporting by default, and tools that make changes when you need them.** Mist Provision
Box is the write-enabled edition of Mist Toolbox. The built-in tools only read, except
**Switch Site Upgrade** and **AP Site Upgrade**, which schedule firmware upgrades, and
**SSID Banned / Approved Clients**, which sets Mist's client lists, and **Disable Down Switch
Ports**, which sets unused switch ports to the disabled profile. A tool that makes changes,
built in or added by you, is labelled **Makes changes**, warned about when you install it, and
asks for confirmation before it runs.

**[Install guide](INSTALL.md)** · **[Add your own tools](ADDING_TOOLS.md)** · [All releases](https://github.com/InterconnectedSystems/mist-provision-box-public/releases/latest) · [Extension README](mist-toolbox/README.md)

![The tool menu](mist-toolbox/docs/screenshots/02-home.png)

## What you can do with it

### Wireless
- **Find every SSID that actually applies at each site**, including ones pushed down from org
  WLAN templates, with auth type, VLAN, bands and which template it came from. *(SSID Report)*
- **Export every connected Wi-Fi client**: hostname, user, MAC, IP, SSID, band, 802.11
  standard, RSSI/SNR, last seen and guest-portal details, one site or the whole org.
  *(Wi-Fi Clients Export)*
- **Root-cause why one client keeps disconnecting**: RF and SNR, 802.11 reason codes, DHCP
  after roam, RRM channel changes, DFS radar on the AP it was on, and Teams/Zoom call quality,
  correlated into a verdict. *(Disconnect Console)*
- **Inspect one client's radio link**: RSSI, SNR and noise floor graded against design
  thresholds, PHY rate against what the link could do, retries, channel load and non-Wi-Fi
  interference, overlapping AP radios, Wi-Fi generation and roaming, as a colour-coded
  dashboard. *(Client Wi-Fi PHY Inspector)*
- **Schedule AP firmware upgrades**: tick any number of sites, see the AP models there with
  their current versions, and pick the target version from the list Mist offers for every model
  you tick. Roll it out all at once, one AP at a time, in canary phases, or in radio-aware RRM
  batches that keep neighbouring APs apart, with a failure limit. Preview every AP, including
  the ones Mist will skip because they are already on that version or newer (or force them).
  Keeps a log of every AP upgrade in the org with its upgrade ID, shows an upgrade's status per
  AP (both exported to Excel) and cancels one. Makes changes, so nothing is sent until you
  preview, schedule and confirm. *(AP Site Upgrade)*
- **Ban or approve the clients on one SSID**: get the live clients on an SSID at one site or
  across the org, pick them by device family, manufacturer, model, OS, MAC type, band, VLAN and
  more, review and exclude them one by one, then push their MACs to the Mist banned or approved
  client list for the site or org, and turn on banned-client blocking for the WLAN. Shows what
  is on the lists now. Makes changes, so every request is previewed and confirmed first, and a
  token that cannot make changes sends nothing. *(SSID Banned / Approved Clients)*

### Switching
- **Audit switch software**: every switch's model, serial, firmware, status, IP, uptime and
  per-member versions for Virtual Chassis. *(Switch Software Report)*
- **Inventory every switch port**: 41 columns of live status, speed, VLAN, PoE draw, LLDP
  neighbour and STP, merged with the configured port profile and attributed to the right VC
  member. *(Switch Port Inventory)*
- **Analyze a flow path end to end, live**: put the hops a flow crosses in order, across
  sites: switch ports, WAN edge ports (SRX and SSR), the overlay peer path or WAN tunnel
  between WAN edges, and the far WAN edge. **Find next hop** follows the LLDP neighbour or a
  WAN port's peer paths for you. Switch and SRX ports show their `show interfaces extensive`
  counters, read straight from the device CLI every few seconds (errors and drops, CRC/align,
  FIFO, MTU errors, runts, per-queue drops, live bps, MTU); SSR ports come from Mist's stats.
  WAN ports add loss, latency, jitter and the ISP; peer paths show up/active, loss, latency,
  jitter, MOS and path MTU; each WAN edge shows CPU, memory, sessions, FIB/flow tables, HA and
  config state, plus Mist's 24 h WAN SLEs on demand. A verdict at the top names the hop to look
  at first: errors that grew, packets lost between two hops, speed/duplex/MTU mismatches, WAN
  loss or latency over threshold, a path down, a table filling up. Save a flow to a file and
  load it later. Read-only: it runs only `show` commands, through Mist's remote shell. The live
  CLI needs an admin-level token; anyone else gets Mist's port stats (total errors, about once
  a minute). *(Flow Path Analyzer)*
- **Back up switch configurations**: one `.txt` per switch, or a `.zip` with a folder per site
  and an index. *(Switch Config Export)*
- **Map your IP space**: every IRB/VLAN interface address with subnet, mask, broadcast and
  usable range, with duplicate and overlapping networks flagged across sites.
  *(IP Blocks / IRB Report)*
- **Check power supply redundancy**: every switch's PSUs, per Virtual Chassis member, with
  failed supplies, switches running on a single supply, and VC members that stop reporting
  flagged. *(Switch PSU Status)*
- **Compare additional CLI**: every "additional CLI commands" block at template, switch-rule,
  site and device level, side by side, with a de-duplicated list of commands. *(Switch Additional CLI)*
- **Schedule switch firmware upgrades**: tick any number of sites, see the switch models there
  with their current versions, and pick each model's target version from the list Mist offers.
  Preview every switch that would be upgraded, then schedule it with a serial or big-bang
  reboot. Keeps a log of every switch upgrade in the org (pending, in progress and finished)
  with its upgrade ID, shows an upgrade's status (both exported to Excel) and cancels one.
  Makes changes, so nothing is sent until you preview, schedule and confirm.
  *(Switch Site Upgrade)*
- **Rate how busy the switching fabric is, and why**: two snapshots a few minutes apart plus
  Mist's event history, scored on ten dimensions (MAC table scale, MAC moves and churn, STP
  topology changes, wireless roaming, routing scale and churn, broadcast/multicast, throughput,
  control plane, port flaps). Each site and switch gets a level (Quiet to Under stress), a 0–100
  load index and a load profile, plus findings with recommended actions, an `.xlsx` and a PDF
  report. Read-only: it changes nothing. *(Switch Fabric Load)*

> [!IMPORTANT]
> **Switch Fabric Load needs an admin-level (write-capable) API token for its full measurement.**
> The tool itself is read-only and never changes anything, but Mist opens the switch shell, which
> the tool uses for its CLI readings (MAC moves, STP changes, route churn), **only for admin-level
> tokens**. With a read-only (Observer) token it says so up front and measures from Mist's REST
> stats alone. The same applies to the live CLI in Flow Path Analyzer, Disable Down Switch Ports
> and Client Flow Explorer's SRX sessions.

- **Find devices by vendor OUI**: enter one or more OUIs (or whole MACs) and get every wired
  device with that prefix, at one site or the whole org: the switch and port it is on, the port's
  description, profile and what the profile sets, PoE state and draw, the LLDP neighbour and the
  STP state. *(OUI Device Finder)*
- **Disable the switch ports nobody uses**: pick sites (never the whole org), then the
  connected switches and virtual chassis there. A pre-change inventory reads every port from the
  switch itself (`show chassis hardware`, `show interfaces terse`), including unconfigured ports
  and empty SFP cages, with learned MACs from Mist. Every down port is ticked for review; LAG
  members, EVPN fabric links and routed ports are never offered. It then sets the chosen ports to
  the `disabled` profile in each switch's port config (splitting any range entry so nothing else
  changes), runs a post-change inventory and saves the pre, post and diff workbooks.
  **Makes changes**: it needs a token that can make changes, and nothing is sent until you
  review the list and press *Disable*. *(Disable Down Switch Ports)*
- **Find spanning-tree blocks, loops and DDoS violations**: over the past 1–7 days, every port
  that went into STP blocking and why (BPDU guard, loop protect, root protect, alternate/backup),
  every Mist loop event (port loop detected, EVPN fabric loop, duplicate MAC) and every DDoS
  protection violation, with cleared ones marked. In an EVPN fabric any alternate port is
  flagged red: it means a customer's STP switch is plugged into an access port.
  *(STP, Loop & DDoS Events)*
- **Catalogue every wired 802.1X supplicant**: by switch, port and VLAN, with identity, auth
  method and state, and (with Mist Access Assurance) EAP type, certificate CN and NAC rule.
  Failed attempts are red, ports with more than one supplicant are flagged, and MAB clients can
  be added. *(Wired 802.1X Supplicants)*

### Applications and clients
- **See a site's applications and who uses them**: every application the APs and the SSR or
  SRX WAN edge saw, by category, with bytes each way and Mist's application health. Pick one to
  list its client MACs and its live SRX sessions; click a MAC to open that client's flows, link
  health, events, Teams/Zoom calls and essential services (DNS, DHCP, NTP…) in a pop-out.
  Read-only; the SRX sessions need an admin-level token. *(Client Flow Explorer)*

### Routing
- **See every BGP session and WAN peer path at once**: switch BGP (EVPN overlay and underlay),
  WAN-edge BGP on SSR and SRX, and every SSR peer path and SRX IPsec path with latency, jitter,
  loss and MOS, for one site or the whole org in a single org-wide pass. Down, degraded and
  recently re-established sessions are listed first, on a colour board you can open full
  screen. *(BGP Sessions)*

### Operations
- **See what's alarming**: every alarm over the past day or week, by site and by type, with
  severity, affected devices and acknowledgement status. *(Site Alarms)*
- **Prove a change window was clean** on Juniper SSR: snapshot BGP, OSPF, interfaces,
  adjacencies, node status, sessions and alarms on every router before a change, then again
  after. The output is laid out like the CLI and every changed field is highlighted. Opens in
  its own tab. *(SSR Pre/Post Check)*

### Making changes
- **Provision with your own tools**: a tool you add can send changes to Mist (POST, PUT, PATCH or
  DELETE) through the toolbox, for example to set up sites or settings in bulk. The example
  *Site Notes* tool shows the safe pattern: a dry run first, a preview of every change, then
  apply, with a sheet recording what changed.
- **Know what your token can do**: once validated, a badge by the Organization picker shows the
  token's permission in that org (*Read-only token (Observer)*, *Can make changes (Network
  Admin)*, *Full admin (Super User)*…), and it updates when you switch org.

### Every report
- **One site or the whole org**: tick *All sites in the org*, or pick a site.
- **Excel output**: header styling, frozen header row, filters and sized columns,
  timestamped filenames, saved to your downloads.
- **Read-only by default**: every built-in tool only reads except Switch Site Upgrade, AP Site
  Upgrade, SSID Banned / Approved Clients and Disable Down Switch Ports, and every
  card says **Read-only** or **Makes changes**. A tool that makes changes shows a red banner and asks for confirmation,
  naming the org and your token's permission, before it runs. Best practice is a read-only
  (Observer) token unless you are about to make changes.
- **The token stays on Mist**: it lives in that tab's memory only, is never saved, is never given
  to a tool, and is wiped after 30 idle minutes. The page's security policy lets nothing on it
  reach any host except the Mist regions in the region list. Live CLI sessions to switches and SRX
  (Flow Path Analyzer, Switch Fabric Load, Disable Down Switch Ports, Client Flow Explorer) go to
  the same regions' Mist `api-ws` hosts and run only `show` commands.

## Create your own tools

The tools above are a starting point. A tool is one JavaScript file, and the toolbox provides
everything around it: the menu card, credentials, site picker, settings form, progress, preview
and Excel output. So adding a tool doesn't mean changing the extension.

You don't have to write the file either. The extension carries **its own LLM spec**,
[`TOOL_PROMPT.md`](mist-toolbox/docs/TOOL_PROMPT.md): a ready-made prompt that teaches any AI
assistant the tool format, the helpers, the security rules and two full working examples: a
read-only report (the default) and a tool that makes changes.

To make AI-written tools work the first time, the prompt also carries:

- **The Mist read-only API reference**: every GET endpoint in Mist's OpenAPI spec (546 of them),
  with its query parameters and reply fields, generated from the spec by
  `mist-toolbox/scripts/gen-api-reference.mjs`. The AI is told to use only these.
- **Mist API conventions**: MAC and device id formats, epoch-second times, search vs list
  endpoints, virtual chassis MACs, port_config range keys, the rate limit.
- **Facts verified against live Mist orgs** that the spec gets wrong or leaves out, such as
  filters `stats/apps/count` silently ignores and the admin token the switch CLI needs.
- How to build a graphical tool with its own view, and the shared helpers a tool may import.

A tool file may be up to **4 MB**.

1. **Manage tools → Copy AI prompt**
2. Paste it into Claude, ChatGPT, Copilot or any assistant, then paste your existing
   Python/Node script, or just describe the report you want, below the marked line.
3. Save the reply as a `.js` file, then **Manage tools → Install**. It is checked first,
   written into the extension, and appears in the menu straight away. A tool that makes changes
   gets a strong warning at this step; read it before installing.
4. Remove it any time with the **Remove** button on its card.

![An AI-written tool passes the check](mist-toolbox/docs/screenshots/18-manage-check-passed.png)

![The new tool in the menu, marked added](mist-toolbox/docs/screenshots/20-home-added-tool.png)

The full walkthrough with screenshots is in **[ADDING_TOOLS.md](ADDING_TOOLS.md)**.

## Screenshots

All screenshots use synthetic data ("Demo Org", example.com names, private addresses). They are
generated by `node --experimental-websocket mist-toolbox/scripts/screenshots/capture.mjs`,
which drives the real extension in headless Chromium.

### Flow Path Analyzer

![A flow from an access switch through an SSR and its peer path to the far SSR, hop by hop](mist-toolbox/docs/screenshots/09j-flow-path-live.png)
**Analyze a flow path end to end.** Two switch ports read live from the switch CLI, the SSR's LAN
and WAN ports, the SVR peer path to HQ and HQ's WAN port. The verdict puts hop 2 first: its core
switch port is picking up CRC errors. It also flags a speed mismatch on the link to the SSR, the
SSR's flow table filling up and 1.8 % loss on its WAN port. Each WAN edge shows its health and
its last 24 h of WAN SLEs.

![Switch and WAN edge ports in hop order, and Find next hop offering the SSR's peer path](mist-toolbox/docs/screenshots/09i-flow-path-next-hop.png)

### New in 1.8.0

![Switch Fabric Load results](mist-toolbox/docs/screenshots/09k-fabric-load-results.png)
**Switch Fabric Load.** How busy each site and switch is, and what kind of load: ten dimensions
scored Idle to Severe, a load profile, and findings with recommended actions.

| | |
|---|---|
| ![Switch Fabric Load, switches and the admin-token notice](mist-toolbox/docs/screenshots/09k1-fabric-load-switches.png)<br>**Switch Fabric Load**: the admin-token notice, switches and window | ![Disable Down Switch Ports, review](mist-toolbox/docs/screenshots/09m-disable-down-ports-review.png)<br>**Disable Down Switch Ports** (makes changes): every down port ticked for review |
| ![OUI Device Finder](mist-toolbox/docs/screenshots/09l-oui-device-finder.png)<br>**OUI Device Finder**: devices by vendor OUI, with port, profile and PoE | ![STP, Loop & DDoS Events](mist-toolbox/docs/screenshots/09o-stp-loop-ddos.png)<br>**STP, Loop & DDoS Events**: blocks, loops and violations, worst first |
| ![Wired 802.1X Supplicants](mist-toolbox/docs/screenshots/09p-wired-dot1x.png)<br>**Wired 802.1X Supplicants**: every supplicant by port | ![Client Flow Explorer](mist-toolbox/docs/screenshots/09n-client-flow-explorer.png)<br>**Client Flow Explorer**: a site's applications by category |

### SSID Banned / Approved Clients

![Live clients on one SSID, picked by attribute and reviewed](mist-toolbox/docs/screenshots/09d-ssid-clients-pick.png)
**Pick clients by attribute and review them.** Here the Apple clients on *DemoCorp* at one site.

| | |
|---|---|
| ![Every request listed before anything is sent](mist-toolbox/docs/screenshots/09e-ssid-clients-preview.png)<br>**Push**: every request is listed before anything is sent | ![What is on the lists now](mist-toolbox/docs/screenshots/09f-ssid-clients-current.png)<br>**Current lists**: what is banned or approved in Mist now |

### Reports

| | |
|---|---|
| ![Switch Software Report, one site](mist-toolbox/docs/screenshots/04-switch-report-single-site.png)<br>**Switch Software Report**, one site | ![SSID Report](mist-toolbox/docs/screenshots/03-ssid-report.png)<br>**SSID Report** |
| ![Switch Port Inventory](mist-toolbox/docs/screenshots/09-port-inventory.png)<br>**Switch Port Inventory** | ![Switch Config Export](mist-toolbox/docs/screenshots/05-switch-config-export.png)<br>**Switch Config Export** |
| ![IP Blocks / IRB Report](mist-toolbox/docs/screenshots/08-ip-blocks.png)<br>**IP Blocks / IRB Report** | ![Site Alarms](mist-toolbox/docs/screenshots/06-site-alarms.png)<br>**Site Alarms** |
| ![Wi-Fi Clients Export](mist-toolbox/docs/screenshots/07-wifi-clients.png)<br>**Wi-Fi Clients Export** | ![Disconnect Console](mist-toolbox/docs/screenshots/13-disconnect-console.png)<br>**Disconnect Console** |
| ![Switch PSU Status](mist-toolbox/docs/screenshots/09b-switch-psu-status.png)<br>**Switch PSU Status** | ![Switch Additional CLI](mist-toolbox/docs/screenshots/09c-switch-additional-cli.png)<br>**Switch Additional CLI** |
| ![Client Wi-Fi PHY Inspector](mist-toolbox/docs/screenshots/07b-client-wifi-phy.png)<br>**Client Wi-Fi PHY Inspector** | ![BGP Sessions](mist-toolbox/docs/screenshots/09h-bgp-sessions.png)<br>**BGP Sessions** |
| ![SSR post-check, changes highlighted](mist-toolbox/docs/screenshots/11-ssr-post-highlighted.png)<br>**SSR Pre/Post**: changed fields highlighted | ![SSR pre and post side by side](mist-toolbox/docs/screenshots/12-ssr-side-by-side.png)<br>**SSR Pre/Post**: side by side |

**Switch PSU Status** dashboard filters: every switch including disconnected ones, a typed site
name, and a clicked site bar.

| | |
|---|---|
| ![PSU Status, all switches](mist-toolbox/docs/screenshots/09b2-psu-all-switches.png)<br>**All switches**, disconnected ones dashed | ![PSU Status, site search](mist-toolbox/docs/screenshots/09b3-psu-search-site.png)<br>**Search** for a site |

### Workbooks

Every report tool also saves a styled `.xlsx`: a filled header, frozen top row, filters, coloured
tabs and problem rows highlighted. These are rendered from the actual downloaded files.

| | |
|---|---|
| ![PSU workbook, Switches](mist-toolbox/docs/screenshots/30-xlsx-psu-switches.png)<br>**Switch PSU Status**: Switches | ![PSU workbook, PSUs](mist-toolbox/docs/screenshots/31-xlsx-psu-psus.png)<br>**Switch PSU Status**: PSUs |
| ![BGP workbook, Problems](mist-toolbox/docs/screenshots/32-xlsx-bgp-problems.png)<br>**BGP Sessions**: Problems | ![BGP workbook, Peer paths](mist-toolbox/docs/screenshots/33-xlsx-bgp-paths.png)<br>**BGP Sessions**: Peer paths |
| ![Alarms workbook](mist-toolbox/docs/screenshots/34-xlsx-alarms.png)<br>**Site Alarms**: Alarms | ![Alarms workbook, By Type](mist-toolbox/docs/screenshots/35-xlsx-alarms-by-type.png)<br>**Site Alarms**: By Type |
| ![Port Inventory workbook](mist-toolbox/docs/screenshots/36-xlsx-port-inventory.png)<br>**Switch Port Inventory**: Switch Ports | ![IP Blocks workbook](mist-toolbox/docs/screenshots/37-xlsx-ip-blocks.png)<br>**IP Blocks / IRB Report**: IRB Interfaces |
| ![Additional CLI workbook](mist-toolbox/docs/screenshots/38-xlsx-additional-cli.png)<br>**Switch Additional CLI**: CLI Lines | ![Wi-Fi PHY workbook](mist-toolbox/docs/screenshots/39-xlsx-wifi-phy.png)<br>**Client Wi-Fi PHY Inspector**: Findings |
| ![Wi-Fi Clients workbook](mist-toolbox/docs/screenshots/40-xlsx-wifi-clients.png)<br>**Wi-Fi Clients Export**: WiFi_Clients | ![SSID Report workbook](mist-toolbox/docs/screenshots/41-xlsx-ssid.png)<br>**SSID Report**: SSIDs by Site |
| ![Switch Report workbook](mist-toolbox/docs/screenshots/42-xlsx-switch-report.png)<br>**Switch Software Report**: Switches | ![Flow Path workbook](mist-toolbox/docs/screenshots/43-xlsx-flow-path.png)<br>**Flow Path Analyzer**: Verdict |
| ![Fabric Load workbook](mist-toolbox/docs/screenshots/44-xlsx-fabric-load.png)<br>**Switch Fabric Load**: Switches | ![OUI workbook](mist-toolbox/docs/screenshots/45-xlsx-oui-devices.png)<br>**OUI Device Finder**: Devices |
| ![Disable ports pre-change workbook](mist-toolbox/docs/screenshots/46-xlsx-disable-ports-pre.png)<br>**Disable Down Switch Ports**: PRE_CHANGE inventory, Ports | ![STP workbook](mist-toolbox/docs/screenshots/47-xlsx-stp-findings.png)<br>**STP, Loop & DDoS Events**: Findings |
| ![802.1X workbook](mist-toolbox/docs/screenshots/48-xlsx-dot1x.png)<br>**Wired 802.1X Supplicants**: Supplicants | |

Every screenshot with a caption: [`mist-toolbox/docs/screenshots/`](mist-toolbox/docs/screenshots/README.md).

## What's in this repository

- [`mist-toolbox/`](mist-toolbox/) is the extension (the folder keeps its original name): tools,
  shared libraries, docs and 370 tests (`npm test`).
- The original scripts (`mist_*.py`, `site-wifi-clients.py`, `pre-post-check-gui.py`,
  `mist_switch_report.js`, `site-alarms.js`, `client-wifi-phy.js`, `switch-psu-status.js`,
  `switch-additional-cli.js`, `switch-site-upgrade.py`, `bgp-sessions.js`, `ssid-client-lists.js`)
  are kept for reference and for comparing output. AP Site Upgrade has no original script: it is
  modelled on Switch Site Upgrade.
