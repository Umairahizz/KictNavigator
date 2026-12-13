/* KICT Navigator — admin panel */

const FLOORS = [1, 2, 3, 4, 5];
const MAX_ZOOM = 8;

const TYPES = {
  office:     { name: "Office",        icon: "fa-briefcase",        color: "#6b5b4d" },
  department: { name: "Department",    icon: "fa-building-columns", color: "#a2594a" },
  research:   { name: "Research Unit", icon: "fa-flask",            color: "#5f8470" },
  lecture:    { name: "Lecture Room",  icon: "fa-chalkboard-user",  color: "#b0875a" },
  lab:        { name: "Teaching Lab",  icon: "fa-computer",         color: "#8a6f7d" },
  food:       { name: "Food & Drink",  icon: "fa-utensils",         color: "#a8684a" },
  facility:   { name: "Facility",     icon: "fa-door-open",        color: "#64798f" },
  prayer:     { name: "Prayer Room",   icon: "fa-mosque",           color: "#5f8470" },
  elevator:   { name: "Elevator",      icon: "fa-elevator",         color: "#6b8a8f" },
  stairs:     { name: "Stairs",        icon: "fa-stairs",           color: "#7f9373" }
};

const state = {
  data: { nodes: {}, edges: {}, locations: [] },
  plans: {},            // designed vector plans per level
  floor: 4,
  tool: "select",
  selected: null,       // node id
  selectedEdge: null,   // [a, b]
  draft: null,          // { x, y } for a point being created
  connectFrom: null,
  pendingPhoto: null,   // data URL chosen before a new place is saved
  idEdited: false,
  view: { scale: 1, x: 0, y: 0 },
  size: { w: 1950, h: 1090 }
};

const $ = id => document.getElementById(id);
const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const locationOf = id => state.data.locations.find(l => l.id === id);
const nodeLabel = id => (state.data.nodes[id] && state.data.nodes[id].label) || id;
const neighbours = id => Object.keys(state.data.edges[id] || {}).filter(n => state.data.nodes[n]);

/* ---------- API ---------- */

async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined
  });

  if (res.status === 401) {
    location.replace("/admin-login.html");
    throw new Error("Session expired.");
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Request failed.");

  if (data.nodes) state.data = data;
  return data;
}

// Runs an API action, shows errors as toasts, and refreshes the UI on success.
async function act(task, successMessage) {
  try {
    await task();
    if (successMessage) toast(successMessage);
    refreshAll();
    return true;
  } catch (err) {
    toast(err.message, "error");
    api("GET", "/admin/api/data").then(refreshAll).catch(() => {});   // drop any unsaved local edits
    return false;
  }
}

function toast(message, kind = "ok") {
  const el = document.createElement("div");
  el.className = "toast " + kind;
  el.innerHTML = `<i class="fas ${kind === "ok" ? "fa-circle-check" : "fa-circle-exclamation"}"></i><span>${esc(message)}</span>`;
  $("toasts").appendChild(el);
  setTimeout(() => el.remove(), 3800);
}

/* ---------- Tabs ---------- */

function showTab(name) {
  document.querySelectorAll(".tab").forEach(t => t.classList.toggle("active", t.dataset.tab === name));
  document.querySelectorAll(".tab-panel").forEach(p => { p.hidden = p.id !== "tab-" + name; });

  if (name === "editor") requestAnimationFrame(() => { applyView(); renderOverlay(); });
  if (name === "places") renderPlaces();
  if (name === "issues") loadAdminIssues();
  if (name === "qr") loadQr();
}

document.querySelectorAll(".tab").forEach(tab => { tab.onclick = () => showTab(tab.dataset.tab); });

$("logoutBtn").onclick = async () => {
  await fetch("/admin/auth/logout", { method: "POST" });
  location.replace("/admin-login.html");
};

/* ---------- Floor plan view (zoom / pan) ---------- */

const viewport = $("edViewport");
const stage = $("edStage");
const svg = $("edSvg");
const img = $("edImg");

function stageHeight() { return stage.offsetHeight; }
function fitScale() { return viewport.clientHeight ? Math.min(1, viewport.clientHeight / Math.max(stageHeight(), 1)) : 1; }

function clampView() {
  const v = state.view;
  const sw = stage.offsetWidth * v.scale;
  const sh = stageHeight() * v.scale;
  const vw = viewport.clientWidth;
  const vh = viewport.clientHeight;

  v.x = sw <= vw ? (vw - sw) / 2 : Math.min(0, Math.max(vw - sw, v.x));
  v.y = sh <= vh ? (vh - sh) / 2 : Math.min(0, Math.max(vh - sh, v.y));
}

function applyView(smooth) {
  clampView();

  if (smooth) {
    stage.classList.add("smooth");
    setTimeout(() => stage.classList.remove("smooth"), 320);
  }

  stage.style.transform = `translate(${state.view.x}px, ${state.view.y}px) scale(${state.view.scale})`;
  $("edZoom").textContent = Math.round(state.view.scale * 100) + "%";
}

function fitView() {
  state.view.scale = fitScale();
  state.view.x = 0;
  state.view.y = 0;
  applyView(true);
  renderOverlay();
}

function zoomAt(factor, px, py, smooth) {
  const v = state.view;
  const next = Math.min(MAX_ZOOM, Math.max(fitScale() * 0.9, v.scale * factor));
  const ratio = next / v.scale;

  v.x = px - (px - v.x) * ratio;
  v.y = py - (py - v.y) * ratio;
  v.scale = next;
  applyView(smooth);
  renderOverlay();
}

const zoomCenter = factor => zoomAt(factor, viewport.clientWidth / 2, viewport.clientHeight / 2, true);

$("edZoomIn").onclick = () => zoomCenter(1.6);
$("edZoomOut").onclick = () => zoomCenter(1 / 1.6);
$("edFit").onclick = fitView;

viewport.addEventListener("wheel", event => {
  event.preventDefault();
  const rect = viewport.getBoundingClientRect();
  zoomAt(event.deltaY < 0 ? 1.18 : 1 / 1.18, event.clientX - rect.left, event.clientY - rect.top);
}, { passive: false });

window.addEventListener("resize", () => { applyView(); renderOverlay(); });

function focusNode(id, scale = 2.2) {
  const node = state.data.nodes[id];
  if (!node) return;

  const k = stage.offsetWidth / state.size.w;
  state.view.scale = scale;
  state.view.x = viewport.clientWidth / 2 - node.x * k * scale;
  state.view.y = viewport.clientHeight / 2 - node.y * k * scale;
  applyView(true);
  renderOverlay();
}

