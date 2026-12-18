// Image floor plans, only for levels without a designed (vector) plan in /api/plans.
const FLOOR_MAPS = {};

const FLOOR_LABELS = {
  "1": "Level 1 (Block A - E)",
  "2": "Level 2 (Block A - E)",
  "3": "Level 3 (Block A - E)",
  "4": "Level 4 (Block A - E)",
  "5": "Level 5 (Block B - E)"
};

// Loaded from /api/locations at startup (managed in the admin panel).
let LOCATIONS = [];

const MAX_SEARCH_RESULTS = 12;
const PIXELS_PER_METER = 8;

const state = {
  mapFilter: "all",
  routeFloors: new Set(Object.keys(FLOOR_LABELS)),
  routeGenerated: false,
  directionsVisible: true,
  mapVisible: true,
  accessibility: false,
  voice: false,
  nodes: {},
  plans: {},          // designed vector plans per level (from /api/plans)
  picked: { start: "", end: "" },   // locations chosen in the search boxes
  lastPick: ""
};

const $ = id => document.getElementById(id);

function escapeHtml(text) {
  const div = document.createElement("div");
  div.textContent = text;
  return div.innerHTML;
}

/* ---------- Setup ---------- */

document.addEventListener("click", event => {
  if (!event.target.closest(".search-wrapper")) hideAllSearchResults();
});

window.addEventListener("DOMContentLoaded", async () => {
  enableAllFloorButtons();
  setActiveFloorButton("all");

  try {
    [state.nodes, LOCATIONS, state.plans] = await Promise.all([
      fetch("/nodes").then(r => r.json()),
      fetch("/api/locations").then(r => r.json()),
      fetch("/api/plans").then(r => r.json()).catch(() => ({}))
    ]);
  } catch (err) {
    console.error("Could not load map data:", err);
  }
  const placeCount = $("placeCount");
  if (placeCount && LOCATIONS.length) placeCount.textContent = `${LOCATIONS.length} places`;
  renderInitialFloorMaps();
  applyScannedQr();

  document.querySelectorAll('input[name="routePreference"]').forEach(radio => {
    radio.addEventListener("change", () => {
      document.querySelectorAll(".route-choice").forEach(el => el.classList.remove("active"));
      radio.closest(".route-choice").classList.add("active");
      updatePrefHint();
    });
  });
  updatePrefHint();
});

const PREF_HINTS = {
  any: "Shortest time. May use stairs or the elevator.",
  stairs: "Uses stairs between floors. Not step-free.",
  elevator: "Uses the elevator between floors. Step-free."
};

function updatePrefHint() {
  const hint = $("prefHint");
  const chosen = document.querySelector('input[name="routePreference"]:checked');
  if (!hint || !chosen) return;
  hint.textContent = state.accessibility
    ? "Accessibility Mode is on: step-free routes using the elevator only."
    : PREF_HINTS[chosen.value];
}

/* ---------- Form messages ---------- */

// Shows a problem right above the form fields (the directions panel can be off-screen on phones).
function showFormError(message, fieldId) {
  const box = $("formError");
  box.innerHTML = `<i class="fas fa-triangle-exclamation" aria-hidden="true"></i> <span>${escapeHtml(message)}</span>`;
  box.hidden = false;
  document.querySelectorAll(".field.invalid").forEach(f => f.classList.remove("invalid"));
  if (fieldId) {
    const input = $(fieldId);
    input.closest(".field").classList.add("invalid");
    input.focus({ preventScroll: false });
  }
}

function clearFormError() {
  const box = $("formError");
  if (box) box.hidden = true;
  document.querySelectorAll(".field.invalid").forEach(f => f.classList.remove("invalid"));
}

/* ---------- Choose a location on the map ---------- */

function pickOnMap(type) {
  state.pickTarget = type;
  hideAllSearchResults();
  clearFormError();

  const word = type === "start" ? "start" : "destination";
  const banner = $("pickBanner");
  banner.innerHTML = `<i class="fas fa-hand-pointer" aria-hidden="true"></i>
    <span><strong>Choose your ${word} on the map.</strong> Pick a level, tap a room, then press <b>${type === "start" ? "Start here" : "Go here"}</b>.</span>
    <button type="button" onclick="cancelPickOnMap()">Cancel</button>`;
  banner.dataset.type = type;
  banner.hidden = false;

  state.mapVisible = true;
  applyMapVisibility();
  // No level open yet (or the building overview): jump to the first level so rooms can be tapped.
  if (state.mapFilter === "all" || (state.routeGenerated && !state.routeFloors.has(state.mapFilter))) {
    if (state.routeGenerated) resetFloorButtonsBeforeRoute();
    filterFloorMap("1", true);
  }
  document.querySelector(".maps-panel").scrollIntoView({ behavior: "smooth", block: "start" });
}

