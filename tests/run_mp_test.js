// ============================================================
// Teste do multiplayer (protocolo WS, docs/ARQUITETURA-MP.md §3/§4/§5).
// Sobe o servidor num processo filho (porta de teste) e conecta clientes WS
// com o WebSocket nativo do Node 22 (sem dependência nova no cliente).
//
//   node tests/run_mp_test.js                 → servidor local (precisa de
//                                               server/node_modules: npm install)
//   ATC_URL=wss://atc.brittz.dev.br/ws node tests/run_mp_test.js
//                                             → roda contra um servidor já no ar
//
// Esperado: só linhas "OK ..." e nenhuma "FALHA".
// ============================================================
'use strict';

const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const PORT = process.env.MP_TEST_PORT || 8194;
const REMOTE = process.env.ATC_URL || null;
const URL_WS = REMOTE || ('ws://127.0.0.1:' + PORT + '/ws');

if (typeof WebSocket === 'undefined') {
  console.log('FALHA: este teste precisa do WebSocket nativo (Node 22+)');
  process.exit(1);
}

let failures = 0;
function ok(cond, label) {
  if (cond) console.log('OK ' + label);
  else { failures++; console.log('FALHA ' + label); }
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

// cliente de teste: guarda todas as mensagens e permite esperar por uma
class Client {
  constructor(nick) { this.nick = nick; this.msgs = []; this.waiters = []; }
  open() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(URL_WS);
      this.ws = ws;
      ws.onopen = () => resolve();
      ws.onerror = e => reject(new Error('falha ao conectar em ' + URL_WS));
      ws.onmessage = e => {
        let m; try { m = JSON.parse(e.data); } catch (err) { return; }
        this.msgs.push(m);
        for (const w of [...this.waiters]) {
          if (w.pred(m)) { this.waiters.splice(this.waiters.indexOf(w), 1); clearTimeout(w.timer); w.resolve(m); }
        }
      };
    });
  }
  send(o) { this.ws.send(JSON.stringify(o)); }
  // espera uma mensagem NOVA que satisfaça o predicado
  wait(pred, ms = 5000) {
    return new Promise(resolve => {
      const w = { pred, resolve };
      w.timer = setTimeout(() => { this.waiters.splice(this.waiters.indexOf(w), 1); resolve(null); }, ms);
      this.waiters.push(w);
    });
  }
  // envia e espera a resposta
  async ask(o, pred, ms) { const p = this.wait(pred, ms); this.send(o); return p; }
  // garante que NÃO chega uma mensagem assim dentro de ms
  async none(pred, ms = 1200) { return (await this.wait(pred, ms)) === null; }
  close() { try { this.ws.close(); } catch (e) {} }
}

const isErr = m => m.t === 'error';
const isSession = m => m.t === 'session';

