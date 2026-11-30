#!/usr/bin/env node
// Generates the static mockup pages in this folder: node docs/design/ui-sweep/build.mjs
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

const icon = (body, size = 16) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

const icons = {
  accounts: icon(
    '<rect x="2.5" y="3" width="7" height="10" rx="1"/><path d="M6 3.5V2.8A1 1 0 0 1 7 1.8h5.2a1 1 0 0 1 1 1V11a1 1 0 0 1-1 1H9.5"/>'
  ),
  sites: icon('<rect x="2.5" y="3" width="11" height="8.5" rx="1"/><path d="M2.5 6h11"/>'),
  people: icon(
    '<circle cx="6" cy="5.5" r="1.75"/><circle cx="10.5" cy="6" r="1.4"/><path d="M2.8 12.2c.5-1.8 1.8-2.7 3.2-2.7s2.7.9 3.2 2.7M9.2 9.6c.8-.3 1.6-.2 2.3.3.8.6 1.2 1.4 1.4 2.3"/>'
  ),
  skills: icon(
    '<path d="M4 2.5h5.5L13 6v7.5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1Z"/><path d="M9.5 2.5V6H13"/><path d="M5.5 9h5M5.5 11.5h3.5"/>'
  ),
  usage: icon('<path d="M3 12.5 6.2 8l2.2 2.2L13 4.5"/>'),
  settings: icon(
    '<circle cx="8" cy="8" r="2"/><path d="M8 2.5v1.5M8 12v1.5M2.5 8H4M12 8h1.5M4.1 4.1l1.1 1.1M10.8 10.8l1.1 1.1M11.9 4.1 10.8 5.2M5.2 10.8l-1.1 1.1"/>'
  ),
  platform: icon(
    '<path d="M3.5 13.5V5.5L8 2.5l4.5 3v8"/><path d="M6 13.5v-3h4v3"/><path d="M6.5 7h.5M9 7h.5M6.5 9h.5M9 9h.5"/>'
  ),
  plus: icon('<path d="M8 3.5v9M3.5 8h9"/>'),
  chevrons: icon('<path d="M5 6.5 8 3.5l3 3M5 9.5l3 3 3-3"/>'),
  check: icon('<path d="M4 8.5 6.5 11 12 5"/>'),
  signout: icon('<path d="M6.5 3.5h-3v9h3M10 5.5 12.5 8 10 10.5M12.5 8h-6"/>')
};

const accountNav = [
  ["sites", "All sites"],
  ["people", "People"],
  ["skills", "Skills"],
  ["usage", "Usage"]
];
const adminNav = [
  ["accounts", "Accounts"],
  ["sites", "Sites"],
  ["people", "People"],
  ["usage", "Usage"],
  ["settings", "Settings"]
];

// Made-up data. `canCreate` mirrors the site.manage permission: only those accounts get a New site row.
const accounts = [
  {
    name: "Acme Events",
    canCreate: true,
    sites: [
      ["Spring Expo", "Live", "spring-expo.example.com"],
      ["Partner Portal", "Live", "partners.example.com"],
      ["Archive 2024", "Draft", "archive-2024.example.com"]
    ]
  },
  {
    name: "Harbor Example Co",
    canCreate: false,
    sites: [
      ["Harbor Journal", "Live", "journal.example.org"],
      ["Dockside Notes", "Live", "dockside.example.org"]
    ]
  },
  { name: "North Studio", canCreate: true, sites: [["Studio Portfolio", "Live", "north.example.com"]] },
  { name: "Parks", canCreate: true, sites: [] }
];

function switcher(currentAccount) {
  const groups = accounts
    .map((account, index) => {
      const here = account.name === currentAccount;
      const rows = account.sites
        .map(
          ([name, status]) =>
            `<li><a class="sw-row" href="#site-${index}"><span class="sw-dot ${status === "Live" ? "sw-live" : ""}" aria-hidden="true"></span><span class="sw-name">${name}</span><span class="sw-status">${status}</span></a></li>`
        )
        .join("");
      const create = account.canCreate
        ? `<li><a class="sw-row sw-new" href="#new-site-${index}">${icons.plus}<span class="sw-name">New site</span></a></li>`
        : "";
      return `<section class="sw-group" aria-labelledby="sw-g${index}">
            <h3 class="sw-account" id="sw-g${index}">${account.name}</h3>
            <ul>
              <li><a class="sw-row sw-all" href="#all-${index}"${here ? ' aria-current="page"' : ""}>${icons.sites}<span class="sw-name">All sites</span><span class="sw-status">${account.sites.length}</span></a></li>
              ${rows}${create}
            </ul>
          </section>`;
    })
    .join("");
  return `<div class="switcher">
        <button class="switcher-btn" type="button" aria-haspopup="true" aria-expanded="false" aria-controls="switcher-panel">
          <span class="switcher-text"><span class="switcher-account">${currentAccount}</span><span class="switcher-site">All sites</span></span>
          ${icons.chevrons}
        </button>
        <div class="switcher-panel" id="switcher-panel" role="dialog" aria-label="Switch account or site" hidden>
          <div class="switcher-search"><input class="input" type="search" placeholder="Find an account or site" aria-label="Find an account or site"></div>
          <div class="switcher-groups">${groups}
          </div>
        </div>
      </div>`;
}