function cancelPickOnMap() {
  state.pickTarget = "";
  $("pickBanner").hidden = true;
}

/* ---------- Toggles ---------- */

function toggleDirections() {
  state.directionsVisible = !state.directionsVisible;
  applyDirectionsVisibility();
}

function applyDirectionsVisibility() {
  $("directionsSection").style.display = state.directionsVisible ? "block" : "none";
  $("toggleDirectionsBtn").innerHTML = state.directionsVisible
    ? `<i class="fas fa-list"></i> Hide Walking Directions`
    : `<i class="fas fa-list"></i> Show Walking Directions`;
}

function toggleMap() {
  state.mapVisible = !state.mapVisible;
  applyMapVisibility();
}

function applyMapVisibility() {
  $("mapsContainer").style.display = state.mapVisible ? "block" : "none";
  $("toggleMapBtn").innerHTML = state.mapVisible
    ? `<i class="fas fa-map"></i> Hide Map`
    : `<i class="fas fa-map"></i> Show Map`;
}

function setChip(id, icon, label, on) {
  const chip = $(id);
  chip.innerHTML = `<i class="fas ${icon}"></i> ${label}: ${on ? "ON" : "OFF"}`;
  chip.classList.toggle("on", on);
  chip.setAttribute("aria-pressed", on);
}

function swapLocations() {
  ["Search", ""].forEach(suffix => {
    const a = $("start" + suffix);
    const b = $("end" + suffix);
    [a.value, b.value] = [b.value, a.value];
  });
  [state.picked.start, state.picked.end] = [state.picked.end, state.picked.start];
  clearFormError();
  resetFloorButtonsBeforeRoute();
}

const A11Y_KEY = "kict.accessibility";

function setAccessibility(on, save = true) {
  state.accessibility = on;
  document.body.classList.toggle("accessibility-mode", on);

  setChip("accessibilityBtn", "fa-wheelchair", "Accessibility Mode", on);
  renderContrast();
  updatePrefHint();

  if (on) {
    // Accessible routes avoid stairs, so lock the preference to elevator.
    const elevator = document.querySelector('input[name="routePreference"][value="elevator"]');
    elevator.checked = true;
    elevator.dispatchEvent(new Event("change"));
  }

  if (save) {
    try { localStorage.setItem(A11Y_KEY, on ? "1" : "0"); } catch { /* private mode: just don't remember */ }
  }
}

const toggleAccessibilityMode = () => setAccessibility(!state.accessibility);

// Remember the choice between visits; with no saved choice, follow the device's high-contrast setting.
function restoreAccessibility() {
  let saved = null;
  try { saved = localStorage.getItem(A11Y_KEY); } catch { /* storage unavailable */ }

  if (saved === "1") setAccessibility(true, false);
  else if (saved === null && window.matchMedia("(prefers-contrast: more)").matches) setAccessibility(true, false);
}

function toggleVoice() {
  state.voice = !state.voice;
  setChip("voiceBtn", "fa-volume-up", "Voice Navigation", state.voice);

  if (!state.voice && "speechSynthesis" in window) window.speechSynthesis.cancel();
}

function speakDirections(steps) {
  if (!state.voice || !("speechSynthesis" in window)) return;

  window.speechSynthesis.cancel();

  steps.forEach(step => 
    window.speechSynthesis.speak(
      new SpeechSynthesisUtterance(step)
    )
  );
}

/* ---------- Location search ---------- */

function searchLocation(type) {
  $(type).value = "";
  state.picked[type] = "";

  // Forgiving search (see search.js): "lt1", "lt 1", "lecture theatre 1" all find ICT LT1.
  const matched = searchPlaces(LOCATIONS, $(type + "Search").value);

  renderSearchResults(type, matched);
}

function showSearchResults(type) {
  searchLocation(type);
}

function renderSearchResults(type, locations) {
  const box = $(type + "Results");
  box.innerHTML = "";

  if (locations.length === 0) {
    box.innerHTML = `<div class="search-result-item no-result">No matching location found</div>`;
  }

  locations.slice(0, MAX_SEARCH_RESULTS).forEach(location => {
    const item = document.createElement("div");
    item.className = "search-result-item";
    item.innerHTML = `
      <strong>${escapeHtml(location.label)}</strong>
      <span>Level ${location.floor}, Block ${location.block}</span>
    `;
    item.onclick = () => selectLocation(type, location);
    box.appendChild(item);
  });

  box.style.display = "block";
}

