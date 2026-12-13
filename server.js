const express = require("express");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const dijkstra = require("./graph");
const persist = require("./persist");

const app = express();
const PORT = process.env.PORT || 3000;

const PUBLIC_DIR = path.join(__dirname, "public");
// On a host with a persistent disk, set DATA_DIR to a folder on that disk.
// Data and photos live there; the bundled copies seed it on first run.
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(__dirname, "data");
const PHOTO_DIR = process.env.DATA_DIR ? path.join(DATA_DIR, "photos") : path.join(PUBLIC_DIR, "photos");

function seedDir(from, to) {
  if (path.resolve(from) === path.resolve(to) || !fs.existsSync(from)) return;
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const dest = path.join(to, e.name);
    if (fs.existsSync(dest)) continue;
    if (e.isDirectory()) seedDir(path.join(from, e.name), dest);
    else fs.copyFileSync(path.join(from, e.name), dest);
  }
}
if (process.env.DATA_DIR) {
  seedDir(path.join(__dirname, "data"), DATA_DIR);
  seedDir(path.join(PUBLIC_DIR, "photos"), PHOTO_DIR);
}
const NODES_FILE = path.join(DATA_DIR, "nodes.json");
const LOCATIONS_FILE = path.join(DATA_DIR, "locations.json");
const PLANS_FILE = path.join(DATA_DIR, "plans.json");
const ISSUES_FILE = path.join(DATA_DIR, "issues.json");
const ADMIN_FILE = path.join(DATA_DIR, "admin.json");

const SESSION_MS = 8 * 60 * 60 * 1000;
const COOKIE = "kict_admin";
const LOCATION_TYPES = ["office", "department", "research", "lecture", "lab", "food", "prayer", "facility", "elevator", "stairs"];
const MAX_PHOTO_BYTES = 4 * 1024 * 1024;

/* ---------- Storage ---------- */