async function startServer() {
  if (REMOTE) return null;
  const child = spawn(process.execPath, [path.join(ROOT, 'server', 'index.js')], {
    env: { ...process.env, PORT: String(PORT), MONGODB_URI: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', d => { out += d; });
  child.stderr.on('data', d => { out += d; });
  for (let i = 0; i < 50; i++) {
    if (/ws em \/ws/.test(out)) return child;
    if (child.exitCode !== null) break;
    await sleep(100);
  }
  console.log('FALHA servidor não subiu:\n' + out);
  process.exit(1);
}

async function main() {
  const child = await startServer();
  const sfx = String(Date.now() % 100000);
  const A = new Client('TesteA' + sfx);   // host, vai para APP
  const B = new Client('TesteB' + sfx);   // vai para TWR
  const C = new Client('TesteC' + sfx);   // observador
  try {
    await A.open(); await B.open(); await C.open();

    // ---------- lobby ----------
    ok(!!(await A.ask({ t: 'hello', nick: A.nick }, m => m.t === 'hello-ok')), 'hello A');
    await B.ask({ t: 'hello', nick: B.nick }, m => m.t === 'hello-ok');
    await C.ask({ t: 'hello', nick: C.nick }, m => m.t === 'hello-ok');
    const s0 = await A.ask({ t: 'create', cfg: '09', traffic: 'calmo' }, isSession);
    ok(s0 && /^[A-Z]{5}$/.test(s0.code) && s0.host === A.nick, 'create devolve sessão com código de 5 letras');
    const code = s0.code;
    ok(!!(await B.ask({ t: 'join', code }, isSession)), 'join B');
    await C.ask({ t: 'join', code }, isSession);

    await A.ask({ t: 'position', pos: 'APP' }, m => isSession(m) && m.players.some(p => p.nick === A.nick && p.pos === 'APP'));
    const dup = await B.ask({ t: 'position', pos: 'APP' }, isErr, 3000);
    ok(dup && /ocupada/.test(dup.msg), 'posição ocupada é recusada');
    const sB = await B.ask({ t: 'position', pos: 'TWR' }, m => isSession(m) && m.players.some(p => p.nick === B.nick && p.pos === 'TWR'));
    ok(!!sB, 'B assume TWR');

    const notHost = await B.ask({ t: 'start' }, isErr);
    ok(!!notHost, 'só o host inicia');

    // ---------- partida ----------
    const stB = B.wait(m => m.t === 'start');
    const st = await A.ask({ t: 'start' }, m => m.t === 'start', 8000);
    ok(st && st.airport && st.cfg === '09', 'start com aeroporto e fluxo');
    ok(!!(await stB), 'start chega para os outros jogadores');

    const snap = await A.wait(m => m.t === 'snap' && m.aircraft && m.aircraft.length >= 2, 8000);
    ok(!!snap, 'snapshot com aeronaves');
    ok(snap && Array.isArray(snap.conflictPairs), 'snapshot traz conflictPairs (lista)');
    ok(snap && snap.conflictPairs.every(p => typeof p.a === 'string' && typeof p.b === 'string' && typeof p.d === 'number'),
      'conflictPairs na forma leve {a,b,d,loss}');

    // autoridade de comando (§4)
    const arr = snap && snap.aircraft.find(a => a.kind === 'arr');
    if (arr) {
      const e1 = await B.ask({ t: 'cmd', line: arr.cs + ' A 5000' }, isErr, 3000);
      ok(e1 && /APP/.test(e1.msg), 'TWR não dá instrução de APP com APP ocupada');
      const noErr = A.none(isErr, 1500);
      A.send({ t: 'cmd', line: arr.cs + ' A 5000' });
      ok(await noErr, 'APP dá instrução de APP sem erro');
    }
    const e2 = await C.ask({ t: 'cmd', line: (arr ? arr.cs : 'XXX') + ' A 5000' }, isErr, 3000);
    ok(e2 && /observador/i.test(e2.msg), 'observador não emite comandos');

    // chat
    const chB = B.wait(m => m.t === 'chat' && m.from === A.nick);
    A.send({ t: 'chat', text: 'boa tarde' });
    ok(!!(await chB), 'chat da sessão chega aos outros');
    const pvC = C.none(m => m.t === 'chat' && m.text === 'só para B');
    const pvB = B.wait(m => m.t === 'chat' && m.text === 'só para B');
    A.send({ t: 'chat', text: 'só para B', to: B.nick });
    ok(!!(await pvB) && await pvC, 'chat privado só chega ao destinatário');

    // ---------- troca de pistas (§3/§4) ----------
    const eT = await B.ask({ t: 'setconfig', cfg: '27' }, isErr, 3000);
    ok(eT && /APP/.test(eT.msg), 'TWR não troca as pistas com APP ocupada');
    const eO = await C.ask({ t: 'setconfig', cfg: '27' }, isErr, 3000);
    ok(eO && /observador/i.test(eO.msg), 'observador não troca as pistas');
    const eX = await A.ask({ t: 'setconfig', cfg: 'ZZ' }, isErr, 3000);
    ok(!!eX, 'configuração inválida é recusada');

    const cfgEvB = B.wait(m => m.t === 'event' && m.kind === 'config' && m.cfg === '27');
    const cfgSnap = C.wait(m => m.t === 'snap' && m.cfg === '27', 4000);
    A.send({ t: 'setconfig', cfg: '27' });
    ok(!!(await cfgEvB), 'APP troca o fluxo: evento config chega aos outros');
    const cs27 = await cfgSnap;
    ok(!!cs27, 'snapshot seguinte já vem com o fluxo novo');

    // uso das pistas: pega uma pista do fluxo novo e muda para "ambas"
    const rwys = cs27 ? Object.keys(cs27.runwayUse || {}) : [];
    if (rwys.length) {
      const rwy = rwys[0];
      const target = cs27.runwayUse[rwy] === 'ambas' ? (rwys.length > 1 ? 'pouso' : 'ambas') : 'ambas';
      const eU = await B.ask({ t: 'setrunwayuse', rwy, use: target }, isErr, 3000);
      ok(eU && /APP/.test(eU.msg), 'TWR não muda o uso das pistas com APP ocupada');
      const useEv = B.wait(m => m.t === 'event' && m.kind === 'config', 3000);
      A.send({ t: 'setrunwayuse', rwy, use: target });
      if (target !== cs27.runwayUse[rwy]) ok(!!(await useEv), 'APP muda o uso de uma pista');
      const bad = await A.ask({ t: 'setrunwayuse', rwy: 'XX', use: 'ambas' }, isErr, 3000);
      ok(!!bad, 'pista fora do fluxo é recusada');
    } else ok(false, 'snapshot sem runwayUse');

    // ---------- passagem de aeronave entre posições (§4.1) ----------
    const s1 = await A.wait(m => m.t === 'snap' && m.aircraft.some(a => a.kind === 'arr'), 8000);
    const arr1 = s1 && s1.aircraft.find(a => a.kind === 'arr');
    const dep1 = s1 && s1.aircraft.find(a => a.kind === 'dep');
    ok(arr1 && arr1.ctlPos === 'APP' && (!dep1 || dep1.ctlPos === 'TWR'), 'ctlPos inicial: chegada com APP, saída com TWR');
    ok(s1 && Array.isArray(s1.handoffs), 'snapshot traz handoffs (lista)');
    if (arr1) {
      const cs = arr1.cs;
      const ctlOf = async (c) => { const sn = await A.wait(m => m.t === 'snap', 3000); const x = sn && sn.aircraft.find(a => a.cs === c); return x && x.ctlPos; };
      let e = await B.ask({ t: 'cmd', line: cs + ' AP' }, isErr, 3000);
      ok(e && /está com a posição APP/.test(e.msg), 'TWR não instrui aeronave que está com APP');
      e = await B.ask({ t: 'cmd', line: cs + ' HO APP' }, isErr, 3000);
      ok(!!e, 'quem não controla não propõe HO');
      e = await A.ask({ t: 'cmd', line: cs + ' HO APP' }, isErr, 3000);
      ok(e && /já está/.test(e.msg), 'HO para a própria posição é recusado');

      // proposta + recusa
      let pB = B.wait(m => m.t === 'handoff' && m.cs === cs && m.status === 'proposta');
      A.send({ t: 'cmd', line: cs + ' HO TWR' });
      const prop = await pB;
      ok(prop && prop.from === 'APP' && prop.to === 'TWR' && prop.ttl === 30, 'HO TWR chega ao TWR como proposta (30 s)');
      e = await A.ask({ t: 'cmd', line: cs + ' HO TWR' }, isErr, 3000);
      ok(e && /pendente/.test(e.msg), 'segunda proposta para o mesmo callsign é recusada');
      e = await A.ask({ t: 'handoff', cs, accept: true }, isErr, 3000);
      ok(e && /TWR/.test(e.msg), 'só a posição de destino responde');
      const snapHo = await A.wait(m => m.t === 'snap' && m.handoffs.some(h => h.cs === cs), 3000);
      ok(!!snapHo, 'proposta pendente aparece no snapshot');
      const ref = A.wait(m => m.t === 'handoff' && m.cs === cs && m.status === 'recusada');
      B.send({ t: 'handoff', cs, accept: false });
      ok(!!(await ref), 'recusa chega a quem propôs');
      ok((await ctlOf(cs)) === 'APP', 'após a recusa a aeronave segue com APP');

      // proposta + aceite
      pB = B.wait(m => m.t === 'handoff' && m.cs === cs && m.status === 'proposta');
      A.send({ t: 'cmd', line: cs + ' TRANSFERIR PARA TORRE' });
      ok(!!(await pB), '"TRANSFERIR PARA TORRE" também propõe');
      const acc = A.wait(m => m.t === 'handoff' && m.cs === cs && m.status === 'aceita');
      const pts = A.wait(m => m.t === 'radio' && /\+25 pts/.test(m.text || ''));
      B.send({ t: 'handoff', cs, accept: true });
      ok(!!(await acc), 'aceite chega a todos');
      ok(!!(await pts), 'aceite vale +25 pts para a sessão');
      ok((await ctlOf(cs)) === 'TWR', 'após o aceite a aeronave está com TWR');
      e = await A.ask({ t: 'cmd', line: cs + ' A 5000' }, isErr, 3000);
      ok(e && /está com a posição TWR/.test(e.msg), 'APP não instrui mais a aeronave passada');
      e = await B.ask({ t: 'cmd', line: cs + ' A 5000' }, isErr, 3000);
      ok(e && /instrução da posição APP/.test(e.msg), 'TWR continua sem dar instrução de APP (domínio)');

      // expiração
      pB = A.wait(m => m.t === 'handoff' && m.cs === cs && m.status === 'proposta');
      B.send({ t: 'cmd', line: cs + ' HO APP' });
      ok(!!(await pB), 'TWR devolve para APP (proposta)');
      const exp = B.wait(m => m.t === 'handoff' && m.cs === cs && m.status === 'expirada', 36000);
      ok(!!(await exp), 'sem resposta em 30 s a proposta expira');
      ok((await ctlOf(cs)) === 'TWR', 'após expirar a aeronave segue com TWR');

      // cancelamento quando o destino fica vago
      pB = A.wait(m => m.t === 'handoff' && m.cs === cs && m.status === 'proposta');
      B.send({ t: 'cmd', line: cs + ' HO APP' });
      await pB;
      const canc = B.wait(m => m.t === 'handoff' && m.cs === cs && m.status === 'cancelada', 4000);
      A.send({ t: 'position', pos: 'OBS' });
      ok(!!(await canc), 'proposta é cancelada se a posição de destino fica vaga');
      await A.wait(m => isSession(m) && m.players.some(p => p.nick === A.nick && p.pos === 'OBS'), 2000);
      e = await B.ask({ t: 'cmd', line: cs + ' HO APP' }, isErr, 3000);
      ok(e && /vaga/.test(e.msg), 'HO para posição vaga é recusado');
    } else ok(false, 'sem chegada para testar a passagem');
    if (dep1) {
      // HO CTR segue o caminho de sempre (não vira proposta): com APP vaga vai ao motor
      const noProp = A.none(m => m.t === 'handoff' && m.cs === dep1.cs, 1500);
      B.send({ t: 'cmd', line: dep1.cs + ' HO CTR' });
      ok(await noProp, 'HO CTR não vira proposta entre jogadores');
    }

    // cobertura: APP sai da posição → TWR pode trocar
    if (!A.msgs.some(m => isSession(m) && m.players.some(p => p.nick === A.nick && p.pos === 'OBS')))
      await A.ask({ t: 'position', pos: 'OBS' }, m => isSession(m) && m.players.some(p => p.nick === A.nick && p.pos === 'OBS'));
    const cov = B.wait(m => m.t === 'event' && m.kind === 'config' && m.cfg === '09', 3000);
    B.send({ t: 'setconfig', cfg: '09' });
    ok(!!(await cov), 'APP vaga: TWR troca as pistas (cobertura)');

    // ---------- saída ----------
    const left = A.wait(m => isSession(m) && !m.players.some(p => p.nick === C.nick), 3000);
    C.send({ t: 'leave' });
    ok(!!(await left), 'leave atualiza a lista de jogadores');
  } catch (e) {
    failures++;
    console.log('FALHA erro no teste: ' + e.message);
  } finally {
    A.close(); B.close(); C.close();
    if (child) child.kill('SIGTERM');
  }
  console.log(failures ? failures + ' FALHA(S)' : 'Tudo OK');
  process.exit(failures ? 1 : 0);
}

main();