function selectLocation(type, location) {
  $(type + "Search").value = location.label;
  $(type).value = location.id;
  $(type + "Results").style.display = "none";
  clearFormError();
  cancelPickOnMap();

  state.picked[type] = location.id;
  state.lastPick = type;

  resetFloorButtonsBeforeRoute();
  filterFloorMap(location.floor, true);   // show the level the room is on
}

function hideAllSearchResults() {
  document.querySelectorAll(".search-results").forEach(box => {
    box.style.display = "none";
  });
}

/* ---------- Floor selector ---------- */

function resetFloorButtonsBeforeRoute() {
  hideRouteSummary();
  state.routeGenerated = false;
  state.routeFloors = new Set(Object.keys(FLOOR_LABELS));
  state.mapFilter = "all";

  enableAllFloorButtons();
  setActiveFloorButton("all");
  renderInitialFloorMaps();
}

function enableAllFloorButtons() {
  document.querySelectorAll(".floor-side-btn").forEach(button => {
    button.disabled = false;
    button.classList.remove("disabled-floor");
  });
}

function updateAvailableFloorButtons(routeFloors) {
  state.routeGenerated = true;
  state.routeFloors = new Set(routeFloors);

  document.querySelectorAll(".floor-side-btn").forEach(button => {
    const floor = button.dataset.floor;
    const enabled = floor === "all" || state.routeFloors.has(floor);

    button.disabled = !enabled;
    button.classList.toggle("disabled-floor", !enabled);
  });
}

function setActiveFloorButton(floor) {
  document.querySelectorAll(".floor-side-btn").forEach(btn => {
    btn.classList.toggle("active", btn.dataset.floor === floor);
    btn.setAttribute("aria-pressed", btn.dataset.floor === floor);
  });
  moveFloorThumb();
}

// The coloured pill under the level buttons slides to the active level.
function moveFloorThumb() {
  const bar = document.querySelector(".floor-bar.has-thumb");
  const active = bar && bar.querySelector(".floor-side-btn.active");
  if (!active || !bar.offsetWidth) return;

  const thumb = bar.querySelector(".floor-thumb");
  thumb.style.width = active.offsetWidth + "px";
  thumb.style.transform = `translateX(${active.offsetLeft}px)`;
  thumb.dataset.floor = active.dataset.floor;
  thumb.classList.add("ready");
}

const floorBar = document.querySelector(".floor-bar.has-thumb");
if (floorBar) new ResizeObserver(moveFloorThumb).observe(floorBar);
if (document.fonts) document.fonts.ready.then(moveFloorThumb);

// Called by the level buttons: switches with a transition.
const changeLevel = floor => filterFloorMap(floor, true);

const LEVEL_FADE_MS = 160;
let levelTimer = 0;

// Shows the chosen level. With `animate`, the old level fades out and the new one slides in
// from below (going up) or above (going down).
function filterFloorMap(floor, animate = false) {
  if (state.routeGenerated && floor !== "all" && !state.routeFloors.has(floor)) return;

  const previous = state.mapFilter;
  state.mapFilter = floor;
  setActiveFloorButton(floor);

  // "all" is the animated building overview; each level's plan only shows under its own button.
  const maps = [...document.querySelectorAll(".map-wrapper")];
  const shows = map => map.dataset.floor === floor;
  const apply = () => maps.forEach(map => {
    map.style.display = shows(map) ? "block" : "none";
    map.classList.remove("leaving");
  });

  clearTimeout(levelTimer);
  maps.forEach(map => map.classList.remove("leaving", "enter-up", "enter-down", "enter-fade"));

  const leaving = maps.filter(map => map.style.display !== "none" && !shows(map));
  const entering = maps.filter(map => shows(map) && map.style.display === "none");

  if (!animate || (!leaving.length && !entering.length)) return apply();

  leaving.forEach(map => map.classList.add("leaving"));

  levelTimer = setTimeout(() => {
    apply();

    const direction = floor !== "all" && previous !== "all" ? Math.sign(Number(floor) - Number(previous)) : 0;
    const motion = direction > 0 ? "enter-up" : direction < 0 ? "enter-down" : "enter-fade";

    entering.forEach((map, i) => {
      map.style.setProperty("--i", i);
      map.classList.add(motion);
    });
    flashLevel(floor);
  }, leaving.length ? LEVEL_FADE_MS : 0);
}

// A brief label in the middle of the map announcing the level.
function flashLevel(floor) {
  const panel = document.querySelector(".maps-panel");
  let badge = $("levelFlash");

  if (!badge) {
    badge = document.createElement("div");
    badge.id = "levelFlash";
    badge.className = "level-flash";
    panel.appendChild(badge);
  }

  badge.textContent = floor === "all" ? "Whole building" : FLOOR_LABELS[floor] || "Level " + floor;
  badge.dataset.floor = floor;
  badge.classList.remove("show");
  void badge.offsetWidth;
  badge.classList.add("show");
}