function readJSON(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

// Atomic write, keeping a one-time backup of the original file.
function writeJSON(file, data) {
  const backup = file.replace(/\.json$/, ".backup.json");
  if (fs.existsSync(file) && !fs.existsSync(backup)) fs.copyFileSync(file, backup);

  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
  persist.push(file);
}

const building = readJSON(NODES_FILE);
const locations = fs.existsSync(LOCATIONS_FILE) ? readJSON(LOCATIONS_FILE) : [];

const saveBuilding = () => writeJSON(NODES_FILE, building);
const saveLocations = () => writeJSON(LOCATIONS_FILE, locations);
const snapshot = () => ({ nodes: building.nodes, edges: building.edges, locations });

/* ---------- Reported issues (temporary problems) ---------- */

// "blocking" problems make routes avoid the place once the report is confirmed.
const ISSUE_KINDS = {
  out_of_service: { label: "Out of service", blocking: true },
  maintenance: { label: "Under maintenance", blocking: true },
  closed: { label: "Closed / locked", blocking: true },
  blocked: { label: "Path blocked", blocking: true },
  hazard: { label: "Spill / wet floor / hazard", blocking: false },
  other: { label: "Other problem", blocking: false }
};

const HOUR = 60 * 60 * 1000;
const REPORT_TTL = 12 * HOUR;          // an unconfirmed report fades after this long
const CONFIRM_TTL = 24 * HOUR;         // default life of a confirmed issue
const AUTO_CONFIRM_REPORTERS = 3;      // this many different people confirm a report
const AUTO_RESOLVE_FIXED_VOTES = 2;    // this many "it's fixed" votes close an unconfirmed report
const REPORTS_PER_HOUR = 6;
const KEEP_CLOSED_MS = 14 * 24 * HOUR;

let issues = fs.existsSync(ISSUES_FILE) ? readJSON(ISSUES_FILE) : [];

function saveIssues() {
  const cutoff = Date.now() - KEEP_CLOSED_MS;
  issues = issues.filter(i => isActive(i) || i.updatedAt > cutoff);
  fs.writeFileSync(ISSUES_FILE + ".tmp", JSON.stringify(issues, null, 2));
  fs.renameSync(ISSUES_FILE + ".tmp", ISSUES_FILE);
  persistIssuesToMongo();
}

// Optional cloud persistence: set MONGODB_URI (e.g. MongoDB Atlas free tier) so reports
// survive restarts/redeploys on hosts without a disk. Without it, issues.json is used.
let issuesCol = null;
function persistIssuesToMongo() {
  if (!issuesCol) return;
  issuesCol.replaceOne({ _id: "issues" }, { _id: "issues", list: issues }, { upsert: true })
    .catch(e => console.error("Mongo save failed:", e.message));
}
async function initMongo() {
  if (!process.env.MONGODB_URI) return;
  const { MongoClient } = require("mongodb");
  const client = new MongoClient(process.env.MONGODB_URI);
  await client.connect();
  issuesCol = client.db(process.env.MONGODB_DB || "kict").collection("store");
  const doc = await issuesCol.findOne({ _id: "issues" });
  if (doc) issues = doc.list;
  else persistIssuesToMongo(); // first run: seed from local file
  console.log(`Issues loaded from MongoDB (${issues.length})`);
}

const isActive = issue =>
  (issue.status === "reported" || issue.status === "confirmed") && (!issue.expiresAt || issue.expiresAt > Date.now());

const activeIssues = () => issues.filter(isActive);

// An anonymous, non-reversible key so one person can't flood reports or vote twice.
const clientKey = req =>
  crypto.createHash("sha256").update(`${req.ip}|${req.headers["user-agent"] || ""}`).digest("hex").slice(0, 16);

function describeIssue(issue, forAdmin) {
  const kind = ISSUE_KINDS[issue.kind];
  const trusted = issue.status === "confirmed" || issue.source === "admin";

  return {
    id: issue.id,
    locationId: issue.locationId,
    label: (building.nodes[issue.locationId] || {}).label || issue.label,
    floor: (building.nodes[issue.locationId] || {}).floor || issue.floor,
    kind: issue.kind,
    kindLabel: kind.label,
    blocking: kind.blocking,
    status: issue.status,
    source: issue.source,
    reports: issue.reporters.length,
    fixedVotes: issue.fixedBy.length,
    // Free text from visitors is only shown publicly once someone has confirmed the report.
    note: forAdmin || trusted ? issue.note : "",
    createdAt: issue.createdAt,
    updatedAt: issue.updatedAt,
    expiresAt: issue.expiresAt,
    ...(forAdmin ? { adminNote: issue.adminNote || "", autoConfirmed: !!issue.autoConfirmed, resolvedBy: issue.resolvedBy || "" } : {})
  };
}

function confirmIfEnough(issue) {
  if (issue.status === "reported" && issue.reporters.length >= AUTO_CONFIRM_REPORTERS) {
    issue.status = "confirmed";
    issue.autoConfirmed = true;
    issue.expiresAt = Math.max(issue.expiresAt || 0, Date.now() + CONFIRM_TTL);
  }
}

const reportLog = new Map();   // client key -> timestamps of recent reports

/* ---------- Admin account ---------- */

function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  return { salt, hash: crypto.scryptSync(password, salt, 64).toString("hex") };
}

const saveAdmins = () => {
  fs.writeFileSync(ADMIN_FILE, JSON.stringify({ users: admins }, null, 2));
  persist.push(ADMIN_FILE);
};

function loadAdmins() {
  if (fs.existsSync(ADMIN_FILE)) {
    const file = readJSON(ADMIN_FILE);
    return Array.isArray(file.users) ? file.users : [file];   // older single-account format
  }

  const first = { user: process.env.ADMIN_USER || "admin", ...hashPassword(process.env.ADMIN_PASS || "admin123") };

  if (!process.env.ADMIN_PASS) {
    console.warn("\n  WARNING: Admin account created with the default login  admin / admin123");
    console.warn("     Change it in Admin > Settings (or set ADMIN_USER / ADMIN_PASS before the first run).\n");
  }
  return [first];
}