/* ---------- Floor + tools ---------- */

function renderFloors() {
  $("edFloors").innerHTML = FLOORS.map(f =>
    `<button class="floor-side-btn ${f === state.floor ? "active" : ""}" data-floor="${f}">L${f}</button>`
  ).join("");

  $("edFloors").querySelectorAll("button").forEach(b => { b.onclick = () => setFloor(Number(b.dataset.floor)); });
}

// Draws the designed plan for the current level behind the points (levels without one use the image).
function renderPlan() {
  stage.querySelectorAll(".plan-svg").forEach(el => el.remove());

  const plan = state.plans[state.floor];
  if (!plan) return false;

  const places = state.data.locations.filter(l => l.floor === String(state.floor) && l.shape);
  stage.insertAdjacentHTML("afterbegin", planMarkup(plan, places, state.data.nodes, String(state.floor), {
    typeOf: l => (TYPES[l.type] ? l.type : "office"),
    color: type => TYPES[type].color,
    esc
  }));
  return true;
}

function setFloor(floor, keepSelection, done) {
  state.floor = floor;
  if (!keepSelection) {
    state.draft = null;
    state.selectedEdge = null;
    if (state.selected && state.data.nodes[state.selected]?.floor !== floor) state.selected = null;
  }

  renderFloors();

  const ready = () => {
    svg.setAttribute("viewBox", `0 0 ${state.size.w} ${state.size.h}`);
    fitView();
    renderInspector();
    if (done) done();
  };

  const plan = state.plans[floor];

  if (plan) {
    img.removeAttribute("src");
    img.style.display = "none";
    stage.style.aspectRatio = `${plan.size[0]} / ${plan.size[1]}`;
    state.size = { w: plan.size[0], h: plan.size[1] };
    renderPlan();
    return requestAnimationFrame(ready);
  }

  stage.querySelectorAll(".plan-svg").forEach(el => el.remove());
  stage.style.aspectRatio = "";
  img.style.display = "";
  img.onload = () => {
    state.size = { w: img.naturalWidth, h: img.naturalHeight };
    ready();
  };
  img.src = `L${floor}.png`;
  if (img.complete && img.naturalWidth) img.onload();
}

function setTool(tool) {
  state.tool = tool;
  state.connectFrom = tool === "connect" ? state.connectFrom : null;
  if (tool !== "add") state.draft = null;

  document.querySelectorAll(".tool").forEach(t => t.classList.toggle("active", t.dataset.tool === tool));
  viewport.classList.toggle("tool-add", tool === "add");
  viewport.classList.toggle("tool-connect", tool === "connect");

  renderHint();
  renderOverlay();
  renderInspector();
}

document.querySelectorAll(".tool").forEach(t => { t.onclick = () => setTool(t.dataset.tool); });
$("optLabels").onchange = renderOverlay;
$("optEdges").onchange = renderOverlay;

function renderHint() {
  const hints = {
    select: ["fa-arrow-pointer", "Click a point to edit it · drag a point to move it · click a line to remove a connection · scroll to zoom, drag the map to pan."],
    add: ["fa-circle-plus", "Click anywhere on the floor plan to place a new point."],
    connect: state.connectFrom
      ? ["fa-link", `Connecting from “${nodeLabel(state.connectFrom)}” — click the next point (it can be on another level; switch level above). Press Esc to stop.`]
      : ["fa-link", "Click a first point, then a second to join them. Keep clicking to chain a path along a corridor."]
  };
  const [icon, text] = hints[state.tool];
  $("edHint").innerHTML = `<i class="fas ${icon}"></i><span>${esc(text)}</span>`;
}

/* ---------- Overlay ---------- */

function nodeColor(id) {
  const place = locationOf(id);
  return place ? (TYPES[place.type] || TYPES.office).color : "#9a8f84";
}

function renderOverlay() {
  const { nodes, edges } = state.data;
  const k = stage.offsetWidth / state.size.w || 1;
  const unit = 1 / (k * state.view.scale);   // 1 screen pixel in floor-plan units

  const onFloor = Object.keys(nodes).filter(id => nodes[id].floor === state.floor);
  const here = new Set(onFloor);
  let out = "";

  if ($("optEdges").checked) {
    onFloor.forEach(a => {
      Object.keys(edges[a] || {}).forEach(b => {
        if (!here.has(b) || a > b) return;
        const sel = state.selectedEdge && state.selectedEdge.includes(a) && state.selectedEdge.includes(b);
        const p = nodes[a], q = nodes[b];
        out += `<g data-edge="${a}|${b}">
          <line class="ed-edge-hit" x1="${p.x}" y1="${p.y}" x2="${q.x}" y2="${q.y}" stroke-width="${14 * unit}"/>
          <line class="ed-edge ${sel ? "selected" : ""}" x1="${p.x}" y1="${p.y}" x2="${q.x}" y2="${q.y}" stroke-width="${(sel ? 5 : 3) * unit}"/>
        </g>`;
      });
    });
  }

  onFloor.forEach(id => {
    const n = nodes[id];
    const place = locationOf(id);
    const r = (place ? 8 : 5) * unit;
    const selected = state.selected === id && !state.draft;
    const crossFloor = Object.keys(edges[id] || {}).some(o => nodes[o] && nodes[o].floor !== n.floor);

    out += `<g class="ed-node ${state.connectFrom === id ? "connect-from" : ""}" data-node="${id}">
      <circle r="${15 * unit}" cx="${n.x}" cy="${n.y}" fill="transparent"/>
      ${crossFloor ? `<circle class="cross" cx="${n.x}" cy="${n.y}" r="${r + 5 * unit}" stroke-width="${2 * unit}"/>` : ""}
      ${selected || state.connectFrom === id ? `<circle class="ring" cx="${n.x}" cy="${n.y}" r="${r + 5 * unit}" stroke-width="${3 * unit}"/>` : ""}
      <circle class="dot" cx="${n.x}" cy="${n.y}" r="${r}" fill="${nodeColor(id)}" stroke-width="${2 * unit}"/>
      ${$("optLabels").checked && (place || selected) ? `<text x="${n.x + r + 5 * unit}" y="${n.y + 4 * unit}" font-size="${12 * unit}" stroke-width="${3 * unit}">${esc(n.label)}</text>` : ""}
    </g>`;
  });

  if (state.draft) {
    out += `<g class="ed-draft"><circle cx="${state.draft.x}" cy="${state.draft.y}" r="${9 * unit}" stroke-width="${2 * unit}"/></g>`;
  }

  svg.innerHTML = out;
}

