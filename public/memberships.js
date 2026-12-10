initAdminLayout("memberships", "Memberships");

const plansUrl = "/api/admin/membership-plans";
const content = document.getElementById("content");
content.innerHTML = `
  <div class="mb-4 flex items-center justify-between gap-3">
    <h2 class="text-lg font-semibold">Membership plans</h2>
    <button id="add-membership" type="button" disabled class="rounded-lg bg-emerald-700 px-4 py-2 text-sm font-medium text-white disabled:opacity-50">Create plan</button>
  </div>
  <p id="membership-feedback" role="status" class="mb-3 text-sm"></p>
  <div id="membership-table"></div>
  <section class="mt-8" aria-labelledby="workspace-members-heading">
    <h2 id="workspace-members-heading" class="mb-3 text-lg font-semibold">Workspaces and members</h2>
    <div id="workspace-members"></div>
  </section>
`;

const dialog = document.getElementById("membership-dialog");
const addButton = document.getElementById("add-membership");
const saveButton = document.getElementById("save-membership");
const cancelButton = document.getElementById("cancel-membership");
const planInput = document.getElementById("subscription-plan");
const priceInput = document.getElementById("plan-price");
const currencyInput = document.getElementById("plan-currency");
const statusInput = document.getElementById("membership-status");
const memberLimit = document.getElementById("subscription-members");
const accountLimit = document.getElementById("subscription-accounts");
const feedback = document.getElementById("membership-feedback");
const formError = document.getElementById("form-error");
const table = document.getElementById("membership-table");
let plans = [];
let editingPlanId = null;

async function requestPlans(url, options) {
  const response = await fetch(url, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
  return data;
}

function escapeText(value) {
  const element = document.createElement("span");
  element.textContent = value ?? "";
  return element.innerHTML;
}

function showFeedback(message, isError = false) {
  feedback.textContent = message;
  feedback.classList.toggle("text-red-700", isError);
  feedback.classList.toggle("text-emerald-700", !isError);
}

async function loadPlans() {
  const data = await requestPlans(plansUrl);
  plans = data.plans;
  table.innerHTML = renderTable(["Membership name", "Price", "Duration", "Website visibility", "Member limit", "Social account limit", "Updated", "Action"], plans.map(item => [
    escapeText(item.plan_key),
    item.price == null ? "—" : escapeText(`${item.currency} ${item.price}`),
    item.duration_days ? `${item.duration_days} days` : "—",
    String(item.status).toLowerCase() === "active" ? "Visible (active)" : "Hidden (inactive)",
    item.max_members,
    item.max_social_accounts,
    fmtDate(item.updated_at),
    `<button type="button" data-plan-id="${encodeURIComponent(item.id)}" class="font-medium text-emerald-700 hover:underline">Edit</button>`
  ]));
  if (plans.length > 0 && plans.every(item => String(item.status).toLowerCase() !== "active")) {
    showFeedback("All plans are inactive. Edit a plan and set it to Active to show it on the website.", true);
  } else {
    showFeedback("");
  }
  const membersByWorkspace = new Map();
  for (const member of data.members) {
    if (!membersByWorkspace.has(member.workspace_id)) membersByWorkspace.set(member.workspace_id, []);
    membersByWorkspace.get(member.workspace_id).push(member);
  }
  document.getElementById("workspace-members").innerHTML = data.workspaces.length ? `
    <div class="grid gap-4 lg:grid-cols-2">
      ${data.workspaces.map(workspace => {
        const members = membersByWorkspace.get(workspace.id) ?? [];
        return `<article class="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <h3 class="font-semibold">${escapeText(workspace.name)}</h3>
          <p class="mt-1 text-sm text-slate-600">${workspace.plan_key ? `${escapeText(workspace.plan_key)} · ${escapeText(workspace.status)}` : "No plan assigned"}</p>
          ${members.length ? `<ul class="mt-3 divide-y divide-slate-100 border-t border-slate-100">
            ${members.map(member => `<li class="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
              <span><span class="font-medium">${escapeText(member.name || member.email)}</span>${member.name ? ` <span class="text-slate-600">${escapeText(member.email)}</span>` : ""}</span>
              <span class="text-slate-600">${escapeText(member.status)}</span>
            </li>`).join("")}
          </ul>` : '<p class="mt-3 text-sm text-slate-600">No members</p>'}
        </article>`;
      }).join("")}
    </div>` : '<p class="text-sm text-slate-600">No workspaces found.</p>';
  addButton.disabled = false;
}

function openPlanDialog(plan = null) {
  editingPlanId = plan?.id ?? null;
  document.getElementById("membership-title").textContent = plan ? "Edit membership plan" : "Create membership plan";
  planInput.value = plan?.plan_key ?? "";
  priceInput.value = plan?.price ?? "";
  document.getElementById("plan-duration").value = plan?.duration_days ?? "";
  currencyInput.value = plan?.currency ?? "";
  statusInput.value = String(plan?.status ?? "active").toLowerCase();
  memberLimit.value = plan?.max_members ?? 3;
  accountLimit.value = plan?.max_social_accounts ?? 5;
  formError.textContent = "";
  saveButton.textContent = plan ? "Save changes" : "Create plan";
  dialog.showModal();
  planInput.focus();
}

addButton.addEventListener("click", () => {
  showFeedback("");
  openPlanDialog();
});

table.addEventListener("click", event => {
  const button = event.target.closest("[data-plan-id]");
  if (!button) return;
  const id = decodeURIComponent(button.dataset.planId);
  const plan = plans.find(item => item.id === id);
  if (plan) openPlanDialog(plan);
});

cancelButton.addEventListener("click", () => dialog.close());
dialog.addEventListener("cancel", event => {
  if (cancelButton.disabled) event.preventDefault();
});

document.getElementById("membership-form").addEventListener("submit", async event => {
  event.preventDefault();
  if (saveButton.disabled) return;
  const id = editingPlanId;
  const body = {
    plan_key: planInput.value.trim(),
    price: priceInput.value.trim(),
    duration_days: document.getElementById("plan-duration").valueAsNumber,
    currency: currencyInput.value.trim().toUpperCase(),
    status: statusInput.value.trim(),
    max_members: memberLimit.valueAsNumber,
    max_social_accounts: accountLimit.valueAsNumber
  };
  if (!body.plan_key || !body.status) {
    formError.textContent = "Enter a plan name and status.";
    return;
  }
  saveButton.disabled = true;
  cancelButton.disabled = true;
  formError.textContent = "";
  try {
    await requestPlans(id ? `${plansUrl}/${encodeURIComponent(id)}` : plansUrl, {
      method: id ? "PATCH" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
  } catch (err) {
    formError.textContent = err.message;
    return;
  } finally {
    cancelButton.disabled = false;
    saveButton.disabled = false;
  }
  dialog.close();
  try {
    await loadPlans();
    showFeedback(id ? "Membership plan updated." : "Membership plan created.");
  } catch {
    showFeedback("Plan saved. Refresh the page to see the updated list.", true);
  }
});

loadPlans().catch(err => showFeedback(err.message, true));