const admins = loadAdmins();
saveAdmins();

const findAdmin = name => admins.find(a => a.user.toLowerCase() === String(name).toLowerCase());

function passwordMatches(account, password) {
  const { hash } = hashPassword(String(password), account.salt);
  return crypto.timingSafeEqual(Buffer.from(hash, "hex"), Buffer.from(account.hash, "hex"));
}

const sessions = new Map();   // token -> { expires, user }
const failures = new Map();

function parseCookies(req) {
  return Object.fromEntries(
    (req.headers.cookie || "")
      .split(";")
      .map(part => part.trim().split("="))
      .filter(([name]) => name)
      .map(([name, ...value]) => [name, decodeURIComponent(value.join("="))])
  );
}

function currentSession(req) {
  const token = parseCookies(req)[COOKIE];
  const session = sessions.get(token);

  if (!session || session.expires < Date.now() || !findAdmin(session.user)) {
    sessions.delete(token);
    return null;
  }
  return { token, user: findAdmin(session.user).user };
}

function endSessionsFor(user) {
  for (const [token, session] of sessions) {
    if (session.user.toLowerCase() === user.toLowerCase()) sessions.delete(token);
  }
}

function setSessionCookie(res, token, maxAgeMs) {
  res.setHeader(
    "Set-Cookie",
    `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${Math.floor(maxAgeMs / 1000)}`
  );
}

function requireAdmin(req, res, next) {
  const session = currentSession(req);
  if (session) {
    req.admin = session.user;
    return next();
  }
  res.status(401).json({ error: "Please log in again." });
}

/* ---------- Validation helpers ---------- */

const bad = (res, message, status = 400) => res.status(status).json({ error: message });
const isId = value => typeof value === "string" && /^[A-Za-z0-9_]{2,60}$/.test(value);
const isCoord = value => Number.isFinite(value) && value >= 0 && value <= 20000;
const text = (value, max = 200) => String(value ?? "").trim().slice(0, max);

function defaultWeight(a, b) {
  if (String(a.floor) !== String(b.floor)) return 5;
  return Math.max(1, Math.round(Math.hypot(a.x - b.x, a.y - b.y) / 45));
}

function removeEdge(a, b) {
  if (building.edges[a]) delete building.edges[a][b];
  if (building.edges[b]) delete building.edges[b][a];
}

/* ---------- Public API ---------- */

app.use(express.json({ limit: "8mb" }));

app.get("/nodes", (req, res) => res.json(building.nodes));
app.get("/api/locations", (req, res) => res.json(locations));
app.get("/api/plans", (req, res) => res.json(fs.existsSync(PLANS_FILE) ? readJSON(PLANS_FILE) : {}));

// Removes elevators (stairs mode) or stairs (elevator mode) and any `avoid`ed points from the graph,
// except for the start/end nodes themselves.
function buildFilteredGraph(edges, routeMode, start, end, avoid = new Set()) {
  // Level 1's lifts are named "Lift", the other levels' "Elevator".
  const blockedKeyword = routeMode === "stairs" ? /Elevator|Lift/ : routeMode === "elevator" ? /Stairs/ : null;

  if (!blockedKeyword && avoid.size === 0) {
    return edges;
  }

  const mustKeep = new Set([start, end]);
  const filtered = {};

  for (const node in edges) {
    const blocked = (blockedKeyword && blockedKeyword.test(node)) || avoid.has(node);
    if (!blocked || mustKeep.has(node)) {
      filtered[node] = {};
    }
  }

  for (const node in filtered) {
    for (const neighbor in edges[node]) {
      if (filtered[neighbor]) {
        filtered[node][neighbor] = edges[node][neighbor];
      }
    }
  }

  return filtered;
}