/* ---------- Pointer interaction ---------- */

const pointer = { down: false, moved: false, startX: 0, startY: 0, lastX: 0, lastY: 0, node: null, edge: null };
let overlayFrame = 0;

function toFloorCoords(event) {
  const rect = stage.getBoundingClientRect();
  return {
    x: Math.round((event.clientX - rect.left) / rect.width * state.size.w),
    y: Math.round((event.clientY - rect.top) / rect.height * state.size.h)
  };
}

viewport.addEventListener("pointerdown", event => {
  if (event.target.closest(".map-controls")) return;

  const nodeEl = event.target.closest("[data-node]");
  const edgeEl = event.target.closest("[data-edge]");

  Object.assign(pointer, {
    down: true, moved: false,
    startX: event.clientX, startY: event.clientY, lastX: event.clientX, lastY: event.clientY,
    node: nodeEl ? nodeEl.dataset.node : null,
    edge: edgeEl && !nodeEl ? edgeEl.dataset.edge.split("|") : null
  });
});

window.addEventListener("pointermove", event => {
  if (!pointer.down) return;

  if (!pointer.moved && Math.hypot(event.clientX - pointer.startX, event.clientY - pointer.startY) < 4) return;
  pointer.moved = true;

  if (pointer.node && state.tool === "select") {
    const node = state.data.nodes[pointer.node];
    const c = toFloorCoords(event);
    node.x = Math.max(0, Math.min(state.size.w, c.x));
    node.y = Math.max(0, Math.min(state.size.h, c.y));
  } else {
    state.view.x += event.clientX - pointer.lastX;
    state.view.y += event.clientY - pointer.lastY;
    viewport.classList.add("dragging");
    applyView();
  }

  pointer.lastX = event.clientX;
  pointer.lastY = event.clientY;

  if (!overlayFrame) overlayFrame = requestAnimationFrame(() => { overlayFrame = 0; renderOverlay(); });
});

window.addEventListener("pointerup", event => {
  if (!pointer.down) return;
  pointer.down = false;
  viewport.classList.remove("dragging");

  if (pointer.moved) {
    if (pointer.node && state.tool === "select") commitNodeMove(pointer.node);
    else renderOverlay();
    return;
  }

  if (!viewport.contains(event.target)) return;
  handleClick(event);
});

function commitNodeMove(id) {
  const n = state.data.nodes[id];
  act(() => api("PUT", `/admin/api/nodes/${id}`, { x: n.x, y: n.y, floor: n.floor, block: n.block, label: n.label }), "Point moved");
  state.selected = id;
}

function handleClick(event) {
  const { node, edge } = pointer;

  if (state.tool === "connect") {
    if (node) connectClick(node);
    return;
  }

  if (node) {
    state.selected = node;
    state.selectedEdge = null;
    state.draft = null;
    state.pendingPhoto = null;
    refreshAll();
    return;
  }

  if (edge && state.tool === "select") {
    state.selectedEdge = edge;
    state.selected = null;
    refreshAll();
    return;
  }

  if (state.tool === "add") {
    const c = toFloorCoords(event);
    state.draft = c;
    state.selected = null;
    state.selectedEdge = null;
    state.pendingPhoto = null;
    state.idEdited = false;
    refreshAll();
    return;
  }

  state.selected = null;
  state.selectedEdge = null;
  refreshAll();
}

async function connectClick(id) {
  if (!state.connectFrom) {
    state.connectFrom = id;
    renderHint();
    renderOverlay();
    return;
  }

  if (state.connectFrom === id) {
    state.connectFrom = null;
    renderHint();
    renderOverlay();
    return;
  }

  const from = state.connectFrom;
  const exists = (state.data.edges[from] || {})[id] !== undefined;

  if (exists) {
    toast("Those points are already connected.", "error");
  } else {
    await act(() => api("POST", "/admin/api/edges", { a: from, b: id }), `Connected ${nodeLabel(from)} and ${nodeLabel(id)}`);
  }

  state.connectFrom = id;
  renderHint();
}

window.addEventListener("keydown", event => {
  if (event.key !== "Escape") return;
  state.connectFrom = null;
  state.draft = null;
  state.selectedEdge = null;
  refreshAll();
});

/* ---------- Inspector ---------- */

function suggestId(f) {
  const prefix = `L${f.floor}${(f.block || "X").toUpperCase()}_`;
  let base;

  if (f.isPlace && f.type === "elevator") base = "Elevator";
  else if (f.isPlace && f.type === "stairs") base = "Stairs";
  else if (f.isPlace && f.label.trim()) base = f.label.replace(/[^A-Za-z0-9 ]/g, " ").split(/\s+/).filter(Boolean).map(w => w[0].toUpperCase() + w.slice(1)).join("").slice(0, 32);
  else base = "Corridor";

  let id = prefix + base;
  let n = 2;
  while (state.data.nodes[id]) id = `${prefix}${base}_${n++}`;
  return id;
}