/* ---------- Map rendering ---------- */

function createMapWrapper(floorKey) {
  const wrapper = document.createElement("div");
  wrapper.className = "map-wrapper";
  wrapper.dataset.floor = floorKey;

  const title = document.createElement("div");
  title.className = "map-title";
  title.textContent = FLOOR_LABELS[floorKey] || `Level ${floorKey}`;
  wrapper.appendChild(title);

  return wrapper;
}

function createCanvas(wrapper, route) {
  return createMapViewer(wrapper, wrapper.dataset.floor, route);
}

// The overview card, shown under the "Building" button.
function addOverviewWrapper(container) {
  const wrapper = document.createElement("div");
  wrapper.className = "map-wrapper overview-wrapper";
  wrapper.dataset.floor = "all";
  wrapper.innerHTML = `<div class="map-title">KICT building · top view</div>`;
  container.appendChild(wrapper);
  renderOverview(wrapper);
}

function renderInitialFloorMaps() {
  const container = $("mapsContainer");
  container.innerHTML = "";
  addOverviewWrapper(container);

  Object.keys(FLOOR_LABELS).forEach(floorKey => {
    const wrapper = createMapWrapper(floorKey);
    container.appendChild(wrapper);

    if (!FLOOR_MAPS[floorKey] && !state.plans[floorKey]) {
      wrapper.insertAdjacentHTML("beforeend", `
        <div class="map-unavailable">
          <strong>${FLOOR_LABELS[floorKey]} map is not available yet.</strong><br>
          This floor is shown for future system expansion.
        </div>`);
      return;
    }

    drawMap(createCanvas(wrapper), FLOOR_MAPS[floorKey]);
  });

  filterFloorMap(state.mapFilter);
}

function renderFloorMaps(path, nodes) {
  const container = $("mapsContainer");
  container.innerHTML = "";
  addOverviewWrapper(container);

  getFloorsFromRoute(path, nodes).forEach(floorKey => {
    const wrapper = createMapWrapper(floorKey);
    container.appendChild(wrapper);

    drawMap(createCanvas(wrapper, { path, nodes }), FLOOR_MAPS[floorKey]);
  });

  filterFloorMap(state.mapFilter);

  container.querySelectorAll(".map-wrapper").forEach(map => map.classList.add("enter-fade"));
}

function drawMessage(canvas, text, color) {
  const ctx = canvas.getContext("2d");
  canvas.width = 1200;
  canvas.height = 500;

  ctx.fillStyle = "#f8f9fa";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = color;
  ctx.font = "bold 20px Arial";
  ctx.fillText(text, 30, 60);
}

// Draws the floor plan. Markers and the route overlay are added by the map viewer.
function drawMap(canvas, mapFile) {
  // Levels with a designed plan are drawn as vector art by the map viewer; the canvas only sets the size.
  const plan = state.plans[canvas.closest(".map-wrapper").dataset.floor];
  if (plan) {
    canvas.width = plan.size[0];
    canvas.height = plan.size[1];
    canvas.dispatchEvent(new Event("mapready"));
    return;
  }

  if (!mapFile) {
    drawMessage(canvas, "Map is not available yet for this floor.", "#6c757d");
    return;
  }

  const ctx = canvas.getContext("2d");
  const img = new Image();

  img.onload = () => {
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    ctx.drawImage(img, 0, 0);

    canvas.dispatchEvent(new Event("mapready"));
  };

  img.onerror = () => drawMessage(canvas, "Map image not found: " + mapFile, "#dc3545");
  img.src = mapFile;

  // Developer helper: click the map to read pixel coordinates for nodes.json.
  canvas.onclick = event => {
    const rect = canvas.getBoundingClientRect();
    const x = Math.round((event.clientX - rect.left) * (canvas.width / rect.width));
    const y = Math.round((event.clientY - rect.top) * (canvas.height / rect.height));
    console.log(`Map coordinates: "x": ${x}, "y": ${y}`);
  };
}

/* ---------- Routing ---------- */

function showOutput(html) {
  $("output").innerHTML = html;
}