app.post("/route", (req, res) => {
  const { start, end, accessibility } = req.body;
  let routeMode = req.body.preference || req.body.routeMode || "any";

  if (!start || !end) {
    return res.status(400).json({ error: "Start and destination are required." });
  }

  // Accessible routes must avoid stairs.
  if (accessibility) {
    routeMode = "elevator";
  }

  // Places with a confirmed blocking problem are avoided where there is another way round.
  const current = activeIssues();
  const closed = new Set(current.filter(i => i.status === "confirmed" && ISSUE_KINDS[i.kind].blocking).map(i => i.locationId));

  const normal = dijkstra(buildFilteredGraph(building.edges, routeMode, start, end), start, end);
  let route = closed.size ? dijkstra(buildFilteredGraph(building.edges, routeMode, start, end, closed), start, end) : normal;
  let usedClosed = false;

  if (route.length < 2 && normal.length >= 2) {
    route = normal;       // no alternative: show the route anyway, with a clear warning
    usedClosed = true;
  }

  if (route.length < 2) {
    return res.status(404).json({
      error: "No route found for this preference. Try selecting a different route type.",
      path: [],
      nodes: building.nodes,
      preference: routeMode
    });
  }

  const avoided = normal.length >= 2 && !usedClosed
    ? [...new Set(normal.filter(id => closed.has(id) && id !== start && id !== end))]
        .map(id => ({ id, label: building.nodes[id].label, floor: building.nodes[id].floor }))
    : [];

  const onRoute = new Set(route);
  const warnings = current
    .filter(i => onRoute.has(i.locationId))
    .map(i => describeIssue(i, false));

  // Other ways to make the same trip (stairs only / lift only), so people can compare.
  const changesFloor = path => path.some((id, i) => i && String(building.nodes[id].floor) !== String(building.nodes[path[i - 1]].floor));
  const alternatives = [];
  if (changesFloor(route)) {
    for (const mode of ["stairs", "elevator"]) {
      if (mode === routeMode || (accessibility && mode === "stairs")) continue;
      let alt = dijkstra(buildFilteredGraph(building.edges, mode, start, end, closed), start, end);
      if (alt.length < 2) alt = dijkstra(buildFilteredGraph(building.edges, mode, start, end), start, end);
      if (alt.length >= 2 && alt.join() !== route.join()) alternatives.push({ preference: mode, path: alt });
    }
  }

  res.json({ path: route, nodes: building.nodes, preference: routeMode, avoided, warnings, alternatives });
});

/* ---------- Reported issues (public) ---------- */

app.get("/api/issues", (req, res) => {
  res.json({ kinds: ISSUE_KINDS, issues: activeIssues().map(i => describeIssue(i, false)) });
});

app.post("/api/issues", (req, res) => {
  const { locationId, kind } = req.body || {};
  const note = text(req.body.note, 280);

  if (req.body.website) return res.json({ ok: true });   // hidden field: bots fill it in, people don't
  if (!building.nodes[locationId]) return bad(res, "Please choose where the problem is.");
  if (!ISSUE_KINDS[kind]) return bad(res, "Please choose what kind of problem it is.");

  const key = clientKey(req);
  const recent = (reportLog.get(key) || []).filter(t => t > Date.now() - HOUR);
  if (recent.length >= REPORTS_PER_HOUR) return bad(res, "You've sent a lot of reports. Please try again later.", 429);
  reportLog.set(key, [...recent, Date.now()]);

  const now = Date.now();
  let issue = issues.find(i => isActive(i) && i.locationId === locationId && i.kind === kind);
  let merged = false;

  if (issue) {
    merged = true;
    if (!issue.reporters.includes(key)) issue.reporters.push(key);
    if (!issue.note && note) issue.note = note;
    if (issue.status === "reported") issue.expiresAt = Math.max(issue.expiresAt, now + REPORT_TTL);
    issue.updatedAt = now;
    confirmIfEnough(issue);
  } else {
    issue = {
      id: crypto.randomBytes(6).toString("hex"),
      locationId,
      label: building.nodes[locationId].label,
      floor: building.nodes[locationId].floor,
      kind,
      note,
      status: "reported",
      source: "user",
      reporters: [key],
      fixedBy: [],
      createdAt: now,
      updatedAt: now,
      expiresAt: now + REPORT_TTL
    };
    issues.push(issue);
  }

  saveIssues();
  res.json({ ok: true, merged, issue: describeIssue(issue, false) });
});