function renderInspector() {
  const box = $("inspector");

  if (state.selectedEdge) return renderEdgeInspector(box);

  if (state.tool === "connect") {
    box.innerHTML = `<div class="insp-empty"><i class="fas fa-link"></i><h3>Connect points</h3>
      <p>${state.connectFrom ? `From <b>${esc(nodeLabel(state.connectFrom))}</b>. Click the next point.` : "Click a first point on the map."}</p>
      <p class="muted" style="margin-top:10px">Elevators and stairs need a link to their counterpart on the next level — switch level between clicks.</p></div>`;
    return;
  }

  const id = state.selected;
  const isNew = !!state.draft && !id;

  if (!id && !isNew) {
    box.innerHTML = `<div class="insp-empty"><i class="fas fa-hand-pointer"></i><h3>Nothing selected</h3>
      <p>Click a point on the floor plan to edit it, or choose <b>Add point</b> to create a new one.</p></div>`;
    return;
  }

  const node = isNew ? { x: state.draft.x, y: state.draft.y, floor: state.floor, block: "B", label: "" } : state.data.nodes[id];
  if (!node) { state.selected = null; return renderInspector(); }

  const place = isNew ? null : locationOf(id);
  const isPlace = isNew ? true : !!place;
  const type = place ? place.type : "office";
  const nodeId = isNew ? suggestId({ floor: node.floor, block: node.block, label: "", isPlace, type }) : id;
  const photo = state.pendingPhoto || (place && place.photo) || "";

  box.innerHTML = `
    <div class="panel-head"><h2><i class="fas fa-${isNew ? "circle-plus" : "location-dot"}"></i> ${isNew ? "New point" : "Edit point"}</h2></div>
    <form class="insp-body" id="nodeForm" autocomplete="off">
      <div class="field"><label for="fLabel">Name</label>
        <input class="input plain" id="fLabel" value="${esc(isNew ? "" : node.label)}" placeholder="e.g. Research Unit 8" required></div>

      <div class="row">
        <div class="field"><label for="fFloor">Level</label>
          <select class="input plain" id="fFloor">${FLOORS.map(f => `<option value="${f}" ${f === node.floor ? "selected" : ""}>Level ${f}</option>`).join("")}</select></div>
        <div class="field"><label for="fBlock">Block</label>
          <input class="input plain" id="fBlock" maxlength="2" value="${esc(node.block === "-" ? "" : node.block)}" placeholder="A–E"></div>
      </div>

      <div class="row">
        <div class="field"><label for="fX">X</label><input class="input plain" id="fX" type="number" value="${node.x}"></div>
        <div class="field"><label for="fY">Y</label><input class="input plain" id="fY" type="number" value="${node.y}"></div>
      </div>

      <div class="field"><label for="fId">ID ${isNew ? "" : "(fixed)"}</label>
        <input class="input plain" id="fId" value="${esc(nodeId)}" ${isNew ? "" : "readonly"}></div>

      <label class="switch-row">
        <input type="checkbox" id="fIsPlace" ${isPlace ? "checked" : ""}>
        <div><b>Searchable place</b><span>Shows in search, on the map and gets an info card. Turn off for plain corridor points.</span></div>
      </label>

      <div class="place-fields" id="placeFields" ${isPlace ? "" : "hidden"}>
        <div class="field"><label for="fType">Type</label>
          <select class="input plain" id="fType">${Object.entries(TYPES).map(([k, t]) => `<option value="${k}" ${k === type ? "selected" : ""}>${t.name}</option>`).join("")}</select></div>

        <div class="field"><label for="fDesc">Description</label>
          <textarea class="input plain" id="fDesc" maxlength="600" placeholder="What is here? Who is it for?">${esc(place ? place.description : "")}</textarea></div>

        <div class="row">
          <div class="field"><label for="fHours">Opening hours</label><input class="input plain" id="fHours" value="${esc(place ? place.hours : "")}" placeholder="Mon–Fri 8:30–16:30"></div>
          <div class="field"><label for="fPhone">Phone</label><input class="input plain" id="fPhone" value="${esc(place ? place.phone : "")}"></div>
        </div>

        <div class="field"><label for="fEmail">Email</label><input class="input plain" id="fEmail" type="email" value="${esc(place ? place.email : "")}"></div>
        <div class="field"><label for="fTags">Tags (comma separated)</label><input class="input plain" id="fTags" value="${esc(place ? (place.tags || []).join(", ") : "")}" placeholder="Wi-Fi, Printing"></div>
        <div class="field"><label for="fShort">Name on the map <small class="muted">(optional, for small rooms)</small></label><input class="input plain" id="fShort" maxlength="40" value="${esc(place ? place.shortLabel || "" : "")}" placeholder="Shorter text drawn inside the room"></div>
        <div class="field"><label for="fKeywords">Search keywords</label><input class="input plain" id="fKeywords" value="${esc(place ? place.keywords : "")}" placeholder="Extra words people might type"></div>

        <p class="note" id="photoSkip" ${placeNeedsPhoto({ type, label: node.label }) ? "hidden" : ""}><i class="fas fa-image"></i> No photo needed for stairs, lifts and toilets.</p>
        <div class="field" id="photoField" ${placeNeedsPhoto({ type, label: node.label }) ? "" : "hidden"}><span class="label">Photo</span>
          <div class="photo-box">
            <div class="photo-preview" id="photoPreview">${photo ? `<img src="${esc(photo)}" alt="">` : '<i class="fas fa-image"></i>'}</div>
            <div class="photo-actions">
              <button type="button" class="btn-ghost small" id="photoPick"><i class="fas fa-upload"></i> ${photo ? "Replace" : "Upload"}</button>
              ${photo ? '<button type="button" class="btn-ghost small danger" id="photoRemove"><i class="fas fa-trash"></i> Remove</button>' : ""}
              <input type="file" id="photoFile" accept="image/jpeg,image/png,image/webp" hidden>
            </div>
          </div>
        </div>
      </div>

      ${isNew ? "" : `
        <div class="section-label">Connections (${neighbours(id).length})</div>
        <ul class="links-list">
          ${neighbours(id).map(n => `<li><span>${esc(nodeLabel(n))} <small>L${state.data.nodes[n].floor}</small></span>
            <button type="button" data-unlink="${esc(n)}" title="Remove connection"><i class="fas fa-xmark"></i></button></li>`).join("") || '<li><span class="muted">Not connected yet</span></li>'}
        </ul>
        <button type="button" class="btn-ghost small" id="startConnect"><i class="fas fa-link"></i> Connect from here</button>`}

      <div class="insp-actions">
        <button class="btn-primary" type="submit"><i class="fas fa-floppy-disk"></i> ${isNew ? "Create point" : "Save changes"}</button>
        ${isNew ? '<button type="button" class="btn-ghost" id="cancelNew">Cancel</button>' : '<button type="button" class="btn-ghost danger" id="deleteNode" title="Delete point"><i class="fas fa-trash"></i></button>'}
      </div>
    </form>`;

  bindNodeForm(isNew, id);
}

function readForm() {
  return {
    label: $("fLabel").value.trim(),
    floor: Number($("fFloor").value),
    block: $("fBlock").value.trim().toUpperCase(),
    x: Number($("fX").value),
    y: Number($("fY").value),
    id: $("fId").value.trim(),
    isPlace: $("fIsPlace").checked,
    type: $("fType").value,
    description: $("fDesc").value,
    hours: $("fHours").value,
    phone: $("fPhone").value,
    email: $("fEmail").value,
    tags: $("fTags").value.split(",").map(t => t.trim()).filter(Boolean),
    keywords: $("fKeywords").value,
    shortLabel: $("fShort").value.trim()
  };
}

