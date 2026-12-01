/*
 * Reported issues: visitors flag temporary problems (lift out of service, blocked path...),
 * everyone sees the warnings on the map, and confirmed closures are avoided by routes.
 *
 * Works with the server's /api/issues endpoints. Admins review reports in the admin panel.
 */

const ISSUE_ICONS = {
  out_of_service: "fa-ban",
  maintenance: "fa-screwdriver-wrench",
  closed: "fa-lock",
  blocked: "fa-road-barrier",
  hazard: "fa-triangle-exclamation",
  other: "fa-circle-exclamation"
};

const ISSUE_REFRESH_MS = 60 * 1000;

state.issues = [];
state.issueKinds = {};

/* ---------- Helpers ---------- */

const issuesAt = locationId => state.issues.filter(i => i.locationId === locationId);

function timeAgo(timestamp) {
  const minutes = Math.max(1, Math.round((Date.now() - timestamp) / 60000));
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 24 ? `${hours} h ago` : `${Math.round(hours / 24)} d ago`;
}

function timeLeft(timestamp) {
  if (!timestamp) return "until fixed";
  const minutes = Math.max(1, Math.round((timestamp - Date.now()) / 60000));
  if (minutes < 60) return `for about ${minutes} more min`;
  const hours = Math.round(minutes / 60);
  return hours < 24 ? `for about ${hours} more h` : `for about ${Math.round(hours / 24)} more days`;
}

// How serious an issue looks to a visitor (used for the badge colour and ordering).
const issueRank = issue => (issue.status === "confirmed" ? 2 : 0) + (issue.blocking ? 1 : 0);

const statusText = issue =>
  issue.status === "confirmed"
    ? "Confirmed"
    : issue.reports > 1 ? `Reported by ${issue.reports} people` : "Reported by 1 person";

function showToast(message, kind = "ok") {
  let box = $("toasts");
  if (!box) {
    box = document.createElement("div");
    box.id = "toasts";
    box.className = "toasts";
    document.body.appendChild(box);
  }

  const toast = document.createElement("div");
  toast.className = "toast " + kind;
  toast.innerHTML = `<i class="fas ${kind === "ok" ? "fa-circle-check" : "fa-circle-exclamation"}"></i><span>${escapeHtml(message)}</span>`;
  box.appendChild(toast);
  setTimeout(() => toast.remove(), 4200);
}

/* ---------- Loading + refreshing ---------- */

async function loadIssues() {
  try {
    const data = await (await fetch("/api/issues")).json();
    state.issues = data.issues || [];
    state.issueKinds = data.kinds || {};
    refreshIssueUI();
  } catch (err) {
    console.error("Could not load issues:", err);
  }
}

function refreshIssueUI() {
  renderIssueBar();
  document.querySelectorAll(".map-wrapper").forEach(wrapper => wrapper.mapViewer && wrapper.mapViewer.refreshIssues());
}

window.addEventListener("DOMContentLoaded", () => {
  loadIssues();
  setInterval(loadIssues, ISSUE_REFRESH_MS);
});

document.addEventListener("visibilitychange", () => { if (!document.hidden) loadIssues(); });

/* ---------- Banner above the planner ---------- */

let issueBarOpen = false;

function renderIssueBar() {
  const bar = $("issueBar");
  if (!bar) return;

  if (!state.issues.length) {
    bar.hidden = true;
    return;
  }

  const sorted = [...state.issues].sort((a, b) => issueRank(b) - issueRank(a) || b.updatedAt - a.updatedAt);
  const shown = issueBarOpen ? sorted : sorted.slice(0, 3);
  const hidden = sorted.length - shown.length;

  bar.hidden = false;
  bar.innerHTML = `
    <div class="ib-title"><span class="ib-icon"><i class="fas fa-triangle-exclamation"></i></span>
      <strong>${sorted.length} active issue${sorted.length > 1 ? "s" : ""}</strong>
      <span class="ib-sub">reported by visitors &amp; staff</span></div>
    <div class="ib-chips">
      ${shown.map(issue => `
        <button type="button" class="ib-chip ${issue.status}" data-issue="${issue.id}">
          <i class="fas ${ISSUE_ICONS[issue.kind]}"></i>
          <span><b>${escapeHtml(issue.label)}</b> · ${escapeHtml(issue.kindLabel)}</span>
        </button>`).join("")}
      ${hidden > 0 || issueBarOpen && sorted.length > 3
        ? `<button type="button" class="ib-more" data-toggle>${issueBarOpen ? "Show less" : `+${hidden} more`}</button>` : ""}
    </div>`;

  bar.querySelectorAll("[data-issue]").forEach(btn => {
    btn.onclick = () => focusIssue(state.issues.find(i => i.id === btn.dataset.issue));
  });
  const toggle = bar.querySelector("[data-toggle]");
  if (toggle) toggle.onclick = () => { issueBarOpen = !issueBarOpen; renderIssueBar(); };
}