// "I see this too" / "It's fixed" from other visitors.
app.post("/api/issues/:id/vote", (req, res) => {
  const issue = issues.find(i => i.id === req.params.id && isActive(i));
  const type = req.body && req.body.type;

  if (!issue) return bad(res, "That report has already been closed.", 404);
  if (type !== "seen" && type !== "fixed") return bad(res, "Unknown vote.");

  const key = clientKey(req);

  if (type === "seen" && !issue.reporters.includes(key)) {
    issue.reporters.push(key);
    issue.fixedBy = issue.fixedBy.filter(k => k !== key);
    confirmIfEnough(issue);
  }

  if (type === "fixed" && !issue.fixedBy.includes(key)) {
    issue.fixedBy.push(key);
    const needed = issue.autoConfirmed ? AUTO_RESOLVE_FIXED_VOTES + 1 : AUTO_RESOLVE_FIXED_VOTES;

    // Only reports that no admin has confirmed can be closed by visitors.
    if (issue.source === "user" && (issue.status === "reported" || issue.autoConfirmed) && issue.fixedBy.length >= needed) {
      issue.status = "resolved";
      issue.resolvedBy = "visitors";
    }
  }

  issue.updatedAt = Date.now();
  saveIssues();
  res.json({ ok: true, issue: describeIssue(issue, false), closed: !isActive(issue) });
});

/* ---------- Admin: authentication ---------- */

app.post("/admin/auth/login", (req, res) => {
  const ip = req.ip;
  const record = failures.get(ip) || { count: 0, until: 0 };

  if (record.until > Date.now()) {
    return bad(res, "Too many attempts. Try again in a minute.", 429);
  }

  const { username, password } = req.body || {};
  const account = typeof username === "string" ? findAdmin(username.trim()) : null;
  const ok = !!account && typeof password === "string" && passwordMatches(account, password);

  if (!ok) {
    record.count += 1;
    if (record.count >= 5) {
      record.count = 0;
      record.until = Date.now() + 60 * 1000;
    }
    failures.set(ip, record);
    return bad(res, "Incorrect username or password.", 401);
  }

  failures.delete(ip);
  const token = crypto.randomBytes(32).toString("hex");
  sessions.set(token, { expires: Date.now() + SESSION_MS, user: account.user });
  setSessionCookie(res, token, SESSION_MS);
  res.json({ ok: true, user: account.user });
});

app.post("/admin/auth/logout", (req, res) => {
  const session = currentSession(req);
  if (session) sessions.delete(session.token);
  setSessionCookie(res, "", 0);
  res.json({ ok: true });
});

app.get("/admin/auth/me", (req, res) => {
  const session = currentSession(req);
  res.json({ authenticated: !!session, user: session ? session.user : null });
});

// The admin page itself is only served to logged-in users.
app.get(["/admin", "/admin.html"], (req, res) => {
  if (!currentSession(req)) return res.redirect("/admin-login.html");
  res.sendFile(path.join(PUBLIC_DIR, "admin.html"));
});

/* ---------- Admin: data management ---------- */

const api = express.Router();
app.use("/admin/api", requireAdmin, api);

api.get("/data", (req, res) => res.json(snapshot()));

/* ---- QR "You are here" codes (see qr.js) ---- */
require("./qr")({ app, api, building, dataDir: DATA_DIR, readJSON, writeJSON, bad, text });

/* ---- reported issues ---- */