function bindNodeForm(isNew, id) {
  $("fIsPlace").onchange = () => { $("placeFields").hidden = !$("fIsPlace").checked; refreshSuggestion(); };

  // New points: keep the suggested ID in step with the form until the user edits it.
  function refreshSuggestion() {
    if (!isNew || state.idEdited) return;
    $("fId").value = suggestId(readForm());
  }
  if (isNew) {
    ["fLabel", "fFloor", "fBlock", "fType"].forEach(f => $(f).addEventListener("input", refreshSuggestion));
    $("fId").addEventListener("input", () => { state.idEdited = true; });
  }

  // Stairs, lifts and toilets don't need a photo.
  const syncPhotoField = () => {
    const needs = placeNeedsPhoto({ type: $("fType").value, label: $("fLabel").value });
    $("photoField").hidden = !needs;
    $("photoSkip").hidden = needs;
  };
  ["fType", "fLabel"].forEach(f => $(f).addEventListener("input", syncPhotoField));

  // Live preview of the position on the map.
  ["fX", "fY"].forEach(f => $(f).addEventListener("input", () => {
    const x = Number($("fX").value), y = Number($("fY").value);
    if (isNew) state.draft = { x, y };
    else { state.data.nodes[id].x = x; state.data.nodes[id].y = y; }
    renderOverlay();
  }));

  $("photoPick").onclick = () => $("photoFile").click();
  $("photoFile").onchange = async () => {
    const file = $("photoFile").files[0];
    if (!file) return;

    const dataUrl = await resizeImage(file);
    if (isNew || !locationOf(id)) {
      state.pendingPhoto = dataUrl;
      $("photoPreview").innerHTML = `<img src="${dataUrl}" alt="">`;
      toast("Photo will be saved with the place.");
    } else {
      act(() => api("POST", `/admin/api/locations/${id}/photo`, { dataUrl }), "Photo updated");
    }
  };

  const removePhoto = $("photoRemove");
  if (removePhoto) {
    removePhoto.onclick = () => {
      if (state.pendingPhoto) { state.pendingPhoto = null; renderInspector(); return; }
      act(() => api("DELETE", `/admin/api/locations/${id}/photo`), "Photo removed");
    };
  }

  if (isNew) {
    $("cancelNew").onclick = () => { state.draft = null; refreshAll(); };
  } else {
    $("deleteNode").onclick = () => {
      if (!confirm(`Delete “${nodeLabel(id)}” and all its connections? This cannot be undone.`)) return;
      state.selected = null;
      act(() => api("DELETE", `/admin/api/nodes/${id}`), "Point deleted");
    };

    $("startConnect").onclick = () => { state.connectFrom = id; setTool("connect"); };

    document.querySelectorAll("[data-unlink]").forEach(btn => {
      btn.onclick = () => act(() => api("DELETE", "/admin/api/edges", { a: id, b: btn.dataset.unlink }), "Connection removed");
    });
  }

  $("nodeForm").onsubmit = async event => {
    event.preventDefault();
    const f = readForm();

    if (!f.label) return toast("Please enter a name.", "error");
    if (!Number.isFinite(f.x) || !Number.isFinite(f.y)) return toast("Coordinates must be numbers.", "error");

    const targetId = isNew ? f.id : id;
    if (isNew && state.data.nodes[targetId]) return toast("That ID is already in use.", "error");

    const ok = await act(async () => {
      await api("PUT", `/admin/api/nodes/${targetId}`, { x: f.x, y: f.y, floor: f.floor, block: f.block, label: f.label });

      if (f.isPlace) {
        await api("PUT", `/admin/api/locations/${targetId}`, {
          label: f.label, type: f.type, description: f.description, hours: f.hours,
          phone: f.phone, email: f.email, tags: f.tags, keywords: f.keywords, shortLabel: f.shortLabel
        });
        if (state.pendingPhoto) await api("POST", `/admin/api/locations/${targetId}/photo`, { dataUrl: state.pendingPhoto });
      } else if (locationOf(targetId)) {
        if (!confirm("This will remove it from search and the map labels (the point stays for routing). Continue?")) return;
        await api("DELETE", `/admin/api/locations/${targetId}`);
      }
    }, isNew ? "Point created" : "Saved");

    if (ok) {
      state.selected = targetId;
      state.draft = null;
      state.pendingPhoto = null;
      if (f.floor !== state.floor) setFloor(f.floor, true);
      refreshAll();
    }
  };
}

function renderEdgeInspector(box) {
  const [a, b] = state.selectedEdge;
  const weight = (state.data.edges[a] || {})[b];

  box.innerHTML = `
    <div class="panel-head"><h2><i class="fas fa-link"></i> Connection</h2></div>
    <div class="insp-body">
      <ul class="links-list">
        <li><span>${esc(nodeLabel(a))} <small>L${state.data.nodes[a].floor}</small></span></li>
        <li><span>${esc(nodeLabel(b))} <small>L${state.data.nodes[b].floor}</small></span></li>
      </ul>
      <p class="muted">Route cost: ${weight ?? "—"}</p>
      <div class="insp-actions">
        <button class="btn-ghost danger" id="delEdge" style="flex:1;height:44px"><i class="fas fa-trash"></i> Remove connection</button>
        <button class="btn-ghost" id="closeEdge">Close</button>
      </div>
    </div>`;

  $("delEdge").onclick = () => { state.selectedEdge = null; act(() => api("DELETE", "/admin/api/edges", { a, b }), "Connection removed"); };
  $("closeEdge").onclick = () => { state.selectedEdge = null; refreshAll(); };
}

// Downscale uploads so photos stay small and fast to load.
function resizeImage(file, maxWidth = 1200) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = reject;
    reader.onload = () => {
      const image = new Image();
      image.onerror = reject;
      image.onload = () => {
        const scale = Math.min(1, maxWidth / image.width);
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(image.width * scale);
        canvas.height = Math.round(image.height * scale);
        canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL("image/jpeg", 0.85));
      };
      image.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

/* ---------- Places tab ---------- */

function healthCheck() {
  const { nodes, edges, locations } = state.data;
  const ids = Object.keys(nodes);
  const isolated = ids.filter(id => neighbours(id).length === 0);

  // Largest connected group of points; places outside it can't be routed to.
  const seen = new Set();
  let largest = new Set();
  ids.forEach(start => {
    if (seen.has(start)) return;
    const group = new Set([start]);
    const queue = [start];
    while (queue.length) {
      const cur = queue.pop();
      neighbours(cur).forEach(n => { if (!group.has(n)) { group.add(n); queue.push(n); } });
    }
    group.forEach(g => seen.add(g));
    if (group.size > largest.size) largest = group;
  });

  const unreachable = locations.filter(l => nodes[l.id] && !largest.has(l.id) && neighbours(l.id).length > 0);
  const orphans = locations.filter(l => !nodes[l.id]);
  const noPhoto = locations.filter(l => !l.photo && placeNeedsPhoto(l)).length;

  return { isolated, unreachable, orphans, noPhoto, edgeCount: Object.values(edges).reduce((s, e) => s + Object.keys(e).length, 0) / 2 };
}

