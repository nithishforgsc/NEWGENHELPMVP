import { db } from "./firebase1.js";
import { ref, push, onValue, update, set, get, remove } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";

const mem = {};
const store = {
  get(key, fallback = null) {
    try {
      const value = localStorage.getItem(key);
      return value !== null ? value : fallback;
    } catch {
      return key in mem ? mem[key] : fallback;
    }
  },
  set(key, value) {
    try { localStorage.setItem(key, value); } catch { mem[key] = value; }
  },
  remove(key) {
    try { localStorage.removeItem(key); } catch { delete mem[key]; }
  }
};

const STATE = {
  user: null,
  pos: null,
  posWatchId: null,
  nodes: {},
  requests: {},
  supplies: {},
  users: {},
  chaos: false,
  queue: JSON.parse(store.get("ngh_queue", "[]")),
  selectedUrgency: "medium",
  completed: parseInt(store.get("ngh_completed", "0"), 10),
  points: parseInt(store.get("ngh_points", "0"), 10),
  streak: parseInt(store.get("ngh_streak", "0"), 10),
  lastActionDay: store.get("ngh_lastActionDay", null)
};

function $(id) { return document.getElementById(id); }
function sanitize(s) { return (s || "").toString().replace(/[<>]/g, "").trim(); }
function escapeHtml(s) {
  return (s || "").toString()
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
function timeAgo(ts) {
  if (!ts) return "—";
  const s = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}
function haversine(a, b) {
  if (!a || !b) return Infinity;
  const R = 6371;
  const dLat = (b.lat - a.lat) * Math.PI / 180;
  const dLng = (b.lng - a.lng) * Math.PI / 180;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * Math.PI / 180) * Math.cos(b.lat * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
}
function toast(msg, type = "info") {
  const c = $("toast-container");
  if (!c) return;
  const t = document.createElement("div");
  t.className = `toast ${type}`;
  t.textContent = msg;
  c.appendChild(t);
  setTimeout(() => {
    t.style.transition = "opacity 0.3s, transform 0.3s";
    t.style.opacity = "0";
    t.style.transform = "translateX(20px)";
    setTimeout(() => t.remove(), 300);
  }, 2500);
}

let map = null;
let deckgl = null;
const INITIAL_VIEW = { longitude: 78.4867, latitude: 17.385, zoom: 11, pitch: 30, bearing: 0 };

function urgencyColor(u) {
  switch (u) {
    case "critical": return [255, 255, 255, 230];
    case "high": return [248, 113, 113, 220];
    case "medium": return [251, 191, 36, 220];
    case "low": return [74, 222, 128, 220];
    default: return [138, 148, 166, 200];
  }
}

function initMap() {
  if (!window.maplibregl || !window.deck || map) return;
  map = new maplibregl.Map({
    container: "map",
    style: "https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json",
    interactive: false,
    center: [INITIAL_VIEW.longitude, INITIAL_VIEW.latitude],
    zoom: INITIAL_VIEW.zoom,
    pitch: INITIAL_VIEW.pitch
  });
  deckgl = new deck.DeckGL({
    canvas: "deck-canvas",
    initialViewState: INITIAL_VIEW,
    controller: true,
    onViewStateChange: ({ viewState }) => {
      if (!map) return;
      map.jumpTo({
        center: [viewState.longitude, viewState.latitude],
        zoom: viewState.zoom,
        bearing: viewState.bearing,
        pitch: viewState.pitch
      });
    },
    layers: []
  });
}

function refreshLayers() {
  if (!deckgl || !STATE.user) return;
  const reqPoints = Object.entries(STATE.requests).filter(([_, r]) => r.lat && r.lng && r.status !== "done").map(([id, r]) => ({ position: [r.lng, r.lat], color: urgencyColor(r.urgency), radius: r.urgency === "critical" ? 200 : r.urgency === "high" ? 150 : 100 }));
  const supPoints = Object.entries(STATE.supplies).filter(([_, s]) => s.lat && s.lng && s.status !== "claimed").map(([id, s]) => ({ position: [s.lng, s.lat], color: [96, 165, 250, 220], radius: 110 }));
  const nodePoints = Object.entries(STATE.nodes).filter(([_, v]) => v.lat && v.lng).map(([n, v]) => ({ position: [v.lng, v.lat], color: n === STATE.user.name ? [74, 222, 128, 255] : [138, 148, 166, 180], radius: n === STATE.user.name ? 80 : 50 }));
  const layers = [
    new deck.ScatterplotLayer({ id: "requests", data: reqPoints, getPosition: d => d.position, getFillColor: d => d.color, getRadius: d => d.radius, radiusMinPixels: 6, radiusMaxPixels: 30 }),
    new deck.ScatterplotLayer({ id: "supplies", data: supPoints, getPosition: d => d.position, getFillColor: d => d.color, getRadius: d => d.radius, radiusMinPixels: 5, radiusMaxPixels: 22 }),
    new deck.ScatterplotLayer({ id: "nodes", data: nodePoints, getPosition: d => d.position, getFillColor: d => d.color, getRadius: d => d.radius, radiusMinPixels: 4, radiusMaxPixels: 14 })
  ];
  if (STATE.chaos && STATE.pos) {
    layers.unshift(new deck.ScatterplotLayer({ id: "chaos-zone", data: [{ position: [STATE.pos.lng, STATE.pos.lat] }], getPosition: d => d.position, getFillColor: [248, 113, 113, 60], getRadius: 1000, radiusUnits: "meters", stroked: true, getLineColor: [248, 113, 113, 200], lineWidthMinPixels: 2 }));
  }
  deckgl.setProps({ layers });
}

function publishNode() {
  if (!STATE.user || !STATE.pos) return;
  const data = { name: STATE.user.name, role: STATE.user.role, skill: STATE.user.skill, vehicle: STATE.user.vehicle, lat: STATE.pos.lat, lng: STATE.pos.lng, ts: Date.now() };
  if (navigator.onLine) set(ref(db, "swarm/" + STATE.user.name), data).catch(() => {});
}

function startGPS() {
  if (!("geolocation" in navigator)) {
    STATE.pos = { lat: INITIAL_VIEW.latitude, lng: INITIAL_VIEW.longitude, ts: Date.now() };
    if ($("signalStatus")) $("signalStatus").textContent = "FALLBACK";
    publishNode();
    return;
  }
  STATE.posWatchId = navigator.geolocation.watchPosition(
    p => {
      STATE.pos = { lat: p.coords.latitude, lng: p.coords.longitude, ts: Date.now() };
      if ($("signalStatus")) $("signalStatus").textContent = "LOCKED";
      publishNode();
      refreshLayers();
      refreshEngine();
    },
    () => {
      if ($("signalStatus")) $("signalStatus").textContent = "LOST";
      if (!STATE.pos) {
        STATE.pos = { lat: INITIAL_VIEW.latitude, lng: INITIAL_VIEW.longitude, ts: Date.now() };
        publishNode();
      }
    },
    { enableHighAccuracy: true, maximumAge: 10000, timeout: 8000 }
  );
}

function queueOffline(path, data) {
  STATE.queue.push({ path, data, qts: Date.now() });
  store.set("ngh_queue", JSON.stringify(STATE.queue));
  if ($("queueCount")) $("queueCount").textContent = STATE.queue.length;
}

async function flushQueue() {
  if (!navigator.onLine || STATE.queue.length === 0) return;
  const remaining = [];
  for (const item of STATE.queue) {
    try { await push(ref(db, item.path), item.data); }
    catch { remaining.push(item); }
  }
  STATE.queue = remaining;
  store.set("ngh_queue", JSON.stringify(STATE.queue));
  if ($("queueCount")) $("queueCount").textContent = STATE.queue.length;
}

function setChaos(active) {
  STATE.chaos = active;
  document.body.classList.toggle("chaos", active);
  if ($("chaosIndicator")) $("chaosIndicator").style.display = active ? "inline-block" : "none";
  refreshLayers();
}

function awardPoints(amount) {
  STATE.points += amount;
  STATE.completed += 1;
  const today = new Date().toISOString().slice(0, 10);
  if (STATE.lastActionDay !== today) {
    STATE.streak = STATE.lastActionDay === new Date(Date.now() - 86400000).toISOString().slice(0, 10) ? STATE.streak + 1 : 1;
    STATE.lastActionDay = today;
  }
  store.set("ngh_points", String(STATE.points));
  store.set("ngh_completed", String(STATE.completed));
  store.set("ngh_streak", String(STATE.streak));
  store.set("ngh_lastActionDay", STATE.lastActionDay);
  if (STATE.user && navigator.onLine) {
    update(ref(db, "users/" + STATE.user.name), { points: STATE.points, completed: STATE.completed, streak: STATE.streak, role: STATE.user.role, skill: STATE.user.skill, vehicle: STATE.user.vehicle }).catch(() => {});
  }
  refreshStats();
}

function refreshStats() {
  if ($("queueCount")) $("queueCount").textContent = STATE.queue.length;
  if ($("nodeCount")) $("nodeCount").textContent = Object.keys(STATE.nodes).length;
  if ($("reqCount")) $("reqCount").textContent = Object.values(STATE.requests).filter(r => r.status !== "done").length;
  if ($("pointsCount")) $("pointsCount").textContent = STATE.points;
  if ($("streakCount")) $("streakCount").textContent = STATE.streak;
}

function refreshFeed() {
  const feed = $("feed-list");
  if (!feed) return;
  const items = [];
  Object.entries(STATE.requests).forEach(([id, r]) => { if (r.status !== "done") items.push({ id, kind: "req", ...r }); });
  Object.entries(STATE.supplies).forEach(([id, s]) => { if (s.status !== "claimed") items.push({ id, kind: "sup", ...s }); });
  items.sort((a, b) => (b.ts || 0) - (a.ts || 0));
  if (!items.length) {
    feed.innerHTML = '<div class="empty-state">No live signals yet.</div>';
    return;
  }
  feed.innerHTML = items.slice(0, 25).map(item => {
    const isReq = item.kind === "req";
    const badge = isReq ? (item.urgency || "low") : "donor";
    const title = isReq ? `${escapeHtml(item.item || "Need")}` : `${escapeHtml(item.item || "Supply")}`;
    const metaQty = escapeHtml(item.qty || "—");
    return `
      <div class="feed-item">
        <div class="badge ${badge}">${isReq ? (item.urgency || "need").toUpperCase() : 'SUPPLY'}</div>
        <div class="body">
          <strong>${title}</strong>
          <small>${escapeHtml(item.node || "Unknown node")} · ${timeAgo(item.ts)}</small>
          <div class="meta"><span>QTY <b>${metaQty}</b></span></div>
          <button class="act" data-kind="${item.kind}" data-id="${item.id}">${isReq ? 'RESPOND' : 'CLAIM'}</button>
        </div>
      </div>`;
  }).join("");
  feed.querySelectorAll("button.act").forEach(btn => btn.addEventListener("click", () => handleAction(btn.dataset.kind, btn.dataset.id, btn)));
}

async function handleAction(kind, id, btn) {
  if (!STATE.user) return toast("Login required", "error");
  const path = kind === "req" ? `reqs/${id}` : `dons/${id}`;
  const status = kind === "req" ? "done" : "claimed";
  try {
    await update(ref(db, path), { status, handledBy: STATE.user.name, handledAt: Date.now() });
    btn.textContent = kind === "req" ? "RESPONDED" : "CLAIMED";
    btn.classList.add("done");
    btn.disabled = true;
    awardPoints(kind === "req" ? 10 : 6);
    toast(kind === "req" ? "Signal resolved" : "Supply claimed", "success");
  } catch {
    toast("Action failed", "error");
  }
}

function refreshEngine() {
  const box = $("engine-list") || $("engine-output") || $("enginePanel");
  if (!box || !STATE.user) return;
  const ranked = Object.entries(STATE.requests)
    .filter(([_, r]) => r.status !== "done")
    .map(([id, r]) => {
      const dist = STATE.pos ? haversine(STATE.pos, { lat: r.lat, lng: r.lng }) : 9999;
      const urgencyScore = r.urgency === "critical" ? 100 : r.urgency === "high" ? 70 : r.urgency === "medium" ? 40 : 20;
      const ageMin = Math.max(0, Math.floor((Date.now() - (r.ts || Date.now())) / 60000));
      const score = urgencyScore - dist * 4 + Math.min(ageMin, 30);
      return { id, ...r, dist, score };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, 5);
  box.innerHTML = ranked.length ? ranked.map(r => `<div class="list-item"><span>${escapeHtml(r.item || 'Need')} · ${r.dist.toFixed(1)} km</span><b>${Math.round(r.score)}</b></div>`).join("") : '<div class="empty-state">No active priorities.</div>';
}

function refreshLeaderboard() {
  const box = $("leaderboard") || $("leaderboard-list") || $("analytics-list");
  if (!box) return;
  const users = Object.entries(STATE.users).map(([name, data]) => ({ name, ...(data || {}) })).sort((a, b) => (b.points || 0) - (a.points || 0)).slice(0, 8);
  box.innerHTML = users.length ? users.map((u, i) => `<div class="list-item"><span>#${i + 1} ${escapeHtml(u.name)}</span><b>${u.points || 0}</b></div>`).join("") : '<div class="empty-state">No analytics yet.</div>';
}

async function submitRequest(e) {
  e.preventDefault();
  if (!STATE.user) return toast("Login first", "error");
  if (!STATE.pos) return toast("No GPS — can't broadcast", "error");
  const item = sanitize($("reqItem")?.value);
  const qty = sanitize($("reqQty")?.value);
  const notes = sanitize($("reqNotes")?.value);
  if (!item) return toast("Describe what you need", "error");
  const data = { item, qty, notes, urgency: STATE.selectedUrgency, lat: STATE.pos.lat, lng: STATE.pos.lng, node: STATE.user.name, role: STATE.user.role, ts: Date.now(), status: "open" };
  try {
    if (navigator.onLine) await push(ref(db, "reqs"), data);
    else queueOffline("reqs", data);
    toast(`Signal broadcast: ${item}`, navigator.onLine ? "success" : "warn");
    $("reqForm")?.reset();
    document.querySelectorAll("#reqUrgency button").forEach(x => x.classList.remove("sel", "low", "medium", "high", "critical"));
    const mediumBtn = document.querySelector("#reqUrgency button[data-u='medium']");
    if (mediumBtn) mediumBtn.classList.add("sel", "medium");
    STATE.selectedUrgency = "medium";
  } catch {
    queueOffline("reqs", data);
    toast("Offline — queued for sync", "warn");
  }
}

async function submitSupply(e) {
  e.preventDefault();
  if (!STATE.user) return toast("Login first", "error");
  if (!STATE.pos) return toast("No GPS — can't broadcast", "error");
  const item = sanitize($("donItem")?.value);
  const qty = sanitize($("donQty")?.value);
  const notes = sanitize($("donNotes")?.value);
  if (!item || !qty) return toast("Resource and quantity required", "error");
  const data = { item, qty, notes, lat: STATE.pos.lat, lng: STATE.pos.lng, node: STATE.user.name, role: STATE.user.role, ts: Date.now(), status: "open" };
  try {
    if (navigator.onLine) await push(ref(db, "dons"), data);
    else queueOffline("dons", data);
    toast(`Supply listed: ${item}`, navigator.onLine ? "success" : "warn");
    $("donForm")?.reset();
  } catch {
    queueOffline("dons", data);
    toast("Offline — queued for sync", "warn");
  }
}

async function triggerChaos() {
  if (!STATE.user) return toast("Login first", "error");
  if (!STATE.pos) return toast("No GPS lock", "error");
  const data = { item: "CHAOS ALERT — IMMEDIATE RESPONSE", qty: "Multi-node", notes: `Broadcast by ${STATE.user.name}. 1km radius.`, urgency: "critical", lat: STATE.pos.lat, lng: STATE.pos.lng, node: STATE.user.name, role: STATE.user.role, ts: Date.now(), status: "open", chaos: true };
  try {
    if (navigator.onLine) await push(ref(db, "reqs"), data);
    else queueOffline("reqs", data);
    setChaos(true);
    toast("CHAOS ALERT broadcast to mesh", "error");
  } catch {
    queueOffline("reqs", data);
    toast("Chaos alert queued", "warn");
  }
}

function bindFirebase() {
  onValue(ref(db, "swarm"), snap => {
    STATE.nodes = snap.val() || {};
    const cutoff = Date.now() - 5 * 60 * 1000;
    Object.keys(STATE.nodes).forEach(k => {
      if ((STATE.nodes[k].ts || 0) < cutoff && (!STATE.user || k !== STATE.user.name)) delete STATE.nodes[k];
    });
    refreshStats();
    refreshLayers();
  });
  onValue(ref(db, "reqs"), snap => {
    STATE.requests = snap.val() || {};
    const open = Object.values(STATE.requests).filter(r => r.status !== "done");
    const recentCritical = open.some(r => r.urgency === "critical" && (Date.now() - (r.ts || 0)) < 5 * 60 * 1000);
    setChaos(recentCritical);
    refreshStats();
    refreshFeed();
    refreshEngine();
    refreshLayers();
  });
  onValue(ref(db, "dons"), snap => {
    STATE.supplies = snap.val() || {};
    refreshFeed();
    refreshLayers();
  });
  onValue(ref(db, "users"), snap => {
    STATE.users = snap.val() || {};
    refreshLeaderboard();
  });
}

function bindUI() {
  document.querySelectorAll(".tab").forEach(t => {
    t.addEventListener("click", () => {
      document.querySelectorAll(".tab").forEach(x => x.classList.remove("active"));
      document.querySelectorAll(".panel").forEach(x => x.classList.remove("active"));
      t.classList.add("active");
      const panel = $("panel-" + t.dataset.panel);
      if (panel) panel.classList.add("active");
    });
  });
  document.querySelectorAll("#reqUrgency button").forEach(b => {
    b.addEventListener("click", () => {
      document.querySelectorAll("#reqUrgency button").forEach(x => x.classList.remove("sel", "low", "medium", "high", "critical"));
      b.classList.add("sel", b.dataset.u);
      STATE.selectedUrgency = b.dataset.u;
    });
  });
  $("reqForm")?.addEventListener("submit", submitRequest);
  $("donForm")?.addEventListener("submit", submitSupply);
  $("chaosBtn")?.addEventListener("click", triggerChaos);
  $("centerSelfBtn")?.addEventListener("click", () => {
    if (!STATE.pos || !deckgl || !map) return toast("No GPS lock yet", "warn");
    const view = { longitude: STATE.pos.lng, latitude: STATE.pos.lat, zoom: 14, pitch: 40, bearing: 0, transitionDuration: 800 };
    deckgl.setProps({ initialViewState: view });
    map.jumpTo({ center: [STATE.pos.lng, STATE.pos.lat], zoom: 14, pitch: 40 });
  });
  $("lockSignalBtn")?.addEventListener("click", () => {
    if (!STATE.pos) return toast("Acquiring GPS lock...", "warn");
    publishNode();
    toast("Signal anchor locked to mesh", "success");
  });
}

async function login() {
  const name = sanitize($("loginName")?.value).toUpperCase();
  const pin = sanitize($("loginPin")?.value);
  const role = $("loginRole")?.value || "Volunteer";
  const vehicle = $("loginVehicle")?.value || "On Foot";
  const skill = $("loginSkill")?.value || "General Relief";
  if (!name || !/^\d{4}$/.test(pin)) return toast("Valid Node ID and 4-digit PIN required", "error");
  const btn = $("loginBtn");
  if (btn) { btn.disabled = true; btn.textContent = "VERIFYING..."; }
  try {
    if (navigator.onLine) {
      const snap = await get(ref(db, "users/" + name));
      if (snap.exists()) {
        const cloud = snap.val();
        if (cloud.pin && cloud.pin !== pin) throw new Error("Node ID taken — wrong PIN");
        STATE.points = cloud.points || 0;
        STATE.completed = cloud.completed || 0;
        STATE.streak = cloud.streak || 0;
      }
      await update(ref(db, "users/" + name), { pin, role, vehicle, skill, points: STATE.points, completed: STATE.completed, streak: STATE.streak });
    }
    STATE.user = { name, pin, role, vehicle, skill };
    store.set("ngh_user", JSON.stringify(STATE.user));
    store.set("ngh_points", String(STATE.points));
    store.set("ngh_completed", String(STATE.completed));
    store.set("ngh_streak", String(STATE.streak));
    enterApp();
  } catch (e) {
    toast(e.message || "Login failed", "error");
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = "INITIALIZE NODE"; }
  }
}

function enterApp() {
  document.body.classList.add("logged-in");
  if ($("nodeLabel")) $("nodeLabel").textContent = `— ${STATE.user.name} · ${STATE.user.role.toUpperCase()}`;
  initMap();
  startGPS();
  bindFirebase();
  bindUI();
  refreshStats();
  refreshFeed();
  refreshEngine();
  refreshLeaderboard();
  toast(`Node ${STATE.user.name} online`, "success");
}

function logout() {
  if (STATE.posWatchId != null && navigator.geolocation) navigator.geolocation.clearWatch(STATE.posWatchId);
  if (STATE.user && navigator.onLine) remove(ref(db, "swarm/" + STATE.user.name)).catch(() => {});
  store.remove("ngh_user");
  location.reload();
}

window.addEventListener("online", () => { document.body.classList.remove("offline"); flushQueue(); });
window.addEventListener("offline", () => { document.body.classList.add("offline"); });
if (!navigator.onLine) document.body.classList.add("offline");
setInterval(flushQueue, 20000);

document.addEventListener("DOMContentLoaded", () => {
  $("loginBtn")?.addEventListener("click", login);
  $("loginPin")?.addEventListener("keydown", e => { if (e.key === "Enter") login(); });
  $("logoutBtn")?.addEventListener("click", logout);
  if ($("queueCount")) $("queueCount").textContent = STATE.queue.length;
  const saved = store.get("ngh_user");
  if (saved) {
    try { STATE.user = JSON.parse(saved); enterApp(); }
    catch { store.remove("ngh_user"); }
  }
});