api.get("/issues", (req, res) => {
  res.json({
    kinds: ISSUE_KINDS,
    issues: [...issues].sort((a, b) => b.updatedAt - a.updatedAt).map(i => ({ ...describeIssue(i, true), active: isActive(i) }))
  });
});

// Admins can raise a problem directly; it counts as confirmed straight away.
api.post("/issues", (req, res) => {
  const { locationId, kind } = req.body;
  const hours = Number(req.body.hours);

  if (!building.nodes[locationId]) return bad(res, "Choose a place or point.");
  if (!ISSUE_KINDS[kind]) return bad(res, "Choose the kind of problem.");

  const now = Date.now();
  issues.push({
    id: crypto.randomBytes(6).toString("hex"),
    locationId,
    label: building.nodes[locationId].label,
    floor: building.nodes[locationId].floor,
    kind,
    note: text(req.body.note, 280),
    status: "confirmed",
    source: "admin",
    reporters: [],
    fixedBy: [],
    createdAt: now,
    updatedAt: now,
    expiresAt: hours > 0 ? now + Math.min(hours, 24 * 90) * HOUR : 0,
    adminNote: ""
  });

  saveIssues();
  res.json({ ok: true });
});

api.patch("/issues/:id", (req, res) => {
  const issue = issues.find(i => i.id === req.params.id);
  if (!issue) return bad(res, "Issue not found.", 404);

  const { status, adminNote, extendHours, noExpiry } = req.body;
  const now = Date.now();

  if (status !== undefined) {
    if (!["reported", "confirmed", "resolved", "dismissed"].includes(status)) return bad(res, "Unknown status.");
    issue.status = status;
    issue.resolvedBy = status === "resolved" || status === "dismissed" ? req.admin : "";
    if (status === "confirmed" && (!issue.expiresAt || issue.expiresAt < now)) issue.expiresAt = now + CONFIRM_TTL;
    if (status === "confirmed") issue.autoConfirmed = false;
  }

  if (adminNote !== undefined) issue.adminNote = text(adminNote, 280);
  if (Number(extendHours) > 0) issue.expiresAt = Math.max(issue.expiresAt || now, now) + Math.min(Number(extendHours), 24 * 90) * HOUR;
  if (noExpiry) issue.expiresAt = 0;

  issue.updatedAt = now;
  saveIssues();
  res.json({ ok: true });
});

api.delete("/issues/:id", (req, res) => {
  const index = issues.findIndex(i => i.id === req.params.id);
  if (index === -1) return bad(res, "Issue not found.", 404);

  issues.splice(index, 1);
  saveIssues();
  res.json({ ok: true });
});

api.get("/export", (req, res) => {
  res.setHeader("Content-Disposition", 'attachment; filename="kict-navigation-backup.json"');
  res.json(snapshot());
});

// Create or update a node (a point on a floor plan).
api.put("/nodes/:id", (req, res) => {
  const { id } = req.params;
  const { x, y, floor, block, label } = req.body;

  if (!isId(id)) return bad(res, "ID may only contain letters, numbers and underscores (2–60 characters).");
  if (!isCoord(x) || !isCoord(y)) return bad(res, "Coordinates must be numbers.");
  if (!Number.isInteger(floor) || floor < 1 || floor > 9) return bad(res, "Level must be between 1 and 9.");

  building.nodes[id] = { x: Math.round(x), y: Math.round(y), floor, block: text(block, 4).toUpperCase() || "-", label: text(label, 80) || id };
  if (!building.edges[id]) building.edges[id] = {};

  const location = locations.find(l => l.id === id);
  if (location) {
    location.floor = String(floor);
    location.block = building.nodes[id].block;
  }

  // Keep connection weights in step with the new position.
  for (const other in building.edges[id]) {
    if (building.nodes[other]) {
      const weight = defaultWeight(building.nodes[id], building.nodes[other]);
      building.edges[id][other] = weight;
      building.edges[other][id] = weight;
    }
  }

  saveBuilding();
  saveLocations();
  res.json(snapshot());
});