function renderStats() {
  const { nodes, locations } = state.data;
  const h = healthCheck();
  const issues = h.isolated.length + h.unreachable.length + h.orphans.length;

  $("stats").innerHTML = [
    ["fa-circle-nodes", Object.keys(nodes).length, "Points"],
    ["fa-location-dot", locations.length, "Searchable places"],
    ["fa-link", h.edgeCount, "Connections"],
    ["fa-triangle-exclamation", issues, issues === 1 ? "Issue to fix" : "Issues to fix"]
  ].map(([icon, value, label]) => `<div class="stat"><i class="fas ${icon}"></i><div><strong>${value}</strong><span>${label}</span></div></div>`).join("");

  const items = [
    ...h.isolated.map(id => [id, `<b>${esc(nodeLabel(id))}</b> has no connections, so routes can’t reach it.`]),
    ...h.unreachable.map(l => [l.id, `<b>${esc(l.label)}</b> is cut off from the main walkway network.`])
  ];

  const box = $("health");
  box.className = "panel health " + (items.length ? "warn" : "ok");
  box.innerHTML = items.length
    ? `<h2><i class="fas fa-triangle-exclamation"></i> Route health: ${items.length} thing${items.length > 1 ? "s" : ""} to check</h2>
       <ul>${items.map(([id, text]) => `<li><span>${text}</span><button class="btn-ghost small" data-locate="${esc(id)}"><i class="fas fa-crosshairs"></i> Show on map</button></li>`).join("")}</ul>`
    : `<h2><i class="fas fa-circle-check"></i> Route health: every point is connected</h2>
       <p class="note">${h.noPhoto ? `${h.noPhoto} place${h.noPhoto > 1 ? "s have" : " has"} no photo yet.` : "All places have photos."}</p>`;

  box.querySelectorAll("[data-locate]").forEach(b => { b.onclick = () => locate(b.dataset.locate); });
}

function renderPlaces() {
  renderStats();

  const query = $("placeSearch").value.trim();
  const floor = $("placeFloor").value;
  const type = $("placeType").value;

  const inScope = state.data.locations.filter(l => (!floor || l.floor === floor) && (!type || l.type === type));
  // With a search, keep the best matches first; otherwise list by level, block and name.
  const rows = query
    ? searchPlaces(inScope, query)
    : inScope.sort((a, b) => a.floor.localeCompare(b.floor) || a.block.localeCompare(b.block) || a.label.localeCompare(b.label));

  $("placesBody").innerHTML = rows.map(l => {
    const t = TYPES[l.type] || TYPES.office;
    return `<tr>
      <td class="name">${esc(l.label)}<small>${esc(l.id)}</small></td>
      <td>L${esc(l.floor)}</td>
      <td>${esc(l.block)}</td>
      <td><span class="type-pill" style="background:${t.color}"><i class="fas ${t.icon}"></i>${t.name}</span></td>
      <td>${neighbours(l.id).length}</td>
      <td>${l.photo ? '<i class="fas fa-circle-check yes"></i>' : placeNeedsPhoto(l) ? '<i class="fas fa-circle-minus no"></i>' : '<span class="muted" title="No photo needed">—</span>'}</td>
      <td><button class="btn-ghost small" data-locate="${esc(l.id)}"><i class="fas fa-crosshairs"></i> Edit on map</button>
          <button class="btn-ghost small danger" data-remove="${esc(l.id)}" title="Delete point and place"><i class="fas fa-trash"></i></button></td>
    </tr>`;
  }).join("") || '<tr class="empty-row"><td colspan="7">No places match.</td></tr>';

  $("placesBody").querySelectorAll("[data-locate]").forEach(b => { b.onclick = () => locate(b.dataset.locate); });
  $("placesBody").querySelectorAll("[data-remove]").forEach(b => {
    b.onclick = () => {
      const id = b.dataset.remove;
      if (!confirm(`Delete “${nodeLabel(id)}” and all its connections? This cannot be undone.`)) return;
      if (state.selected === id) state.selected = null;
      act(() => api("DELETE", `/admin/api/nodes/${id}`), "Place deleted");
    };
  });
}

function locate(id) {
  const node = state.data.nodes[id];
  if (!node) return;

  state.selected = id;
  state.selectedEdge = null;
  state.draft = null;
  state.tool = "select";
  document.querySelectorAll(".tool").forEach(t => t.classList.toggle("active", t.dataset.tool === "select"));
  showTab("editor");

  const go = () => { focusNode(id); renderInspector(); renderHint(); };
  if (node.floor !== state.floor) setFloor(node.floor, true, () => setTimeout(go, 30));
  else go();
}

["placeSearch", "placeFloor", "placeType"].forEach(id => $(id).addEventListener("input", renderPlaces));

$("placeFloor").innerHTML = '<option value="">All levels</option>' + FLOORS.map(f => `<option value="${f}">Level ${f}</option>`).join("");
$("placeType").innerHTML = '<option value="">All types</option>' + Object.entries(TYPES).map(([k, t]) => `<option value="${k}">${t.name}</option>`).join("");

$("addPlaceBtn").onclick = () => {
  showTab("editor");
  setTool("add");
  toast("Click the floor plan where the new place is.");
};

/* ---------- Settings ---------- */

$("pwForm").onsubmit = async event => {
  event.preventDefault();
  const error = $("pwError");
  error.hidden = true;

  if ($("pwNew").value !== $("pwConfirm").value) {
    error.textContent = "The new passwords don’t match.";
    error.hidden = false;
    return;
  }

  try {
    await api("POST", "/admin/api/password", { current: $("pwCurrent").value, next: $("pwNew").value });
    $("pwForm").reset();
    toast("Password updated");
  } catch (err) {
    error.textContent = err.message;
    error.hidden = false;
  }
};

/* ---------- Reported issues ---------- */

const ISSUE_ICONS = {
  out_of_service: "fa-ban", maintenance: "fa-screwdriver-wrench", closed: "fa-lock",
  blocked: "fa-road-barrier", hazard: "fa-triangle-exclamation", other: "fa-circle-exclamation"
};