// Show the level the problem is on and open the place's card.
function focusIssue(issue) {
  if (!issue) return;

  const floor = String(issue.floor);
  state.mapVisible = true;
  applyMapVisibility();
  if (state.routeGenerated && !state.routeFloors.has(floor)) {
    toast_routeHidden(floor);
    return;
  }

  filterFloorMap(floor, true);
  document.querySelector(".maps-panel").scrollIntoView({ behavior: "smooth", block: "start" });

  setTimeout(() => {
    const wrapper = document.querySelector(`.map-wrapper[data-floor="${floor}"]`);
    if (wrapper && wrapper.mapViewer) wrapper.mapViewer.openLocation(issue.locationId);
  }, 650);
}

function toast_routeHidden(floor) {
  showToast(`Level ${floor} isn't part of your current route. Clear the route to see it.`, "error");
}

/* ---------- Info card section ---------- */

function issueCardHtml(locationId) {
  const list = issuesAt(locationId).sort((a, b) => issueRank(b) - issueRank(a));
  if (!list.length) return "";

  return `<div class="card-issues">${list.map(issue => `
    <div class="card-issue ${issue.status}" data-issue-id="${issue.id}">
      <div class="ci-head">
        <i class="fas ${ISSUE_ICONS[issue.kind]}"></i>
        <b>${escapeHtml(issue.kindLabel)}</b>
        <span class="ci-status">${escapeHtml(statusText(issue))}</span>
      </div>
      <div class="ci-meta">First reported ${timeAgo(issue.createdAt)} · shown ${timeLeft(issue.expiresAt)}</div>
      ${issue.note ? `<div class="ci-note">“${escapeHtml(issue.note)}”</div>` : ""}
      ${issue.status === "confirmed" && issue.blocking ? '<div class="ci-route"><i class="fas fa-route"></i> Routes avoid this where they can.</div>' : ""}
      <div class="ci-actions">
        <button type="button" data-vote="seen"><i class="fas fa-thumbs-up"></i> Still happening</button>
        <button type="button" data-vote="fixed"><i class="fas fa-circle-check"></i> It's fixed</button>
      </div>
    </div>`).join("")}</div>`;
}

function bindIssueCard(card, location) {
  card.querySelectorAll(".card-issue").forEach(box => {
    box.querySelectorAll("[data-vote]").forEach(btn => {
      btn.onclick = () => voteIssue(box.dataset.issueId, btn.dataset.vote);
    });
  });

  const report = card.querySelector("[data-report]");
  if (report) report.onclick = () => openReport(location.id);
}

const votedIssues = new Set(JSON.parse(localStorage.getItem("kict-votes") || "[]"));