async function findRoute() {
  const start = $("start").value;
  const end = $("end").value;
  const chosen = document.querySelector('input[name="routePreference"]:checked');
  const preference = state.accessibility ? "elevator" : (chosen ? chosen.value : "any");

  clearFormError();

  if (!start || !end) {
    const missing = !start ? "start" : "end";
    const typed = $(missing + "Search").value.trim();
    showFormError(
      typed
        ? `Please pick "${typed}" from the list of results, or choose it on the map.`
        : `Please choose your ${missing === "start" ? "start location" : "destination"}.`,
      missing + "Search");
    resetFloorButtonsBeforeRoute();
    return;
  }

  if (start === end) {
    showFormError("Start and destination are the same. Please choose two different places.", "endSearch");
    resetFloorButtonsBeforeRoute();
    return;
  }

  showOutput('<i class="fas fa-spinner fa-spin"></i> Finding route…');

  try {
    const res = await fetch("/route", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ start, end, preference, accessibility: state.accessibility })
    });

    const data = await res.json();

    if (data.error || !data.path || data.path.length < 2) {
      showOutput('<i class="fas fa-circle-xmark"></i> ' + escapeHtml(data.error || "No route found for this preference."));
      resetFloorButtonsBeforeRoute();
      return;
    }

    // Open the level the route starts on; the other levels are one tap away.
    const routeFloors = getFloorsFromRoute(data.path, data.nodes);
    state.mapFilter = routeFloors[0];
    state.picked = { start: "", end: "" };
    updateAvailableFloorButtons(routeFloors);
    setActiveFloorButton(state.mapFilter);

    const steps = buildSteps(data.path, data.nodes);
    renderTextRoute(steps, data.preference, data);
    renderRouteSummary(data.path, data.nodes, steps, data.alternatives || []);
    renderFloorMaps(data.path, data.nodes);
    speakDirections([...routeNoticesSpoken(data), ...steps.map(s => s.instruction)]);

    state.mapVisible = true;
    applyMapVisibility();

    // On narrow screens the map sits below the form, so bring the result into view.
    if (window.matchMedia("(max-width: 960px)").matches) {
      setTimeout(() => $("routeSummary").scrollIntoView({ behavior: "smooth", block: "start" }), 300);
    }
  } catch (err) {
    console.error("Route error:", err);
    showOutput(`<i class="fas fa-circle-exclamation"></i> System error while finding route.<br><br><strong>Details:</strong> ${escapeHtml(err.message)}`);
    resetFloorButtonsBeforeRoute();
  }
}

function getFloorsFromRoute(path, nodes) {
  const floors = [];

  path.forEach(nodeId => {
    const node = nodes[nodeId];
    if (!node) return;

    const floor = String(node.floor);
    if (!floors.includes(floor)) floors.push(floor);
  });

  return floors;
}

function getPreferenceText(preference) {
  if (preference === "stairs") return "Stairs route";
  if (preference === "elevator") return "Elevator route";
  return "Fastest route";
}

function buildSteps(path, nodes) {
  const steps = [];

  path.forEach((nodeId, index) => {
    const node = nodes[nodeId];
    if (!node) return;

    const label = node.label || nodeId;
    const prev = index > 0 ? nodes[path[index - 1]] : null;
    const next = nodes[path[index + 1]];
    let instruction;
    let icon;

    if (index === 0) {
      instruction = "Start at " + label;
      icon = "fa-circle-dot";
    } else if (index === path.length - 1) {
      instruction = "Arrive at " + label;
      icon = "fa-location-dot";
    } else if (isFloorChange(prev, node)) {
      if (/Elevator|Lift/.test(nodeId)) {
        instruction = "Take the elevator to Level " + node.floor;
        icon = "fa-elevator";
      } else if (nodeId.includes("Stairs")) {
        instruction = "Use the stairs to Level " + node.floor;
        icon = "fa-stairs";
      } else {
        instruction = "Change floor to Level " + node.floor;
        icon = Number(node.floor) > Number(prev.floor) ? "fa-arrow-up" : "fa-arrow-down";
      }
    } else if (prev.block !== node.block) {
      instruction = "Move toward Block " + node.block;
      icon = "fa-arrow-right";
    } else {
      const turn = getTurnDirection(prev, node, next);
      instruction = {
        left: "Turn left toward ",
        right: "Turn right toward ",
        straight: "Go straight toward "
      }[turn] + label;
      icon = { left: "fa-arrow-left", right: "fa-arrow-right", straight: "fa-arrow-up" }[turn];
    }

    const location = `Level ${node.floor}, Block ${node.block}`;
    const meters = prev ? Number(distanceMeters(prev, node)) || 0 : 0;
    const last = steps[steps.length - 1];

    // Merge consecutive identical instructions into one step, summing distance
    if (last && last.instruction === instruction && last.location === location && prev) {
      last.meters += meters;
      last.distance = last.meters + " meters";
      return;
    }

    steps.push({
      instruction,
      icon,
      location,
      meters,
      distance: prev ? meters + " meters" : ""
    });
  });

  return steps;
}

