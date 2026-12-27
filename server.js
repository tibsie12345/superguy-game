"use strict";

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const PORT = Number(process.env.PORT) || 3000;
const MAX_PLAYERS = 4;
const MAX_ROOMS = 100;
const LEVEL_COUNT = 100;
const HEROES = new Set(["zip", "cinder", "mica", "rex"]);
const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const OWNER_CHEAT_CODE = process.env.SUPERGUY_CHEAT_CODE || "";
const HTML_PATH = path.join(__dirname, "skybolt-arena.html");
const SCORES_PATH = path.join(__dirname, "leaderboard.json");
const rooms = new Map();
const joinAttempts = new Map();

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function readLeaderboard() {
  try {
    const data = JSON.parse(fs.readFileSync(SCORES_PATH, "utf8"));
    if (!Array.isArray(data)) throw new Error("Leaderboardbestand moet een lijst zijn.");
    return new Map(data
      .filter(row => row && typeof row.name === "string" && Number.isInteger(row.levels) && Number.isInteger(row.coins))
      .map(row => [row.name.toLowerCase(), { name: row.name, levels: row.levels, coins: row.coins }]));
  } catch (error) {
    if (error.code === "ENOENT") return new Map();
    throw error;
  }
}
let leaderboard = readLeaderboard();

function sendJson(response, status, body) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  });
  response.end(JSON.stringify(body));
}

async function readJson(request) {
  let raw = "";
  for await (const chunk of request) {
    raw += chunk;
    if (raw.length > 8192) throw new HttpError(413, "Verzoek is te groot.");
  }
  try {
    return JSON.parse(raw || "{}");
  } catch {
    throw new HttpError(400, "Ongeldige JSON.");
  }
}

function cleanName(value) {
  if (typeof value !== "string") throw new HttpError(400, "Vul een spelersnaam in.");
  const name = value.trim().replace(/[^\p{L}\p{N} _-]/gu, "").slice(0, 20);
  if (!name) throw new HttpError(400, "Gebruik een naam met letters of cijfers.");
  return name;
}

function cleanHero(value) {
  return HEROES.has(value) ? value : "zip";
}

function checkJoinRateLimit(ip) {
  const now = Date.now();
  const record = joinAttempts.get(ip);
  if (!record || now - record.startedAt > 60000) {
    joinAttempts.set(ip, { startedAt: now, count: 1 });
    return;
  }
  if (record.count >= 20) throw new HttpError(429, "Te veel pogingen. Probeer het over een minuut opnieuw.");
  record.count++;
}

function isOwnerCheatCode(value) {
  if (!OWNER_CHEAT_CODE || typeof value !== "string") return false;
  const candidate = Buffer.from(value.trim().toUpperCase());
  const expected = Buffer.from(OWNER_CHEAT_CODE.trim().toUpperCase());
  return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
}

function makeCode() {
  let code;
  do {
    code = Array.from({ length: 6 }, () => CODE_CHARS[crypto.randomInt(CODE_CHARS.length)]).join("");
  } while (rooms.has(code));
  return code;
}

function healthForLevel(index) {
  return [10, 15, 17, 20][index] ?? 20 + (index - 3) * 3;
}

function rewardForLevel(index) {
  return [3, 5, 10, 20][index] ?? 3;
}

function publicPlayer(player) {
  return {
    id: player.id,
    name: player.name,
    heroId: player.heroId,
    x: player.x,
    y: player.y,
    face: player.face
  };
}

function roomPlayers(room) {
  return [...room.players.values()].map(publicPlayer);
}

function sendToPlayer(player, message) {
  const data = `data: ${JSON.stringify(message)}\n\n`;
  for (const stream of player.streams) {
    if (!stream.destroyed) stream.write(data);
  }
}

function broadcast(room, message) {
  const data = `data: ${JSON.stringify(message)}\n\n`;
  for (const player of room.players.values()) {
    for (const stream of player.streams) {
      if (!stream.destroyed) stream.write(data);
    }
  }
}

function persistLeaderboard(nextBoard) {
  const rows = [...nextBoard.values()]
    .sort((a, b) => b.levels - a.levels || b.coins - a.coins || a.name.localeCompare(b.name))
    .slice(0, 1000);
  const temporaryPath = `${SCORES_PATH}.tmp`;
  fs.writeFileSync(temporaryPath, JSON.stringify(rows, null, 2), { mode: 0o600 });
  fs.renameSync(temporaryPath, SCORES_PATH);
  leaderboard = new Map(rows.map(row => [row.name.toLowerCase(), row]));
}

function leaderboardEntries() {
  return [...leaderboard.values()]
    .sort((a, b) => b.levels - a.levels || b.coins - a.coins || a.name.localeCompare(b.name))
    .slice(0, 10);
}