api.delete("/nodes/:id", (req, res) => {
  const { id } = req.params;
  if (!building.nodes[id]) return bad(res, "Node not found.", 404);

  for (const other in building.edges[id] || {}) removeEdge(id, other);
  delete building.edges[id];
  delete building.nodes[id];

  const index = locations.findIndex(l => l.id === id);
  if (index !== -1) locations.splice(index, 1);

  saveBuilding();
  saveLocations();
  res.json(snapshot());
});

api.post("/edges", (req, res) => {
  const { a, b } = req.body;
  const nodeA = building.nodes[a];
  const nodeB = building.nodes[b];

  if (!nodeA || !nodeB) return bad(res, "Both points must exist.");
  if (a === b) return bad(res, "A point cannot connect to itself.");

  const weight = Number.isFinite(req.body.weight) && req.body.weight > 0 ? req.body.weight : defaultWeight(nodeA, nodeB);
  building.edges[a] = { ...building.edges[a], [b]: weight };
  building.edges[b] = { ...building.edges[b], [a]: weight };

  saveBuilding();
  res.json(snapshot());
});

api.delete("/edges", (req, res) => {
  const { a, b } = req.body;
  if (!building.nodes[a] || !building.nodes[b]) return bad(res, "Both points must exist.");

  removeEdge(a, b);
  saveBuilding();
  res.json(snapshot());
});

// Create or update the searchable "place" attached to a node.
api.put("/locations/:id", (req, res) => {
  const { id } = req.params;
  const node = building.nodes[id];
  if (!node) return bad(res, "Create the point on the map first.", 404);

  const body = req.body;
  const type = LOCATION_TYPES.includes(body.type) ? body.type : "office";
  const label = text(body.label, 80);

  if (!label) return bad(res, "A name is required.");
  if (type === "elevator" && !id.includes("Elevator")) return bad(res, 'Elevator IDs must contain the word "Elevator" so routing can recognise them.');
  if (type === "stairs" && !id.includes("Stairs")) return bad(res, 'Stairs IDs must contain the word "Stairs" so routing can recognise them.');

  const existing = locations.find(l => l.id === id);
  const entry = {
    id,
    label,
    floor: String(node.floor),
    block: node.block,
    type,
    keywords: text(body.keywords, 300).toLowerCase() || `${label} block ${node.block} level ${node.floor}`.toLowerCase(),
    shortLabel: text(body.shortLabel, 40),
    description: text(body.description, 600),
    hours: text(body.hours, 100),
    phone: text(body.phone, 40),
    email: text(body.email, 100),
    tags: (Array.isArray(body.tags) ? body.tags : []).map(t => text(t, 30)).filter(Boolean).slice(0, 8),
    photo: existing ? existing.photo || "" : ""
  };

  node.label = label;

  if (existing) Object.assign(existing, entry);
  else locations.push(entry);

  saveBuilding();
  saveLocations();
  res.json(snapshot());
});

// Removes the place but keeps the point (it becomes a plain waypoint).
api.delete("/locations/:id", (req, res) => {
  const index = locations.findIndex(l => l.id === req.params.id);
  if (index === -1) return bad(res, "Place not found.", 404);

  locations.splice(index, 1);
  saveLocations();
  res.json(snapshot());
});

function removePhotoFiles(id) {
  for (const ext of ["jpg", "png", "webp"]) {
    const file = path.join(PHOTO_DIR, `${id}.${ext}`);
    if (fs.existsSync(file)) { fs.unlinkSync(file); persist.drop(file); }
  }
}

