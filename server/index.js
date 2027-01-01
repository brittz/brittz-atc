// ============================================================
// server/index.js — HTTP estático (raiz do projeto) + WebSocket (/ws)
// Ver docs/ARQUITETURA-MP.md §3, §4, §7, §8.
// ============================================================
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const { SessionManager } = require('./sessions.js');
const { createStore } = require('./store.js');

const ROOT = path.resolve(__dirname, '..');
const PORT = process.env.PORT || 8124;
const NICK_RE = /^[A-Za-z0-9]{2,16}$/;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

// ---------- HTTP estático (sem path traversal) ----------
function handleStatic(req, res) {
  let urlPath;
  try { urlPath = decodeURIComponent(req.url.split('?')[0]); }
  catch (e) { res.writeHead(400); res.end('Bad request'); return; }
  if (urlPath === '/' || urlPath === '') urlPath = '/index.html';

  // normaliza e recusa qualquer caminho que escape da raiz do projeto
  const filePath = path.normalize(path.join(ROOT, urlPath));
  if (filePath !== ROOT && !filePath.startsWith(ROOT + path.sep)) {
    res.writeHead(403); res.end('Forbidden'); return;
  }
  // nunca servir arquivos/pastas ocultos (.git, .env, .claude...) nem as
  // dependências e o código do servidor
  const rel = path.relative(ROOT, filePath).split(path.sep);
  if (rel.some(seg => seg.startsWith('.')) || rel[0] === 'server' || rel.includes('node_modules')) {
    res.writeHead(404); res.end('Not found'); return;
  }

  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) { res.writeHead(404); res.end('Not found'); return; }
    const ext = path.extname(filePath).toLowerCase();
    // no-cache: o navegador revalida a cada visita, então um deploy novo chega
    // sem precisar de Ctrl+F5 (pendência do PLANO-ONLINE §8.5)
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    fs.createReadStream(filePath).pipe(res);
  });
}

const store = createStore();
const manager = new SessionManager(store);

const server = http.createServer((req, res) => {
  // verificação de saúde usada pelo container (Dockerfile/Coolify)
  if (req.url === '/saude') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ ok: true, sessoes: manager.sessions ? manager.sessions.size : undefined }));
    return;
  }
  try { handleStatic(req, res); }
  catch (e) { res.writeHead(500); res.end('Erro interno'); }
});

const wss = new WebSocketServer({ server, path: '/ws' });

function safeSend(ws, obj) {
  if (ws.readyState === ws.OPEN) {
    try { ws.send(JSON.stringify(obj)); } catch (e) { /* conexão fechando, ignora */ }
  }
}

function onDisconnect(conn) {
  if (conn.session) {
    conn.session.removePlayer(conn.nick);
    conn.session.broadcastSession();
    conn.session = null;
  }
}