function playerFor(room, playerId) {
  const player = room?.players.get(playerId);
  if (!player) throw new HttpError(404, "Speler of lobby niet gevonden.");
  player.lastSeen = Date.now();
  return player;
}

function addPlayer(room, name, heroId) {
  if (room.players.size >= MAX_PLAYERS) throw new HttpError(409, "Deze lobby zit vol (maximaal 4 spelers).");
  const player = {
    id: crypto.randomUUID(),
    name,
    heroId: cleanHero(heroId),
    x: 150,
    y: 410,
    face: 1,
    streams: new Set(),
    lastSeen: Date.now(),
    lastAttackAt: 0,
    superReadyAt: 0
  };
  room.players.set(player.id, player);
  return player;
}

function levelStarted(room) {
  return {
    type: "level_started",
    levelIndex: room.levelIndex,
    bossHp: room.bossHp,
    bossMaxHp: healthForLevel(room.levelIndex),
    playing: room.playing,
    stageWon: room.stageWon,
    players: roomPlayers(room)
  };
}

function snapshot(room) {
  return {
    type: "snapshot",
    code: room.code,
    levelIndex: room.levelIndex,
    bossHp: room.bossHp,
    bossMaxHp: healthForLevel(room.levelIndex),
    playing: room.playing,
    stageWon: room.stageWon,
    players: roomPlayers(room)
  };
}

function awardRoom(room) {
  const reward = rewardForLevel(room.levelIndex);
  const nextBoard = new Map(leaderboard);
  for (const player of room.players.values()) {
    const key = player.name.toLowerCase();
    const previous = nextBoard.get(key) || { name: player.name, levels: 0, coins: 0 };
    nextBoard.set(key, { name: player.name, levels: previous.levels + 1, coins: previous.coins + reward });
  }
  persistLeaderboard(nextBoard);
  return reward;
}

function completeLevel(room) {
  const reward = awardRoom(room);
  room.bossHp = 0;
  room.stageWon = true;
  room.playing = false;
  broadcast(room, {
    type: "level_complete",
    levelIndex: room.levelIndex,
    reward,
    final: room.levelIndex === LEVEL_COUNT - 1
  });
  broadcast(room, { type: "leaderboard", entries: leaderboardEntries() });
}

function removePlayer(room, playerId) {
  const player = room.players.get(playerId);
  if (!player) return;
  room.players.delete(playerId);
  for (const stream of player.streams) stream.end();
  if (room.players.size === 0) {
    rooms.delete(room.code);
  } else {
    broadcast(room, { type: "players_update", players: roomPlayers(room) });
  }
}

function requireRoom(code) {
  const room = rooms.get(String(code || "").toUpperCase());
  if (!room) throw new HttpError(404, "Lobby niet gevonden. Controleer de code.");
  return room;
}

function createRoom(body) {
  if (rooms.size >= MAX_ROOMS) throw new HttpError(503, "Er zijn tijdelijk te veel actieve lobby's.");
  const code = makeCode();
  const room = {
    code,
    levelIndex: 0,
    bossHp: healthForLevel(0),
    playing: false,
    stageWon: false,
    players: new Map()
  };
  const player = addPlayer(room, cleanName(body.name), body.heroId);
  rooms.set(code, room);
  return { code, player: publicPlayer(player) };
}

function joinRoom(body) {
  const room = requireRoom(body.code);
  const player = addPlayer(room, cleanName(body.name), body.heroId);
  broadcast(room, { type: "players_update", players: roomPlayers(room) });
  return { code: room.code, player: publicPlayer(player), snapshot: snapshot(room) };
}