async function voteIssue(issueId, type) {
  const key = issueId + ":" + type;
  if (votedIssues.has(key)) return showToast("Thanks — you've already told us that.");

  try {
    const res = await fetch(`/api/issues/${issueId}/vote`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Could not send that.");

    votedIssues.add(key);
    localStorage.setItem("kict-votes", JSON.stringify([...votedIssues].slice(-200)));
    showToast(data.closed ? "Thanks! The report has been closed." : "Thanks for letting us know.");
    loadIssues();
  } catch (err) {
    showToast(err.message, "error");
  }
}

/* ---------- Report dialog ---------- */

function buildReportDialog() {
  const dialog = document.createElement("dialog");
  dialog.id = "reportDialog";
  dialog.className = "report-dialog";

  const places = [...LOCATIONS].sort((a, b) => a.floor.localeCompare(b.floor) || a.label.localeCompare(b.label));
  const levels = [...new Set(places.map(p => p.floor))];

  dialog.innerHTML = `
    <form method="dialog" id="reportForm" autocomplete="off">
      <div class="rd-head">
        <span class="rd-icon"><i class="fas fa-flag"></i></span>
        <div><h2>Report a problem</h2>
          <p>Spotted something that isn't working? Others will see a warning on the map.</p></div>
        <button type="button" class="rd-close" data-close aria-label="Close">&times;</button>
      </div>

      <div class="rd-body" id="reportBody">
        <label class="rd-label" for="reportPlace">Where is it?</label>
        <select id="reportPlace" class="input plain" required>
          <option value="">Choose a place…</option>
          ${levels.map(level => `<optgroup label="Level ${level}">${places.filter(p => p.floor === level)
            .map(p => `<option value="${p.id}">${escapeHtml(p.label)}</option>`).join("")}</optgroup>`).join("")}
        </select>

        <span class="rd-label">What's wrong?</span>
        <div class="rd-kinds">
          ${Object.entries(state.issueKinds).map(([kind, info], i) => `
            <label class="rd-kind">
              <input type="radio" name="reportKind" value="${kind}" ${i === 0 ? "checked" : ""}>
              <span><i class="fas ${ISSUE_ICONS[kind]}"></i>${escapeHtml(info.label)}</span>
            </label>`).join("")}
        </div>

        <label class="rd-label" for="reportNote">Details <small>(optional)</small></label>
        <textarea id="reportNote" class="input plain" maxlength="280" rows="3" placeholder="e.g. The doors keep closing and the lift won't move."></textarea>

        <input type="text" name="website" id="reportWebsite" tabindex="-1" autocomplete="off" class="rd-hp" aria-hidden="true">

        <p class="form-error" id="reportError" hidden></p>
      </div>

      <div class="rd-foot" id="reportFoot">
        <button type="button" class="btn-ghost" data-close>Cancel</button>
        <button type="submit" class="btn-primary compact"><i class="fas fa-paper-plane"></i> Send report</button>
      </div>
    </form>`;

  document.body.appendChild(dialog);

  dialog.querySelectorAll("[data-close]").forEach(btn => { btn.onclick = () => dialog.close(); });
  dialog.addEventListener("click", event => { if (event.target === dialog) dialog.close(); });   // backdrop click
  $("reportForm").onsubmit = submitReport;
  return dialog;
}

function openReport(locationId, kind) {
  let dialog = $("reportDialog");

  // Rebuild so the place list and kinds are current (and the success screen is cleared).
  if (dialog) dialog.remove();
  dialog = buildReportDialog();

  if (locationId) $("reportPlace").value = locationId;
  if (kind) {
    const radio = dialog.querySelector(`input[name="reportKind"][value="${kind}"]`);
    if (radio) radio.checked = true;
  }

  dialog.showModal();
  (locationId ? $("reportNote") : $("reportPlace")).focus();
}

async function submitReport(event) {
  event.preventDefault();

  const error = $("reportError");
  error.hidden = true;

  const payload = {
    locationId: $("reportPlace").value,
    kind: document.querySelector('input[name="reportKind"]:checked').value,
    note: $("reportNote").value.trim(),
    website: $("reportWebsite").value
  };

  if (!payload.locationId) {
    error.textContent = "Please choose where the problem is.";
    error.hidden = false;
    return;
  }

  const submit = $("reportForm").querySelector('[type="submit"]');
  submit.disabled = true;
  submit.innerHTML = '<i class="fas fa-circle-notch fa-spin"></i> Sending…';

  try {
    const res = await fetch("/api/issues", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Could not send your report.");

    const confirmed = data.issue && data.issue.status === "confirmed";
    $("reportBody").innerHTML = `
      <div class="rd-done">
        <span class="rd-done-icon"><i class="fas fa-circle-check"></i></span>
        <h3>Thank you!</h3>
        <p>${confirmed
          ? "Several visitors have reported this, so it's now marked as confirmed and routes will avoid it where they can."
          : data.merged
            ? "Someone already reported this. We've added your report to it."
            : "Your report is now visible as a warning on the map. If more people report it, it will be confirmed automatically."}</p>
      </div>`;
    $("reportFoot").innerHTML = '<button type="button" class="btn-primary compact" data-close><i class="fas fa-check"></i> Done</button>';
    $("reportFoot").querySelector("[data-close]").onclick = () => $("reportDialog").close();

    loadIssues();
  } catch (err) {
    error.textContent = err.message;
    error.hidden = false;
    submit.disabled = false;
    submit.innerHTML = '<i class="fas fa-paper-plane"></i> Send report';
  }
}

/* ---------- Notices inside the walking directions ---------- */

function routeNoticesHtml(data) {
  const notes = [];

  (data.avoided || []).forEach(item => {
    notes.push(`<div class="route-notice info"><i class="fas fa-route"></i>
      <span>Avoiding <b>${escapeHtml(item.label)}</b> — it's reported closed.</span></div>`);
  });

  (data.warnings || []).forEach(issue => {
    const closed = issue.status === "confirmed" && issue.blocking;
    notes.push(`<div class="route-notice ${closed ? "danger" : "warn"}"><i class="fas ${ISSUE_ICONS[issue.kind]}"></i>
      <span>${closed
        ? `<b>${escapeHtml(issue.label)}</b> is ${escapeHtml(issue.kindLabel.toLowerCase())}, and there is no other way round. Check before you go.`
        : `Heads up: <b>${escapeHtml(issue.label)}</b> — ${escapeHtml(issue.kindLabel.toLowerCase())} (${escapeHtml(statusText(issue).toLowerCase())}).`}</span></div>`);
  });

  return notes.length ? `<div class="route-notices">${notes.join("")}</div>` : "";
}

function routeNoticesSpoken(data) {
  return [
    ...(data.avoided || []).map(i => `Avoiding ${i.label}, which is reported closed.`),
    ...(data.warnings || []).map(i => `Heads up: ${i.label} is ${i.kindLabel.toLowerCase()}.`)
  ];
}