function renderTextRoute(steps, preference, data = {}) {
  const items = steps.map((step, i) => `
    <div class="direction-step${i === 0 ? " is-start" : i === steps.length - 1 ? " is-end" : ""}">
      <div class="direction-icon"><i class="fas ${step.icon}"></i></div>
      <div class="direction-body">
        <div class="direction-text">${escapeHtml(step.instruction)}</div>
        <div class="direction-meta">${step.location}</div>
        ${step.distance ? `<div class="direction-distance">${step.distance}</div>` : ""}
      </div>
    </div>`).join("");

  showOutput(`
    <div class="directions-title"><i class="fas fa-person-walking"></i> Walking Directions</div>
    <div class="route-badge">Route preference: <strong>${getPreferenceText(preference)}</strong></div>
    ${stepFreeBadge(steps, data)}
    ${routeNoticesHtml(data)}
    ${items}
  `);

  applyDirectionsVisibility();
}

// Shown in Accessibility Mode: confirms the route has no stairs and names the lifts it uses.
function stepFreeBadge(steps, data) {
  if (!state.accessibility || !data.path) return "";

  const lifts = [];
  data.path.forEach((id, i) => {
    const node = data.nodes[id];
    const prev = data.nodes[data.path[i - 1]];
    if (node && /Elevator|Lift/.test(id) && isFloorChange(prev, node)) {
      const name = node.label || "Elevator";
      if (!lifts.includes(name)) lifts.push(name);
    }
  });

  const meters = steps.reduce((sum, step) => sum + (step.meters || 0), 0);
  const minutes = Math.max(1, Math.round(meters / 0.8 / 60));   // an unhurried 0.8 m/s
  const via = lifts.length ? ` via ${lifts.map(escapeHtml).join(", ")}` : "";

  return `<div class="stepfree-badge" role="note"><i class="fas fa-wheelchair" aria-hidden="true"></i>
    <span><strong>Step-free route</strong>${via}<br><small>About ${meters} m · roughly ${minutes} min at an unhurried pace</small></span></div>`;
}

function getTurnDirection(prev, current, next) {
  if (!prev || !current || !next) return "straight";

  const cross =
    (current.x - prev.x) * (next.y - current.y) -
    (current.y - prev.y) * (next.x - current.x);

  if (Math.abs(cross) < 1000) return "straight";
  return cross > 0 ? "right" : "left";
}

function isFloorChange(prev, current) {
  return !!prev && !!current && String(prev.floor) !== String(current.floor);
}

function distanceMeters(prev, current) {
  const pixels = Math.hypot(current.x - prev.x, current.y - prev.y);
  return Math.max(5, Math.round(pixels / PIXELS_PER_METER));
}

function estimateDistance(prev, current) {
  return distanceMeters(prev, current) + " meters";
}

/* ---------- Route summary bar ---------- */

// Time estimate (matches the routing weights on the server): walking, plus each floor by stairs,
// plus waiting for the lift each time you step in and a short ride per floor.
const WALK_METERS_PER_MIN = 75;
const SECONDS_PER_STAIR_FLOOR = 20;
const SECONDS_LIFT_WAIT = 30;
const SECONDS_PER_LIFT_FLOOR = 8;

function routeStats(path, nodes) {
  let meters = 0, stairFloors = 0, liftFloors = 0, liftTrips = 0, inLift = false;

  path.forEach((id, i) => {
    if (i === 0) return;
    const prev = nodes[path[i - 1]];
    const node = nodes[id];

    if (isFloorChange(prev, node)) {
      if (/Elevator|Lift/.test(id)) {
        liftFloors++;
        if (!inLift) liftTrips++;
        inLift = true;
      } else {
        stairFloors++;
        inLift = false;
      }
    } else {
      meters += distanceMeters(prev, node);
      inLift = false;
    }
  });

  const seconds = meters / WALK_METERS_PER_MIN * 60 + stairFloors * SECONDS_PER_STAIR_FLOOR +
    liftTrips * SECONDS_LIFT_WAIT + liftFloors * SECONDS_PER_LIFT_FLOOR;
  const floorChanges = stairFloors + liftFloors;
  const via = !floorChanges ? "" : liftFloors && stairFloors ? "stairs and lift" : liftFloors ? "lift" : "stairs";
  return { meters, floorChanges, via, minutes: Math.max(1, Math.round(seconds / 60)) };
}

function useRoutePreference(value) {
  const radio = document.querySelector(`input[name="routePreference"][value="${value}"]`);
  if (!radio) return;
  radio.checked = true;
  radio.dispatchEvent(new Event("change"));
  findRoute();
}

