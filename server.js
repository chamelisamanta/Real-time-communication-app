const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const path = require("path");

const PORT = process.env.PORT || 3000;
const SECRET = process.env.JWT_SECRET || "replace-this-secret-before-production";
const PUBLIC_DIR = path.join(__dirname, "public");
const users = new Map();
const clients = new Map();
const rooms = new Map();

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8"
};

function json(res, status, payload) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 1_000_000) req.destroy();
    });
    req.on("end", () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (error) {
        reject(error);
      }
    });
  });
}

function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  const [salt, hash] = stored.split(":");
  const candidate = crypto.scryptSync(password, salt, 64);
  return crypto.timingSafeEqual(Buffer.from(hash, "hex"), candidate);
}

function base64url(input) {
  return Buffer.from(input).toString("base64url");
}

function signToken(username) {
  const header = base64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = base64url(JSON.stringify({ username, exp: Date.now() + 8 * 60 * 60 * 1000 }));
  const signature = crypto.createHmac("sha256", SECRET).update(`${header}.${payload}`).digest("base64url");
  return `${header}.${payload}.${signature}`;
}

function verifyToken(token) {
  const [header, payload, signature] = String(token || "").split(".");
  if (!header || !payload || !signature) return null;
  const expected = crypto.createHmac("sha256", SECRET).update(`${header}.${payload}`).digest("base64url");
  if (!crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return null;
  const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  return data.exp > Date.now() ? data : null;
}

function sendEvent(client, type, payload) {
  client.res.write(`event: ${type}\n`);
  client.res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

function roomUsers(roomId) {
  return [...(rooms.get(roomId) || new Set())]
    .map((id) => clients.get(id))
    .filter(Boolean)
    .map(({ id, username }) => ({ id, username }));
}

function broadcast(roomId, type, payload, exceptId) {
  for (const id of rooms.get(roomId) || []) {
    if (id === exceptId) continue;
    const client = clients.get(id);
    if (client) sendEvent(client, type, payload);
  }
}

function leaveRoom(id) {
  const client = clients.get(id);
  if (!client) return;
  const members = rooms.get(client.roomId);
  if (members) {
    members.delete(id);
    broadcast(client.roomId, "peer:left", id);
    broadcast(client.roomId, "room:users", roomUsers(client.roomId));
  }
  clients.delete(id);
}

async function handleApi(req, res, pathname) {
  if (pathname === "/api/register" && req.method === "POST") {
    const body = await readJson(req);
    const username = String(body.username || "").trim().toLowerCase();
    const password = String(body.password || "");
    if (username.length < 3 || password.length < 6) return json(res, 400, { message: "Use a username with 3+ chars and password with 6+ chars." });
    if (users.has(username)) return json(res, 409, { message: "That username is already registered." });
    users.set(username, { username, passwordHash: hashPassword(password) });
    return json(res, 200, { token: signToken(username), username });
  }

  if (pathname === "/api/login" && req.method === "POST") {
    const body = await readJson(req);
    const username = String(body.username || "").trim().toLowerCase();
    const password = String(body.password || "");
    const user = users.get(username);
    if (!user || !verifyPassword(password, user.passwordHash)) return json(res, 401, { message: "Invalid username or password." });
    return json(res, 200, { token: signToken(username), username });
  }

  if (pathname === "/api/events" && req.method === "GET") {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const user = verifyToken(url.searchParams.get("token"));
    if (!user) return json(res, 401, { message: "Authentication failed." });

    const id = url.searchParams.get("clientId") || crypto.randomUUID();
    const roomId = String(url.searchParams.get("roomId") || "team-room").trim() || "team-room";
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive"
    });
    res.write("\n");

    clients.set(id, { id, username: user.username, roomId, res });
    if (!rooms.has(roomId)) rooms.set(roomId, new Set());
    rooms.get(roomId).add(id);

    sendEvent(clients.get(id), "room:joined", {
      selfId: id,
      users: roomUsers(roomId),
      encryptionSalt: crypto.createHash("sha256").update(roomId).digest("hex").slice(0, 16)
    });
    broadcast(roomId, "peer:joined", { id, username: user.username }, id);
    broadcast(roomId, "room:users", roomUsers(roomId));

    req.on("close", () => leaveRoom(id));
    return;
  }

  const user = verifyToken(req.headers.authorization?.replace("Bearer ", ""));
  if (!user) return json(res, 401, { message: "Authentication failed." });

  if (pathname === "/api/signal" && req.method === "POST") {
    const body = await readJson(req);
    const target = clients.get(body.to);
    if (target) sendEvent(target, body.type, { from: body.from, username: user.username, description: body.description, candidate: body.candidate });
    return json(res, 200, { ok: true });
  }

  if (pathname === "/api/broadcast" && req.method === "POST") {
    const body = await readJson(req);
    broadcast(body.roomId, body.type, { ...body.payload, from: user.username, id: crypto.randomUUID(), sentAt: new Date().toISOString() }, body.exceptId);
    return json(res, 200, { ok: true });
  }

  return json(res, 404, { message: "Not found." });
}

function serveStatic(req, res, pathname) {
  const safePath = pathname === "/" ? "/index.html" : pathname;
  const filePath = path.normalize(path.join(PUBLIC_DIR, safePath));
  if (!filePath.startsWith(PUBLIC_DIR)) return json(res, 403, { message: "Forbidden." });
  fs.readFile(filePath, (error, data) => {
    if (error) return json(res, 404, { message: "Not found." });
    res.writeHead(200, { "Content-Type": mimeTypes[path.extname(filePath)] || "application/octet-stream" });
    res.end(data);
  });
}

http.createServer((req, res) => {
  const { pathname } = new URL(req.url, `http://${req.headers.host}`);
  if (pathname.startsWith("/api/")) {
    handleApi(req, res, pathname).catch(() => json(res, 500, { message: "Server error." }));
  } else {
    serveStatic(req, res, pathname);
  }
}).listen(PORT, () => {
  console.log(`Real-time communication app running at http://localhost:${PORT}`);
});