function sidebar(spec) {
  const adminContext = spec.context === "admin";
  const links = (adminContext ? adminNav : accountNav)
    .map(
      ([key, label]) =>
        `<a href="#${key}"${key === spec.nav ? ' aria-current="page"' : ""}>${icons[key]}<span>${label}</span></a>`
    )
    .join("");
  const context = adminContext
    ? `<div class="context">
        <p class="context-title">Platform admin</p>
        <a class="context-back" href="#sites-home">Back to sites</a>
      </div>`
    : switcher(spec.account);
  const adminLink = adminContext
    ? ""
    : `<hr class="nav-sep"><a href="#platform">${icons.platform}<span>Platform admin</span></a>`;
  return `<aside class="sidebar">
      <div class="brand">
        <a class="brand-link" href="#home" aria-label="Acme Outdoors, home"><img class="brand-logo" src="assets/logo-wide.svg" alt="Acme Outdoors"></a>
      </div>
      ${context}
      <nav class="nav" aria-label="${adminContext ? "Platform admin" : spec.account}">${links}${adminLink}</nav>
      <div class="sidebar-foot">
        <a class="user" href="#profile" aria-label="Dana Rivera, open your profile">
          <span class="avatar" aria-hidden="true">DR</span>
          <span class="user-text"><span class="user-name">Dana Rivera</span><span class="user-sub">dana@example.com</span></span>
        </a>
        <button class="signout" type="button">${icons.signout}<span>Sign out</span></button>
      </div>
    </aside>`;
}

function header(title, description, action) {
  return `<header class="page-header">
        <div><h1>${title}</h1><p>${description}</p></div>
        <div class="page-actions">${action}</div>
      </header>`;
}

const newSite = `<button class="btn btn-primary" type="button">${icons.plus}New site</button>`;

function tablePage() {
  const account = accounts[0];
  const rows = account.sites
    .map(
      ([name, status, host], index) => `
            <tr>
              <td><strong class="row-title">${name}</strong><span class="mono muted">${host}</span></td>
              <td><span class="badge${status === "Live" ? " badge-live" : " badge-outline"}">${status}</span></td>
              <td class="muted">${["Sam Okafor", "Priya Nair", "Dana Rivera"][index]}</td>
              <td class="muted">${["Today", "Yesterday", "Mar 4"][index]}</td>
              <td><a class="table-link" href="#open" aria-label="Open ${name}">Open</a></td>
            </tr>`
    )
    .join("");
  return {
    title: "All sites",
    nav: "sites",
    account: account.name,
    body: `${header("All sites", `Every site in ${account.name}.`, newSite)}
      <div class="table-wrap">
        <div class="toolbar">
          <input class="input" type="search" placeholder="Search sites" aria-label="Search sites">
          <select class="select" aria-label="Filter by status"><option>All statuses</option></select>
        </div>
        <div class="table-scroll"><table>
          <thead><tr><th>Site</th><th>Status</th><th>Owner</th><th>Last published</th><th><span class="sr-only">Actions</span></th></tr></thead>
          <tbody>${rows}
          </tbody>
        </table></div>
      </div>`
  };
}

const installFields = `
            <div class="field"><label for="install-name">Install name</label><input class="input" id="install-name" value="Acme Outdoors"><p class="hint">Shown in the browser tab and in emails.</p></div>
            <div class="field"><label for="support">Support email</label><input class="input" id="support" value="support@example.com"></div>
            <div class="field span-2"><label for="tz">Default time zone</label><select class="select" id="tz"><option>America/New_York</option></select></div>`;

