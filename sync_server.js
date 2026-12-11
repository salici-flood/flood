const http = require("http");
const fs = require("fs");
const path = require("path");

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || "0.0.0.0";
const STORE_FILE = path.join(__dirname, "shared_state.json");

const DEFAULT_PAYLOAD = {
  users: [],
  claimedUsernames: [],
  userPlaylists: {},
  userFriends: {},
  userFriendRequests: {},
  userListening: {},
  followedPlaylists: {},
  tracks: [],
  updatedAt: Date.now() / 1000,
};

function readStore() {
  try {
    if (!fs.existsSync(STORE_FILE)) {
      const initial = { ...DEFAULT_PAYLOAD, updatedAt: Date.now() / 1000 };
      fs.writeFileSync(STORE_FILE, JSON.stringify(initial, null, 2), "utf8");
      return initial;
    }
    const raw = fs.readFileSync(STORE_FILE, "utf8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : { ...DEFAULT_PAYLOAD };
  } catch (_) {
    return { ...DEFAULT_PAYLOAD };
  }
}

function writeStore(obj) {
  const tmp = STORE_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), "utf8");
  fs.renameSync(tmp, STORE_FILE);
}

function cleanUsername(val) {
  return String(val || "").trim().toLowerCase().replace(/^@+/, "");
}

function mergeArraysUnique(a = [], b = []) {
  return [...new Set([...a, ...b].map(cleanUsername).filter(Boolean))];
}

function mergeState(current, incoming) {
  const out = {
    ...DEFAULT_PAYLOAD,
    ...current,
  };

  const usersMap = new Map();
  for (const u of current.users || []) {
    const uname = cleanUsername(u && u.username);
    if (uname) {
      usersMap.set(uname, { username: uname, password: String((u && u.password) || "") });
    }
  }
  for (const u of (incoming && incoming.users) || []) {
    const uname = cleanUsername(u && u.username);
    if (uname) {
      const prev = usersMap.get(uname);
      const nextPwd = String((u && u.password) || "");
      usersMap.set(uname, { username: uname, password: nextPwd || (prev ? prev.password : "") });
    }
  }
  out.users = Array.from(usersMap.values());
  out.claimedUsernames = mergeArraysUnique(
    [...(current.claimedUsernames || []), ...Array.from(usersMap.keys())],
    (incoming && incoming.claimedUsernames) || []
  );

  for (const dictKey of ["userFriends", "userFriendRequests"]) {
    const mergedDict = { ...(current[dictKey] || {}) };
    const incDict = (incoming && incoming[dictKey]) || {};
    const keys = new Set([...Object.keys(mergedDict), ...Object.keys(incDict)]);
    for (const k of keys) {
      const ck = cleanUsername(k);
      if (!ck) continue;
      mergedDict[ck] = mergeArraysUnique(mergedDict[ck] || [], incDict[k] || []);
    }
    out[dictKey] = mergedDict;
  }

  const mergedListening = { ...(current.userListening || {}) };
  const incListening = (incoming && incoming.userListening) || {};
  for (const k of new Set([...Object.keys(mergedListening), ...Object.keys(incListening)])) {
    const ck = cleanUsername(k);
    if (!ck) continue;
    const a = mergedListening[ck];
    const b = incListening[ck];
    if (a && b) {
      mergedListening[ck] = Number(a.updatedAt || 0) >= Number(b.updatedAt || 0) ? a : b;
    } else {
      mergedListening[ck] = a || b;
    }
  }
  out.userListening = mergedListening;

  out.userPlaylists = {
    ...(current.userPlaylists || {}),
    ...((incoming && incoming.userPlaylists) || {}),
  };
  out.followedPlaylists = {
    ...(current.followedPlaylists || {}),
    ...((incoming && incoming.followedPlaylists) || {}),
  };

  const tracksMap = new Map();
  for (const t of current.tracks || []) {
    if (t && t.id && t.id !== "t-1") tracksMap.set(String(t.id), t);
  }
  for (const t of (incoming && incoming.tracks) || []) {
    if (t && t.id && t.id !== "t-1" && !tracksMap.has(String(t.id))) {
      tracksMap.set(String(t.id), t);
    }
  }
  out.tracks = Array.from(tracksMap.values());
  out.updatedAt = Date.now() / 1000;
  return out;
}

const server = http.createServer((req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET,PUT,POST,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }

  const urlPath = (req.url || "/").split("?")[0];
  if (urlPath === "/health") {
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ok: true, status: "ready" }));
    return;
  }

  if (urlPath !== "/flood-state" && urlPath !== "/") {
    res.writeHead(404, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ok: false, error: "Not found" }));
    return;
  }

  if (req.method === "GET") {
    const data = readStore();
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(data));
    return;
  }

  if (req.method === "PUT" || req.method === "POST") {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk.toString("utf8");
      if (body.length > 10 * 1024 * 1024) {
        req.destroy();
      }
    });
    req.on("end", () => {
      try {
        const incoming = body ? JSON.parse(body) : {};
        const current = readStore();
        const nextState = mergeState(current, incoming);
        writeStore(nextState);
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: true, updatedAt: nextState.updatedAt }));
      } catch (err) {
        res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
    });
    return;
  }

  res.writeHead(405, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify({ ok: false, error: "Method not allowed" }));
});

server.listen(PORT, HOST, () => {
  console.log(`Flood Sync Server running on http://${HOST}:${PORT}/flood-state`);
});