function renderRouteSummary(path, nodes, steps, alternatives = []) {
  const { meters, floorChanges, via, minutes } = routeStats(path, nodes);
  const floors = getFloorsFromRoute(path, nodes);
  const start = nodes[path[0]];
  const end = nodes[path[path.length - 1]];

  const altLabel = { stairs: ["fa-stairs", "Stairs only"], elevator: ["fa-elevator", "Lift only"] };
  const alts = alternatives.map(alt => {
    const s = routeStats(alt.path, nodes);
    const [icon, name] = altLabel[alt.preference];
    return `<button type="button" class="rs-alt" onclick="useRoutePreference('${alt.preference}')"><i class="fas ${icon}"></i> ${name} <span>${s.minutes} min · ${s.meters} m</span></button>`;
  }).join("");
  const current = document.querySelector('input[name="routePreference"]:checked');
  const backToFastest = current && current.value !== "any" && !state.accessibility
    ? `<button type="button" class="rs-alt" onclick="useRoutePreference('any')"><i class="fas fa-bolt"></i> Fastest</button>` : "";

  const summary = $("routeSummary");
  summary.innerHTML = `
    <div class="rs-time"><strong>${minutes} min</strong><span>${meters} m${floorChanges ? ` · ${floorChanges} floor change${floorChanges > 1 ? "s" : ""} by ${via}` : ""}</span></div>
    <div class="rs-trip">
      <span><i class="fas fa-circle-dot"></i> ${escapeHtml(start.label || path[0])}</span>
      <span><i class="fas fa-location-dot"></i> ${escapeHtml(end.label || path[path.length - 1])}</span>
    </div>
    <div class="rs-floors">${floors.map(f => `<button type="button" class="rs-floor" data-floor="${f}" onclick="changeLevel('${f}')" title="Show Level ${f}">L${f}</button>`).join('<i class="fas fa-chevron-right"></i>')}</div>
    <button type="button" class="rs-stop" onclick="clearRoute()"><i class="fas fa-xmark"></i> Stop</button>
    ${alts || backToFastest ? `<div class="rs-alts">Other ways: ${backToFastest}${alts}</div>` : ""}`;
  summary.hidden = false;
}

function hideRouteSummary() {
  const summary = $("routeSummary");
  if (summary) summary.hidden = true;
}

function clearRoute() {
  if ("speechSynthesis" in window) window.speechSynthesis.cancel();

  resetFloorButtonsBeforeRoute();
  showOutput(`
    <div class="empty-state">
      <i class="fas fa-signs-post"></i>
      <p>Set your <strong>start</strong> and <strong>destination</strong>, then press <strong>Find route</strong>. Your step-by-step directions will appear here.</p>
    </div>`);
}


/* ---------- QR "You are here" ---------- */

// A QR code opens  /?qr=KICT-A4 : look the code up, then fill in the From box.
// If anything is wrong the normal search boxes still work.
async function applyScannedQr() {
  const id = new URLSearchParams(location.search).get("qr");
  if (!id) return;
  const banner = $("qrBanner");
  const show = (html, error) => { banner.innerHTML = html; banner.classList.toggle("error", !!error); banner.hidden = false; };

  try {
    const res = await fetch("/api/qr/" + encodeURIComponent(id));
    if (!res.ok) throw new Error();
    const qr = await res.json();
    const place = LOCATIONS.find(l => l.id === qr.nodeId) ||
      { id: qr.nodeId, label: qr.label, floor: qr.floor, block: qr.block };

    selectLocation("start", place);
    show(`<i class="fas fa-location-crosshairs"></i> <span><strong>You are here:</strong> Block ${escapeHtml(qr.block)}, Level ${qr.floor} (${escapeHtml(qr.position.toLowerCase())}). Now choose where you want to go.</span>
          <button type="button" onclick="changeScannedStart()">Not here?</button>`);
    $("endSearch").focus({ preventScroll: true });
  } catch {
    show(`<i class="fas fa-circle-exclamation"></i> <span>That QR code was not recognised. Please search for your starting point below.</span>`, true);
  }
}

function changeScannedStart() {
  $("qrBanner").hidden = true;
  $("startSearch").value = "";
  $("startSearch").focus();
  searchLocation("start");
}


/* ---------- Built-in QR scanner ---------- */

let scanStream = null;