const brandingFields = `
            <div class="field span-2"><span class="label">Logo</span>
              <div class="logo-field"><div class="logo-preview"><img src="assets/logo-wide.svg" alt=""></div><button class="btn btn-outline btn-sm" type="button">Replace logo</button></div>
              <p class="hint">SVG or PNG. Wide wordmarks and square marks are both fine; it is never cropped.</p></div>
            <div class="field span-2"><label for="primary">Primary color</label>
              <div class="color-field"><span class="swatch" aria-hidden="true"></span><input class="input" id="primary" data-primary-value value="#3a3f8f"></div>
              <p class="hint">Optional. Buttons and links adjust automatically to stay readable (WCAG AA).</p></div>`;

const signInFields = `
            <label class="check span-2"><input type="checkbox" checked><span><strong>Email and password</strong><span>People can sign in with an email address and a password.</span></span></label>
            <label class="check span-2"><input type="checkbox"><span><strong>Require verified email</strong><span>People confirm their address before they can sign in.</span></span></label>`;

function section(title, desc, fields) {
  return `
        <section class="settings-section">
          <div class="settings-intro"><h2>${title}</h2><p>${desc}</p></div>
          <div class="settings-body">${fields}
          </div>
        </section>`;
}

function settingsPage(option) {
  const sections = [
    section("Install", "Basics that appear across the product.", installFields),
    section("Branding", "Your logo is the main brand element. Core adds no identity of its own.", brandingFields),
    section("Sign-in", "How people get in.", signInFields)
  ].join("");
  const tabs =
    option === "b"
      ? `<nav class="tabs" aria-label="Settings sections"><a href="#general" aria-current="page">General</a><a href="#email">Email</a><a href="#importers">Importers</a><a href="#editor">Editor</a></nav>`
      : "";
  const wrapped = option === "b" ? `<div class="settings-card">${sections}</div>` : sections;
  return {
    title: "Settings",
    nav: "settings",
    context: "admin",
    body: `${header("Settings", "Defaults that apply across the whole install.", '<button class="btn btn-primary" type="button">Save changes</button>')}
      ${tabs}${wrapped}`
  };
}

function emptyPage() {
  const account = accounts[3];
  return {
    title: "All sites",
    nav: "sites",
    account: account.name,
    body: `${header("All sites", `Every site in ${account.name}.`, newSite)}
      <div class="empty">
        <h2>No sites yet</h2>
        <p>Use New site to create one, or import an existing site. It will show up here with its status and address.</p>
        <div class="empty-actions"><button class="btn btn-outline" type="button">Import a site</button></div>
      </div>`
  };
}

const kinds = {
  table: tablePage,
  settings: (option) => settingsPage(option),
  empty: emptyPage,
  switcher: () => ({ ...tablePage(), open: true })
};

function page(option, kind) {
  const spec = kinds[kind](option);
  return `<!doctype html>
<html lang="en" data-option="${option}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${spec.title} · Option ${option.toUpperCase()} · UI sweep mockup</title>
  <link rel="stylesheet" href="ui-sweep.css">
</head>
<body${spec.open ? ' data-switcher="open"' : ""}>
  <a class="skip" href="#content">Skip to content</a>
  <div class="shell">
    ${sidebar(spec)}
    <main class="main" id="content">
      <div class="page">
      ${spec.body}
      </div>
    </main>
  </div>
  <script src="brand.js"></script>
</body>
</html>
`;
}

const options = {
  a: "Contained",
  b: "Fluid panels",
  c: "Focused column"
};
for (const option of Object.keys(options)) {
  for (const kind of Object.keys(kinds)) {
    writeFileSync(join(here, `option-${option}-${kind}.html`), page(option, kind));
  }
}

const links = Object.entries(options)
  .map(
    ([option, label]) => `
    <h2>Option ${option.toUpperCase()}: ${label}</h2>
    <ul>
      ${Object.keys(kinds)
        .map((kind) => {
          const file = `option-${option}-${kind}.html`;
          return `<li>${kind}: <a href="${file}">default</a> · <a href="${file}?logo=square">square logo</a> · <a href="${file}?logo=none">no logo</a> · <a href="${file}?primary=%230f766e&focus">custom color</a></li>`;
        })
        .join("\n      ")}
    </ul>`
  )
  .join("");
writeFileSync(
  join(here, "index.html"),
  `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>UI sweep mockups</title>
<style>body{font:15px/1.6 system-ui,sans-serif;max-width:720px;margin:48px auto;padding:0 24px}h1{font-size:28px}h2{margin-top:32px;font-size:19px}</style></head>
<body><h1>UI sweep mockups</h1><p>Static pages for owner review. Query options: <code>?logo=wide|square|none</code>, <code>?primary=%23rrggbb</code>. The <code>switcher</code> pages show the account and site switcher open; the switcher button toggles it on every page.</p>${links}</body></html>
`
);
