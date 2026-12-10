// Shared Hootsuite-style Admin Layout & Helpers
async function adminLogout() {
  await fetch("/api/admin/logout", { method: "POST" });
  location.href = "/admin/login";
}

function initAdminLayout(activePage, pageTitle) {
  fetch("/api/admin/me").then(async (r) => {
    if (!r.ok) {
      location.href = "/admin/login";
      return;
    }
    const me = await r.json().catch(() => ({}));
    const email = me.email || "admin@peersautomate.com";
    const name = me.name || email.split("@")[0];
    const nameEl = document.getElementById("profile-name");
    const emailEl = document.getElementById("profile-email");
    const avatarEl = document.getElementById("profile-avatar");
    if (nameEl) nameEl.textContent = name;
    if (emailEl) emailEl.textContent = email;
    if (avatarEl) avatarEl.textContent = name.slice(0, 2).toUpperCase();
  });
  const navItems = [
    { id: "overview", href: "/admin", label: "Home", icon: `<path stroke-linecap="round" stroke-linejoin="round" d="M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h-3m-6 0a1 1 0 001-1v-4a1 1 0 011-1h2a1 1 0 011 1v4a1 1 0 001 1m-6 0h6"/>` },
    { id: "posts", href: "/admin/posts", label: "Posts", icon: `<path stroke-linecap="round" stroke-linejoin="round" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"/>` },
    { id: "accounts", href: "/admin/accounts", label: "Accounts", icon: `<path stroke-linecap="round" stroke-linejoin="round" d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0z"/>` },
    { id: "queue", href: "/admin/queue", label: "Queue", icon: `<path stroke-linecap="round" stroke-linejoin="round" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"/>` },
    { id: "teams", href: "/admin/teams", label: "Teams", icon: `<path stroke-linecap="round" stroke-linejoin="round" d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4"/>` },
    { id: "memberships", href: "/admin/memberships", label: "Memberships", icon: `<path stroke-linecap="round" stroke-linejoin="round" d="M16 21v-2a4 4 0 00-4-4H6a4 4 0 00-4 4v2m20 0v-2a4 4 0 00-3-4m-4-12a4 4 0 010 8M13 7a4 4 0 11-8 0 4 4 0 018 0z"/>` },
    { id: "users", href: "/admin/users", label: "Users", icon: `<path stroke-linecap="round" stroke-linejoin="round" d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z"/>` },
    { id: "logs", href: "/admin/logs", label: "Logs", icon: `<path stroke-linecap="round" stroke-linejoin="round" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"/>` },
  ];

  const shell = document.getElementById("app-shell");
  const mainContent = document.getElementById("content");

  shell.innerHTML = `
    <div class="flex h-screen overflow-hidden">
      <aside class="flex w-14 shrink-0 flex-col border-r border-slate-200 bg-white text-slate-700 sm:w-56 lg:w-64">
        <a href="/admin" class="flex h-20 shrink-0 items-center justify-center border-b border-slate-100 px-2 sm:px-4" aria-label="Peers Automate home">
          <img src="/brand/peers-automate-favicon.png" alt="" width="36" height="36" class="h-9 w-9 shrink-0 rounded-full sm:hidden" />
          <img src="/brand/peers-automate-logo.jpg" alt="" width="1024" height="341" class="hidden h-auto w-full max-w-[13rem] sm:block" />
        </a>
        <nav aria-label="Administration" class="min-h-0 flex-1 space-y-1 overflow-y-auto px-2 py-3 sm:px-3 sm:py-5">
          <div aria-hidden="true" class="mb-2 hidden px-3 text-[11px] font-semibold uppercase tracking-wide text-slate-400 sm:block">Administration</div>
          ${navItems.map(item => `
            <a href="${item.href}" aria-current="${item.id === activePage ? "page" : "false"}" title="${item.label}"
              class="flex min-h-[2.5rem] items-center justify-center gap-3 rounded-lg px-2 text-sm font-medium transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 sm:justify-start sm:px-3 ${item.id === activePage ? "bg-gradient-to-r from-[#1945df] to-[#e61649] text-white" : "hover:bg-slate-100 hover:text-slate-900"}">
              <svg aria-hidden="true" class="h-5 w-5 shrink-0" fill="none" stroke="currentColor" stroke-width="1.8" viewBox="0 0 24 24">${item.icon}</svg>
              <span class="sr-only sm:not-sr-only">${item.label}</span>
            </a>
          `).join("")}
        </nav>
        <div class="flex shrink-0 items-center justify-center gap-2 border-t border-slate-200 bg-slate-50 py-4 sm:justify-start sm:px-6" title="PostgreSQL: peers_automate">
          <span class="h-2 w-2 rounded-full bg-emerald-500 ring-4 ring-emerald-100"></span>
          <span class="sr-only text-xs text-slate-600 sm:not-sr-only">DB Live</span>
        </div>
      </aside>

      <div class="flex-1 flex flex-col min-w-0 overflow-hidden">
        <header class="h-16 bg-white border-b border-slate-200 px-6 flex items-center justify-between shrink-0">
          <div>
            <h1 id="page-title" class="text-lg font-bold text-slate-900 leading-tight">${pageTitle}</h1>
            <p class="text-xs text-slate-500">Peers Automate • SaaS Control Center</p>
          </div>
          <div class="flex items-center gap-3">
            <div class="relative hidden sm:block">
              <svg class="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"/>
              </svg>
              <input id="search-input" type="text" placeholder="Filter current view..." class="pl-9 pr-3 py-1.5 w-60 rounded-lg border border-slate-200 bg-slate-50 text-sm focus:outline-none focus:bg-white focus:border-emerald-500 transition" />
            </div>
            <button onclick="location.reload()" class="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white px-3.5 py-1.5 text-sm font-medium shadow-sm transition">
              <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"/></svg>
              Refresh
            </button>
            <div class="relative" id="profile-menu-wrapper">
              <button id="profile-avatar" onclick="document.getElementById('profile-dropdown').classList.toggle('hidden')" class="h-8 w-8 rounded-full bg-[#14273d] hover:bg-[#1e3a5a] text-white text-xs font-bold flex items-center justify-center transition focus:outline-none focus:ring-2 focus:ring-emerald-500" title="Admin Profile">PA</button>
              <div id="profile-dropdown" class="hidden absolute right-0 mt-2 w-56 rounded-xl bg-white border border-slate-200 shadow-lg py-1.5 z-50">
                <div class="px-4 py-2.5 border-b border-slate-100">
                  <div id="profile-name" class="text-xs font-semibold text-slate-800 truncate">Admin</div>
                  <div id="profile-email" class="text-[11px] text-slate-500 truncate mt-0.5">admin@peersautomate.com</div>
                </div>
                <button onclick="adminLogout()" class="w-full text-left px-4 py-2 text-sm text-red-600 hover:bg-red-50 flex items-center gap-2 transition">
                  <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1"/></svg>
                  Logout
                </button>
              </div>
            </div>
          </div>
        </header>
        <main class="flex-1 overflow-y-auto p-6">
          <div id="content" class="max-w-7xl mx-auto"></div>
        </main>
      </div>
    </div>
  `;

  document.addEventListener("click", (e) => {
    const wrapper = document.getElementById("profile-menu-wrapper");
    const dropdown = document.getElementById("profile-dropdown");
    if (wrapper && dropdown && !wrapper.contains(e.target)) {
      dropdown.classList.add("hidden");
    }
  });

  document.getElementById("search-input").addEventListener("input", (e) => {
    window._tableSearchQuery = e.target.value.trim().toLowerCase();
    window._tablePage = 1;
    if (typeof window._renderCurrentTablePage === "function") {
      window._renderCurrentTablePage();
    }
  });
}

function fmtDate(d) {
  return d ? new Date(d).toLocaleString() : "-";
}

function statusBadge(status) {
  const s = (status || "").toLowerCase();
  const map = {
    published: "bg-emerald-50 text-emerald-700 border-emerald-200",
    completed: "bg-emerald-50 text-emerald-700 border-emerald-200",
    success: "bg-emerald-50 text-emerald-700 border-emerald-200",
    scheduled: "bg-blue-50 text-blue-700 border-blue-200",
    pending: "bg-amber-50 text-amber-700 border-amber-200",
    queued: "bg-amber-50 text-amber-700 border-amber-200",
    draft: "bg-slate-100 text-slate-700 border-slate-200",
    failed: "bg-red-50 text-red-700 border-red-200",
    error: "bg-red-50 text-red-700 border-red-200",
  };
  const cls = map[s] || "bg-slate-100 text-slate-700 border-slate-200";
  return `<span class="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium border ${cls}">${status || "-"}</span>`;
}

function providerBadge(provider) {
  const p = (provider || "").toLowerCase();
  const colors = {
    instagram: "bg-pink-50 text-pink-700 border-pink-200",
    facebook: "bg-blue-50 text-blue-700 border-blue-200",
    linkedin: "bg-sky-50 text-sky-700 border-sky-200",
    twitter: "bg-slate-100 text-slate-800 border-slate-300",
    x: "bg-slate-100 text-slate-800 border-slate-300",
    youtube: "bg-red-50 text-red-700 border-red-200",
  };
  const cls = colors[p] || "bg-emerald-50 text-emerald-700 border-emerald-200";
  return `<span class="inline-flex items-center px-2.5 py-0.5 rounded-md text-xs font-semibold border capitalize ${cls}">${provider || "-"}</span>`;
}

async function deleteItem(type, id) {
  if (!confirm("Are you sure you want to delete this item?")) return;
  await fetch(`/api/admin/${type}/${id}`, { method: "DELETE" });
  location.reload();
}

function renderTable(headers, rows, pageSize = 10) {
  window._tableHeaders = headers;
  window._tableAllRows = rows;
  window._tablePageSize = pageSize;
  window._tablePage = 1;
  window._tableSearchQuery = (document.getElementById("search-input")?.value || "").trim().toLowerCase();

  window._renderCurrentTablePage = function () {
    const container = document.getElementById("paginated-table-container");
    if (!container) return;

    const q = window._tableSearchQuery || "";
    const filtered = q
      ? window._tableAllRows.filter(r => r.join(" ").replace(/<[^>]*>/g, " ").toLowerCase().includes(q))
      : window._tableAllRows;

    const total = filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / window._tablePageSize));
    if (window._tablePage > totalPages) window._tablePage = totalPages;
    if (window._tablePage < 1) window._tablePage = 1;

    const start = (window._tablePage - 1) * window._tablePageSize;
    const pageRows = filtered.slice(start, start + window._tablePageSize);

    container.innerHTML = `
      <div class="overflow-x-auto rounded-xl bg-white border border-slate-200 shadow-sm">
        <table class="w-full text-left text-sm">
          <thead class="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            <tr>${window._tableHeaders.map(h => `<th class="px-5 py-3.5">${h}</th>`).join("")}</tr>
          </thead>
          <tbody class="divide-y divide-slate-100">
            ${pageRows.length === 0 ? `<tr><td colspan="${window._tableHeaders.length}" class="px-5 py-8 text-center text-slate-400">No records found.</td></tr>` :
            pageRows.map(r => `<tr data-row class="hover:bg-slate-50/80 transition">${r.map(c => `<td class="px-5 py-3.5">${c}</td>`).join("")}</tr>`).join("")}
          </tbody>
        </table>
        <div class="px-5 py-3 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600">
          <span>Showing <strong class="text-slate-800">${total === 0 ? 0 : start + 1}–${Math.min(start + window._tablePageSize, total)}</strong> of <strong class="text-slate-800">${total}</strong></span>
          <div class="inline-flex items-center gap-1">
            <button onclick="window._tablePage--; window._renderCurrentTablePage()" ${window._tablePage <= 1 ? "disabled" : ""}
              class="h-8 w-8 inline-flex items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed" title="Previous">
              ‹
            </button>
            ${(() => {
              const p = window._tablePage;
              const pages = [];
              for (let i = 1; i <= totalPages; i++) {
                if (i === 1 || i === totalPages || (i >= p - 1 && i <= p + 1)) {
                  pages.push(i);
                } else if (pages[pages.length - 1] !== "...") {
                  pages.push("...");
                }
              }
              return pages.map(pg => pg === "..."
                ? `<span class="px-1.5 text-slate-400">…</span>`
                : `<button onclick="window._tablePage=${pg}; window._renderCurrentTablePage()"
                    class="h-8 min-w-[2rem] px-2 inline-flex items-center justify-center rounded-lg text-xs font-medium transition ${pg === p ? "bg-emerald-600 text-white shadow-sm" : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-100"}">${pg}</button>`
              ).join("");
            })()}
            <button onclick="window._tablePage++; window._renderCurrentTablePage()" ${window._tablePage >= totalPages ? "disabled" : ""}
              class="h-8 w-8 inline-flex items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed" title="Next">
              ›
            </button>
          </div>
        </div>
      </div>
    `;
  };

  setTimeout(() => window._renderCurrentTablePage(), 0);
  return `<div id="paginated-table-container"></div>`;
}