api.post("/locations/:id/photo", (req, res) => {
  const location = locations.find(l => l.id === req.params.id);
  if (!location) return bad(res, "Save the place before adding a photo.", 404);

  const match = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(req.body.dataUrl || ""));
  if (!match) return bad(res, "Photo must be a JPEG, PNG or WebP image.");

  const buffer = Buffer.from(match[2], "base64");
  if (buffer.length > MAX_PHOTO_BYTES) return bad(res, "Photo must be smaller than 4 MB.");

  const ext = match[1] === "jpeg" ? "jpg" : match[1];
  fs.mkdirSync(PHOTO_DIR, { recursive: true });
  removePhotoFiles(location.id);
  const photoFile = path.join(PHOTO_DIR, `${location.id}.${ext}`);
  fs.writeFileSync(photoFile, buffer);
  persist.push(photoFile);

  location.photo = `photos/${location.id}.${ext}?v=${Date.now()}`;
  saveLocations();
  res.json(snapshot());
});

api.delete("/locations/:id/photo", (req, res) => {
  const location = locations.find(l => l.id === req.params.id);
  if (!location) return bad(res, "Place not found.", 404);

  removePhotoFiles(location.id);
  location.photo = "";
  saveLocations();
  res.json(snapshot());
});

const validPassword = value => typeof value === "string" && value.length >= 8 && value.length <= 200;
const adminNames = () => admins.map(a => a.user);

api.post("/password", (req, res) => {
  const { current, next } = req.body;
  const me = findAdmin(req.admin);

  if (typeof current !== "string" || !passwordMatches(me, current)) return bad(res, "Current password is incorrect.", 403);
  if (!validPassword(next)) return bad(res, "New password must be at least 8 characters.");

  Object.assign(me, hashPassword(next));
  saveAdmins();
  res.json({ ok: true });
});

api.get("/admins", (req, res) => res.json({ admins: adminNames(), me: req.admin }));

api.post("/admins", (req, res) => {
  const username = text(req.body.username, 30);
  const { password } = req.body;

  if (!/^[A-Za-z0-9_.-]{3,30}$/.test(username)) return bad(res, "Username must be 3–30 letters, numbers, dots, dashes or underscores.");
  if (findAdmin(username)) return bad(res, "That username is already taken.");
  if (!validPassword(password)) return bad(res, "Password must be at least 8 characters.");

  admins.push({ user: username, ...hashPassword(password) });
  saveAdmins();
  res.json({ admins: adminNames(), me: req.admin });
});

// Set a new password for another admin (signs them out).
api.post("/admins/:user/password", (req, res) => {
  const target = findAdmin(req.params.user);

  if (!target) return bad(res, "Admin not found.", 404);
  if (target.user === req.admin) return bad(res, "Use “Change password” for your own account.");
  if (!validPassword(req.body.password)) return bad(res, "Password must be at least 8 characters.");

  Object.assign(target, hashPassword(req.body.password));
  saveAdmins();
  endSessionsFor(target.user);
  res.json({ admins: adminNames(), me: req.admin });
});

api.delete("/admins/:user", (req, res) => {
  const target = findAdmin(req.params.user);

  if (!target) return bad(res, "Admin not found.", 404);
  if (target.user === req.admin) return bad(res, "You can’t remove your own account.");
  if (admins.length <= 1) return bad(res, "At least one admin is required.");

  admins.splice(admins.indexOf(target), 1);
  saveAdmins();
  endSessionsFor(target.user);
  res.json({ admins: adminNames(), me: req.admin });
});

/* ---------- Static files & errors ---------- */

app.use("/photos", express.static(PHOTO_DIR));
app.get("/vendor/jsQR.js", (req, res) => res.sendFile(path.join(__dirname, "node_modules/jsqr/dist/jsQR.js")));
app.use(express.static(PUBLIC_DIR));

app.use((err, req, res, next) => {
  if (err.type === "entity.too.large") return bad(res, "That upload is too large.", 413);
  if (err instanceof SyntaxError) return bad(res, "Invalid request.");
  console.error(err);
  bad(res, "Something went wrong on the server.", 500);
});

initMongo()
  .catch(e => { console.error("MongoDB unavailable, using local file:", e.message); issuesCol = null; })
  .then(() => app.listen(PORT, () => {
    console.log(`Server running at http://localhost:${PORT}`);
  }));