async function openQrScanner() {
  const modal = $("scanModal"), video = $("scanVideo"), msg = $("scanMsg");
  msg.textContent = "Point the camera at a QR code on a wall or door sign.";

  if (!navigator.mediaDevices?.getUserMedia) {
    scanProblem("Camera scanning needs a secure (https) connection and a supported browser. You can scan with your phone's normal camera app instead, or type your start location.");
    return;
  }

  try {
    scanStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false });
  } catch (err) {
    scanProblem(err && err.name === "NotAllowedError"
      ? "Camera access was blocked. Allow the camera in your browser settings and try again, or type your start location."
      : "No camera could be started on this device. Type your start location instead.");
    return;
  }

  scanReturnFocus = document.activeElement;
  modal.hidden = false;
  $("scanClose").focus();
  video.srcObject = scanStream;
  await video.play().catch(() => {});

  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const detector = "BarcodeDetector" in window ? new BarcodeDetector({ formats: ["qr_code"] }) : null;

  const tick = async () => {
    if (!scanStream) return;
    if (video.readyState >= 2 && video.videoWidth) {
      let value = "";
      try {
        if (detector) {
          const found = await detector.detect(video);
          value = found[0]?.rawValue || "";
        } else {
          canvas.width = video.videoWidth;
          canvas.height = video.videoHeight;
          ctx.drawImage(video, 0, 0);
          const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
          value = jsQR(img.data, img.width, img.height)?.data || "";
        }
      } catch { /* try the next frame */ }

      const id = qrIdFrom(value);
      if (id) {
        closeQrScanner();
        history.replaceState(null, "", "?qr=" + encodeURIComponent(id));
        return applyScannedQr();
      }
      if (value) msg.textContent = "That is not a KICT navigator code. Try another.";
    }
    setTimeout(() => requestAnimationFrame(tick), 150);
  };
  tick();
}

// Accepts the full link printed in the code, or just the code id.
function qrIdFrom(value) {
  if (!value) return "";
  try { const id = new URL(value).searchParams.get("qr"); if (id) return id; } catch { /* not a link */ }
  return /^KICT-[A-Z]\d$/i.test(value.trim()) ? value.trim() : "";
}

function closeQrScanner() {
  if (scanStream) scanStream.getTracks().forEach(t => t.stop());
  scanStream = null;
  $("scanVideo").srcObject = null;
  $("scanModal").hidden = true;
  if (scanReturnFocus && scanReturnFocus.focus) scanReturnFocus.focus();
  scanReturnFocus = null;
}

let scanReturnFocus = null;

// Camera trouble is explained in the planner (no pop-up), and the search box stays ready to use.
function scanProblem(message) {
  const banner = $("qrBanner");
  banner.innerHTML = `<i class="fas fa-circle-exclamation" aria-hidden="true"></i> <span>${escapeHtml(message)}</span>`;
  banner.classList.add("error");
  banner.hidden = false;
  $("startSearch").focus();
}

document.addEventListener("keydown", e => { if (e.key === "Escape" && !$("scanModal").hidden) closeQrScanner(); });

const CONTRAST_KEY = "kict.contrast";
const TEXT_KEY = "kict.textsize";
const remember = (key, value) => { try { localStorage.setItem(key, value); } catch { /* storage unavailable */ } };
const recall = key => { try { return localStorage.getItem(key); } catch { return null; } };

// High contrast is an accessibility-mode option: its button only shows (and it only applies) while the mode is on.
// The choice is remembered, so switching the mode back on restores it.
let contrastWanted = false;

function renderContrast() {
  const active = state.accessibility && contrastWanted;
  document.body.classList.toggle("high-contrast", active);
  $("contrastBtn").hidden = !state.accessibility;
  setChip("contrastBtn", "fa-circle-half-stroke", "High Contrast", active);
}

function setContrast(on, save = true) {
  contrastWanted = on;
  renderContrast();
  if (save) remember(CONTRAST_KEY, on ? "1" : "0");
}
const toggleContrast = () => setContrast(!contrastWanted);

function setTextSize(size, save = true) {
  if (!["md", "lg", "xl"].includes(size)) size = "md";
  document.body.classList.remove("text-lg", "text-xl");
  if (size !== "md") document.body.classList.add("text-" + size);
  document.querySelectorAll(".textsize button").forEach(b => b.setAttribute("aria-pressed", b.dataset.size === size));
  if (save) remember(TEXT_KEY, size);
}

function closeTextSizeMenu() {
  $("textSizeMenu").hidden = true;
  $("textSizeBtn").setAttribute("aria-expanded", "false");
}
function toggleTextSizeMenu() {
  const menu = $("textSizeMenu");
  menu.hidden = !menu.hidden;
  $("textSizeBtn").setAttribute("aria-expanded", String(!menu.hidden));
}
document.addEventListener("click", e => { if (!e.target.closest(".ts-wrap")) closeTextSizeMenu(); });
document.addEventListener("keydown", e => { if (e.key === "Escape") closeTextSizeMenu(); });

restoreAccessibility();
{
  const contrast = recall(CONTRAST_KEY);
  setContrast(contrast === "1" || (contrast === null && state.accessibility && window.matchMedia("(prefers-contrast: more)").matches), false);
  setTextSize(recall(TEXT_KEY) || "md", false);
}