let adminIssues = [];
let issueKinds = {};
let issueFilter = "active";

function agoText(ts) {
  const minutes = Math.max(1, Math.round((Date.now() - ts) / 60000));
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 24 ? `${hours} h ago` : `${Math.round(hours / 24)} d ago`;
}

function leftText(ts) {
  if (!ts) return "until resolved";
  const minutes = Math.round((ts - Date.now()) / 60000);
  if (minutes <= 0) return "expired";
  if (minutes < 60) return `${minutes} min left`;
  const hours = Math.round(minutes / 60);
  return hours < 24 ? `${hours} h left` : `${Math.round(hours / 24)} d left`;
}

async function loadAdminIssues() {
  try {
    const data = await api("GET", "/admin/api/issues");
    adminIssues = data.issues;
    issueKinds = data.kinds;
    renderIssues();
  } catch (err) {
    toast(err.message, "error");
  }
}

function renderIssues() {
  const active = adminIssues.filter(i => i.active);
  const review = active.filter(i => i.status === "reported");

  $("issueBadge").textContent = review.length;
  $("issueBadge").hidden = review.length === 0;

  $("issueStats").innerHTML = [
    ["fa-hourglass-half", review.length, "Need review"],
    ["fa-ban", active.filter(i => i.status === "confirmed").length, "Confirmed & active"],
    ["fa-users", active.reduce((s, i) => s + i.reports, 0), "Visitor reports"],
    ["fa-circle-check", adminIssues.length - active.length, "Closed recently"]
  ].map(([icon, value, label]) => `<div class="stat"><i class="fas ${icon}"></i><div><strong>${value}</strong><span>${label}</span></div></div>`).join("");

  const shown = adminIssues.filter(i =>
    issueFilter === "active" ? i.active : issueFilter === "review" ? i.active && i.status === "reported" : !i.active);

  $("issueList").innerHTML = shown.map(issue => {
    const place = state.data.nodes[issue.locationId];
    return `<article class="issue-card ${issue.status}${issue.active ? "" : " closed"}" data-id="${issue.id}">
      <div class="ic-icon"><i class="fas ${ISSUE_ICONS[issue.kind]}"></i></div>
      <div class="ic-main">
        <div class="ic-title"><b>${esc(issue.label)}</b><small>${place ? `Level ${place.floor}` : ""} · ${esc(issue.kindLabel)}</small></div>
        <div class="ic-pills">
          <span class="pill ${issue.status}">${issue.status === "reported" ? "Needs review" : issue.status}${issue.autoConfirmed ? " (auto)" : ""}</span>
          <span class="pill">${issue.source === "admin" ? "Staff" : `${issue.reports} visitor report${issue.reports === 1 ? "" : "s"}`}</span>
          ${issue.fixedVotes ? `<span class="pill good">${issue.fixedVotes} say it's fixed</span>` : ""}
          ${issue.blocking ? '<span class="pill">Blocks routes when confirmed</span>' : ""}
        </div>
        <div class="ic-meta">First reported ${agoText(issue.createdAt)}${issue.active ? ` · ${leftText(issue.expiresAt)}` : ""}${issue.resolvedBy ? ` · closed by ${esc(issue.resolvedBy)}` : ""}</div>
        ${issue.note ? `<div class="ic-note">“${esc(issue.note)}”</div>` : ""}
        <input class="input plain ic-admin-note" placeholder="Internal note (not shown to visitors)" value="${esc(issue.adminNote)}" maxlength="280">
      </div>
      <div class="ic-actions">
        ${issue.status === "reported" && issue.active ? `<button class="btn-primary compact" data-act="confirm"><i class="fas fa-check"></i> Confirm</button><button class="btn-ghost small" data-act="dismiss">Dismiss</button>` : ""}
        ${issue.status === "confirmed" && issue.active ? `<button class="btn-primary compact" data-act="resolve"><i class="fas fa-circle-check"></i> Resolved</button>
          <button class="btn-ghost small" data-act="extend">+24 h</button>
          ${issue.expiresAt ? '<button class="btn-ghost small" data-act="forever">No expiry</button>' : ""}` : ""}
        ${!issue.active ? '<button class="btn-ghost small" data-act="reopen"><i class="fas fa-rotate-left"></i> Reopen</button>' : ""}
        <button class="btn-ghost small danger" data-act="delete" title="Delete"><i class="fas fa-trash"></i></button>
      </div>
    </article>`;
  }).join("") || `<div class="insp-empty"><i class="fas fa-circle-check"></i><h3>Nothing here</h3><p>${issueFilter === "closed" ? "No closed reports yet." : "No problems are being reported right now."}</p></div>`;

  $("issueList").querySelectorAll(".issue-card").forEach(card => {
    const id = card.dataset.id;
    const patch = (body, message) => act(async () => { await api("PATCH", `/admin/api/issues/${id}`, body); await loadAdminIssues(); }, message);

    card.querySelectorAll("[data-act]").forEach(btn => {
      btn.onclick = () => {
        const actions = {
          confirm: () => patch({ status: "confirmed" }, "Confirmed — routes will avoid it"),
          dismiss: () => patch({ status: "dismissed" }, "Dismissed"),
          resolve: () => patch({ status: "resolved" }, "Marked as resolved"),
          extend: () => patch({ extendHours: 24 }, "Extended by a day"),
          forever: () => patch({ noExpiry: true }, "Will stay until you resolve it"),
          reopen: () => patch({ status: "confirmed" }, "Reopened"),
          delete: () => confirm("Delete this report permanently?") && act(async () => { await api("DELETE", `/admin/api/issues/${id}`); await loadAdminIssues(); }, "Deleted")
        };
        actions[btn.dataset.act]();
      };
    });

    const note = card.querySelector(".ic-admin-note");
    note.onchange = () => patch({ adminNote: note.value }, "Note saved");
  });
}

document.querySelectorAll("#issueFilters button").forEach(btn => {
  btn.onclick = () => {
    issueFilter = btn.dataset.filter;
    document.querySelectorAll("#issueFilters button").forEach(b => b.classList.toggle("active", b === btn));
    renderIssues();
  };
});

function fillIssueForm() {
  const nodes = Object.entries(state.data.nodes)
    .map(([id, n]) => ({ id, label: n.label, floor: n.floor, place: !!locationOf(id) }))
    .sort((a, b) => Number(b.place) - Number(a.place) || a.floor - b.floor || a.label.localeCompare(b.label));

  $("issuePlace").innerHTML = '<option value="">Choose a place…</option>' +
    nodes.map(n => `<option value="${esc(n.id)}">${esc(n.label)} · L${n.floor}${n.place ? "" : " (point)"}</option>`).join("");
  $("issueKind").innerHTML = Object.entries(issueKinds).map(([k, v]) => `<option value="${k}">${esc(v.label)}</option>`).join("");
}

$("issueForm").onsubmit = async event => {
  event.preventDefault();

  await act(async () => {
    await api("POST", "/admin/api/issues", {
      locationId: $("issuePlace").value,
      kind: $("issueKind").value,
      note: $("issueNote").value,
      hours: Number($("issueHours").value)
    });
    $("issueNote").value = "";
    await loadAdminIssues();
  }, "Warning published");
};

setInterval(() => { if (!document.hidden) loadAdminIssues(); }, 30000);

/* ---------- Administrators ---------- */

let adminNames = [];
let me = "";

function renderAdmins() {
  $("adminList").innerHTML = adminNames.map(name => {
    const mine = name.toLowerCase() === me.toLowerCase();
    return `<li><span><i class="fas fa-user-shield"></i> ${esc(name)} ${mine ? '<small>(you)</small>' : ""}</span>
      ${mine ? "" : `<button type="button" data-reset="${esc(name)}" title="Set a new password"><i class="fas fa-key"></i></button>
      <button type="button" data-remove-admin="${esc(name)}" title="Remove admin"><i class="fas fa-trash"></i></button>`}</li>`;
  }).join("");

  $("meName").textContent = `Sign out (${me})`;

  $("adminList").querySelectorAll("[data-reset]").forEach(btn => {
    btn.onclick = async () => {
      const password = prompt(`New password for ${btn.dataset.reset} (min. 8 characters):`);
      if (!password) return;
      await adminAction(() => api("POST", `/admin/api/admins/${encodeURIComponent(btn.dataset.reset)}/password`, { password }), "Password reset — they have been signed out");
    };
  });

  $("adminList").querySelectorAll("[data-remove-admin]").forEach(btn => {
    btn.onclick = async () => {
      if (!confirm(`Remove admin “${btn.dataset.removeAdmin}”? They will be signed out immediately.`)) return;
      await adminAction(() => api("DELETE", `/admin/api/admins/${encodeURIComponent(btn.dataset.removeAdmin)}`), "Admin removed");
    };
  });
}

async function adminAction(task, message) {
  try {
    ({ admins: adminNames, me } = await task());
    renderAdmins();
    toast(message);
    return true;
  } catch (err) {
    toast(err.message, "error");
    return false;
  }
}

$("addAdminForm").onsubmit = async event => {
  event.preventDefault();
  const username = $("newAdminName").value.trim();
  const password = $("newAdminPass").value;

  if (await adminAction(() => api("POST", "/admin/api/admins", { username, password }), `Added ${username}`)) {
    $("addAdminForm").reset();
  }
};

/* ---------- Boot ---------- */

function refreshAll() {
  renderPlan();
  renderOverlay();
  renderInspector();
  renderHint();
  if (!$("tab-places").hidden) renderPlaces();
}

(async function init() {
  try {
    await api("GET", "/admin/api/data");
  } catch (err) {
    toast(err.message, "error");
  }

  try {
    state.plans = await fetch("/api/plans").then(r => r.json());
  } catch (err) {
    state.plans = {};
  }

  try {
    ({ admins: adminNames, me } = await api("GET", "/admin/api/admins"));
    renderAdmins();
  } catch (err) {
    toast(err.message, "error");
  }

  await loadAdminIssues();
  fillIssueForm();

  renderHint();
  setFloor(state.floor);
  renderPlaces();
})();


/* ---------- QR codes ---------- */

const qrEsc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

async function loadQr() {
  try {
    const data = await api("GET", "/admin/api/qr");
    $("qrBase").value = data.baseUrl;
    $("qrBase").placeholder = data.effectiveBase;
    $("qrBaseNote").textContent = data.baseUrl ? "" : `Using ${data.effectiveBase} (this server). Set the real address before printing.`;

    $("qrTable").innerHTML = `<thead><tr><th>Code</th><th>Block</th><th>Level</th><th>Starting point (node)</th><th>Link</th><th></th></tr></thead><tbody>` +
      data.codes.map(c => `<tr>
        <td><strong>${qrEsc(c.id)}</strong>${c.error ? `<div class="hint" style="color:#b91c1c">${qrEsc(c.error)}</div>` : ""}</td>
        <td>${qrEsc(c.block)}</td><td>${c.floor}</td>
        <td><select data-qr="${qrEsc(c.id)}">${c.candidates.map(n =>
          `<option value="${qrEsc(n.id)}" ${n.id === c.nodeId ? "selected" : ""}>${qrEsc(n.label)} (${qrEsc(n.id)})</option>`).join("")}</select>
          ${c.custom ? `<button class="tool" data-reset="${qrEsc(c.id)}" title="Back to automatic">Reset</button>` : ""}</td>
        <td><a href="${qrEsc(c.url)}" target="_blank" rel="noopener">${qrEsc(c.url)}</a></td>
        <td><a class="tool" href="/admin/api/qr/${qrEsc(c.id)}/image.png">PNG</a>
            <a class="tool" href="/admin/api/qr/${qrEsc(c.id)}/image.svg">SVG</a>
            <a class="tool" href="/admin/api/qr-sheet?ids=${qrEsc(c.id)}" target="_blank">Print</a></td>
      </tr>`).join("") + "</tbody>";

    $("qrTable").querySelectorAll("select[data-qr]").forEach(sel => sel.onchange = async () => {
      try { await api("PUT", "/admin/api/qr/" + sel.dataset.qr, { nodeId: sel.value }); toast("Saved."); loadQr(); }
      catch (err) { toast(err.message, "error"); loadQr(); }
    });
    $("qrTable").querySelectorAll("[data-reset]").forEach(b => b.onclick = async () => {
      await api("DELETE", "/admin/api/qr/" + b.dataset.reset); loadQr();
    });
  } catch (err) { toast(err.message, "error"); }
}

$("qrBaseForm").onsubmit = async e => {
  e.preventDefault();
  try { await api("PUT", "/admin/api/qr-settings", { baseUrl: $("qrBase").value }); toast("Saved."); loadQr(); }
  catch (err) { toast(err.message, "error"); }
};