function applyAction(room, player, action, data) {
  if (action === "hero") {
    player.heroId = cleanHero(data.heroId);
    broadcast(room, { type: "players_update", players: roomPlayers(room) });
  } else if (action === "position") {
    if (!Number.isFinite(data.x) || !Number.isFinite(data.y)) throw new HttpError(400, "Ongeldige spelerspositie.");
    player.x = Math.max(28, Math.min(932, data.x));
    player.y = Math.max(62, Math.min(448, data.y));
    player.face = data.face < 0 ? -1 : 1;
    broadcast(room, { type: "player_moved", player: publicPlayer(player) });
  } else if (action === "start") {
    if (!room.stageWon) {
      room.playing = true;
      broadcast(room, levelStarted(room));
    }
  } else if (action === "attack" || action === "super") {
    if (!room.playing || room.stageWon) throw new HttpError(409, "De level is niet actief.");
    const now = Date.now();
    let damage = player.heroId === "rex" ? 2 : 1;
    if (action === "super") {
      if (!["mica", "rex"].includes(player.heroId)) throw new HttpError(403, "Deze held kan geen superaanval gebruiken.");
      if (now < player.superReadyAt) throw new HttpError(429, "De superaanval is nog aan het opladen.");
      player.superReadyAt = now + 20000;
      damage = player.heroId === "rex" ? 10 : 5;
    } else {
      if (Math.abs(player.x - 735) >= 92 || Math.abs(player.y - 372) >= 82) {
        throw new HttpError(403, "Ga dichter bij de baas staan om aan te vallen.");
      }
      if (now - player.lastAttackAt < 250) throw new HttpError(429, "Wacht even voor de volgende aanval.");
      player.lastAttackAt = now;
    }
    room.bossHp = Math.max(0, room.bossHp - damage);
    if (room.bossHp === 0) {
      completeLevel(room);
    } else {
      broadcast(room, { type: "boss_update", bossHp: room.bossHp, kind: action, attackerId: player.id });
    }
  } else if (action === "next") {
    if (!room.stageWon || room.levelIndex >= LEVEL_COUNT - 1) throw new HttpError(409, "Er is geen volgend level beschikbaar.");
    room.levelIndex++;
    room.bossHp = healthForLevel(room.levelIndex);
    room.stageWon = false;
    room.playing = false;
    for (const member of room.players.values()) {
      member.x = 150;
      member.y = 410;
      member.lastAttackAt = 0;
    }
    broadcast(room, levelStarted(room));
  } else if (action === "restart") {
    if (!room.stageWon || room.levelIndex !== LEVEL_COUNT - 1) throw new HttpError(409, "Het laatste level is nog niet gehaald.");
    room.levelIndex = 0;
    room.bossHp = healthForLevel(0);
    room.stageWon = false;
    room.playing = false;
    broadcast(room, levelStarted(room));
  } else {
    throw new HttpError(400, "Onbekende lobbyactie.");
  }
}

async function route(request, response) {
  const url = new URL(request.url, `http://${request.headers.host || "localhost"}`);
  if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/skybolt-arena.html")) {
    response.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
    });
    fs.createReadStream(HTML_PATH).pipe(response);
    return;
  }
  if (request.method === "GET" && url.pathname === "/favicon.ico") {
    response.writeHead(204);
    response.end();
    return;
  }
  if (request.method === "GET" && url.pathname === "/api/leaderboard") {
    sendJson(response, 200, { entries: leaderboardEntries() });
    return;
  }
  if (request.method === "GET" && url.pathname === "/api/events") {
    const room = requireRoom(url.searchParams.get("code"));
    const player = playerFor(room, url.searchParams.get("playerId"));
    response.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "Connection": "keep-alive",
      "X-Accel-Buffering": "no"
    });
    response.write(": connected\n\n");
    player.streams.add(response);
    response.write(`data: ${JSON.stringify(snapshot(room))}\n\n`);
    const heartbeat = setInterval(() => {
      if (!response.destroyed) response.write(": heartbeat\n\n");
    }, 20000);
    response.on("close", () => {
      clearInterval(heartbeat);
      player.streams.delete(response);
      player.lastSeen = Date.now();
    });
    return;
  }
  if (request.method !== "POST") {
    sendJson(response, 404, { error: "Route niet gevonden." });
    return;
  }

  const body = await readJson(request);
  if (url.pathname === "/api/lobby/create") {
    sendJson(response, 201, createRoom(body));
  } else if (url.pathname === "/api/lobby/join") {
    checkJoinRateLimit(request.socket.remoteAddress || "unknown");
    if (isOwnerCheatCode(body.code)) {
      sendJson(response, 200, { cheat: true, coins: 100, unlockedHeroes: [...HEROES] });
    } else {
      sendJson(response, 200, joinRoom(body));
    }
  } else if (url.pathname === "/api/lobby/leave") {
    const room = requireRoom(body.code);
    playerFor(room, body.playerId);
    removePlayer(room, body.playerId);
    sendJson(response, 200, { ok: true });
  } else if (url.pathname === "/api/lobby/action") {
    const room = requireRoom(body.code);
    const player = playerFor(room, body.playerId);
    applyAction(room, player, body.action, body.data || {});
    sendJson(response, 200, { ok: true });
  } else {
    sendJson(response, 404, { error: "Route niet gevonden." });
  }
}

const server = http.createServer((request, response) => {
  route(request, response).catch(error => {
    const status = error instanceof HttpError ? error.status : 500;
    if (status === 500) console.error("Serverfout:", error);
    if (!response.headersSent) sendJson(response, status, { error: status === 500 ? "Interne serverfout." : error.message });
    else response.end();
  });
});

setInterval(() => {
  const cutoff = Date.now() - 120000;
  for (const room of rooms.values()) {
    for (const player of room.players.values()) {
      if (player.streams.size === 0 && player.lastSeen < cutoff) removePlayer(room, player.id);
    }
  }
}, 30000).unref();

server.listen(PORT, "0.0.0.0", () => {
  console.log(`SuperGuy server draait op http://localhost:${PORT}`);
});