// roteia uma mensagem já parseada (§3 do contrato)
function route(conn, msg) {
  if (!msg || typeof msg.t !== 'string') return safeSend(conn.ws, { t: 'error', msg: 'mensagem inválida' });

  switch (msg.t) {
    case 'hello': {
      const nick = String(msg.nick || '');
      if (!NICK_RE.test(nick)) return safeSend(conn.ws, { t: 'error', msg: 'nick inválido (2-16 alfanumérico)' });
      conn.nick = nick;
      safeSend(conn.ws, { t: 'hello-ok', nick });
      break;
    }

    case 'create': {
      if (!conn.nick) return safeSend(conn.ws, { t: 'error', msg: 'diga hello antes' });
      if (conn.session) return safeSend(conn.ws, { t: 'error', msg: 'já está em uma sessão' });
      const cfg = typeof msg.cfg === 'string' ? msg.cfg : undefined;
      const traffic = typeof msg.traffic === 'string' ? msg.traffic : undefined;
      const historicalAirlines = !!msg.historicalAirlines;
      const session = manager.create(conn.nick, conn.ws, cfg, traffic, { historicalAirlines });
      conn.session = session;
      safeSend(conn.ws, session.sessionSnapshot());
      break;
    }

    case 'join': {
      if (!conn.nick) return safeSend(conn.ws, { t: 'error', msg: 'diga hello antes' });
      if (conn.session) return safeSend(conn.ws, { t: 'error', msg: 'já está em uma sessão' });
      const code = String(msg.code || '');
      const r = manager.join(code, conn.nick, conn.ws);
      if (!r.ok) return safeSend(conn.ws, { t: 'error', msg: r.msg });
      conn.session = r.session;
      // sessão já em andamento: manda o estado inicial pro recém-chegado agora;
      // os próximos snaps (1 Hz) chegam pelo laço normal
      if (r.session.state === 'ativa' && r.session.airportJson) {
        safeSend(conn.ws, {
          t: 'start', airport: r.session.airportJson, cfg: r.session.cfg,
          time: r.session.core ? r.session.core.time : 0,
        });
      }
      r.session.broadcastSession();
      break;
    }

    case 'position': {
      if (!conn.session) return safeSend(conn.ws, { t: 'error', msg: 'entre em uma sessão primeiro' });
      const r = conn.session.setPosition(conn.nick, msg.pos);
      if (!r.ok) return safeSend(conn.ws, { t: 'error', msg: r.msg });
      conn.session.broadcastSession();
      break;
    }

    case 'start': {
      if (!conn.session) return safeSend(conn.ws, { t: 'error', msg: 'entre em uma sessão primeiro' });
      const r = conn.session.start(conn.nick);
      if (!r.ok) return safeSend(conn.ws, { t: 'error', msg: r.msg });
      break;
    }

    case 'cmd': {
      if (!conn.session) return safeSend(conn.ws, { t: 'error', msg: 'entre em uma sessão primeiro' });
      const r = conn.session.cmd(conn.nick, String(msg.line || ''));
      if (!r.ok) safeSend(conn.ws, { t: 'error', msg: r.msg });
      break;
    }

    case 'chat': {
      if (!conn.session) return safeSend(conn.ws, { t: 'error', msg: 'entre em uma sessão primeiro' });
      const to = msg.to ? String(msg.to) : undefined;
      const r = conn.session.chat(conn.nick, String(msg.text || ''), to);
      if (!r.ok) safeSend(conn.ws, { t: 'error', msg: r.msg });
      break;
    }

    case 'setconfig': {
      if (!conn.session) return safeSend(conn.ws, { t: 'error', msg: 'entre em uma sessão primeiro' });
      const r = conn.session.setConfig(conn.nick, msg.cfg);
      if (!r.ok) safeSend(conn.ws, { t: 'error', msg: r.msg });
      break;
    }

    case 'setrunwayuse': {
      if (!conn.session) return safeSend(conn.ws, { t: 'error', msg: 'entre em uma sessão primeiro' });
      const r = conn.session.setRunwayUse(conn.nick, msg.rwy, msg.use);
      if (!r.ok) safeSend(conn.ws, { t: 'error', msg: r.msg });
      break;
    }

    case 'handoff': {
      if (!conn.session) return safeSend(conn.ws, { t: 'error', msg: 'entre em uma sessão primeiro' });
      const r = conn.session.answerHandoff(conn.nick, msg.cs, !!msg.accept);
      if (!r.ok) safeSend(conn.ws, { t: 'error', msg: r.msg });
      break;
    }

    case 'leave': {
      onDisconnect(conn);
      break;
    }

    default:
      safeSend(conn.ws, { t: 'error', msg: 'tipo de mensagem desconhecido: ' + msg.t });
  }
}

// heartbeat: ping a cada 30 s mantém a conexão viva atrás do proxy (Traefik
// do Coolify) e derruba conexões mortas que não respondem ao pong
const HEARTBEAT_MS = 30000;
const heartbeat = setInterval(() => {
  wss.clients.forEach(ws => {
    if (ws.isAlive === false) { try { ws.terminate(); } catch (e) {} return; }
    ws.isAlive = false;
    try { ws.ping(); } catch (e) {}
  });
}, HEARTBEAT_MS);
heartbeat.unref();

wss.on('connection', (ws) => {
  const conn = { ws, nick: null, session: null };
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch (e) {
      safeSend(ws, { t: 'error', msg: 'JSON inválido' });
      return;
    }
    try {
      route(conn, msg);
    } catch (e) {
      console.warn('[ws] erro ao processar mensagem:', e.message);
      safeSend(ws, { t: 'error', msg: 'erro interno ao processar mensagem' });
    }
  });

  ws.on('close', () => onDisconnect(conn));
  ws.on('error', () => onDisconnect(conn));
});

server.listen(PORT, () => {
  console.log(`ATC multiplayer server em http://localhost:${PORT} (ws em /ws)`);
});

// encerramento gracioso (Ctrl+C / testes)
function shutdown() {
  clearInterval(heartbeat);
  manager.shutdownAll();
  wss.close();
  server.close(() => process.exit(0));
  store.close().catch(() => {});
  // se algo travar o close (ex.: conexões abertas), força a saída
  setTimeout(() => process.exit(0), 2000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

module.exports = { server, wss, manager, store };
