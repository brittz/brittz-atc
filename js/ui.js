// ============================================================
// UI: strips, log, painel de seleção, cartas, som e voz
// ============================================================
'use strict';

const UI = (() => {
  let game;
  const $ = id => document.getElementById(id);
  // dispositivo de toque: nunca focar o input programaticamente
  // (senão o teclado do sistema fica abrindo a toda hora)
  const isTouch = window.matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window;

  // ---------------- áudio ----------------
  let actx = null;
  function audio() {
    if (!actx) actx = new (window.AudioContext || window.webkitAudioContext)();
    if (actx.state === 'suspended') actx.resume();
    return actx;
  }
  function radioClick() {
    if (!game.settings.sound) return;
    try {
      const a = audio(), t = a.currentTime;
      const buf = a.createBuffer(1, a.sampleRate * 0.05, a.sampleRate);
      const ch = buf.getChannelData(0);
      for (let i = 0; i < ch.length; i++) ch[i] = (Math.random() * 2 - 1) * (1 - i / ch.length) * 0.25;
      const src = a.createBufferSource(); src.buffer = buf;
      const g = a.createGain(); g.gain.value = 0.35;
      src.connect(g).connect(a.destination); src.start(t);
    } catch (e) {}
  }
  let alarmOsc = null;
  function setAlarm(on) {
    if (!game.settings.sound) on = false;
    if (on && !alarmOsc) {
      try {
        const a = audio();
        const o = a.createOscillator(), g = a.createGain();
        o.type = 'square'; o.frequency.value = 780;
        g.gain.value = 0.05;
        o.connect(g).connect(a.destination);
        o.start();
        let hi = true;
        alarmOsc = { o, g, iv: setInterval(() => {
          if (!alarmOsc) return;
          const t = a.currentTime;
          hi = !hi;
          alarmOsc.g.gain.setValueAtTime(hi ? 0.05 : 0, t);
          alarmOsc.o.frequency.setValueAtTime(hi ? 780 : 620, t);
        }, 260) };
      } catch (e) {}
    } else if (!on && alarmOsc) {
      clearInterval(alarmOsc.iv);
      try { alarmOsc.o.stop(); } catch (e) {}
      alarmOsc = null;
    }
  }
  function chime() {
    if (!game.settings.sound) return;
    try {
      const a = audio(), t = a.currentTime;
      [660, 880].forEach((f, i) => {
        const o = a.createOscillator(), g = a.createGain();
        o.type = 'sine'; o.frequency.value = f;
        g.gain.setValueAtTime(0.12, t + i * 0.12);
        g.gain.exponentialRampToValueAtTime(0.001, t + i * 0.12 + 0.25);
        o.connect(g).connect(a.destination);
        o.start(t + i * 0.12); o.stop(t + i * 0.12 + 0.3);
      });
    } catch (e) {}
  }

  // ---------------- voz (Web Speech) ----------------
  let voices = [];
  function loadVoices() {
    voices = speechSynthesis.getVoices().filter(v => v.lang.startsWith('pt'));
  }
  function speak(ac, text) {
    if (!game.settings.tts || !('speechSynthesis' in window)) return;
    loadVoices();
    const phonetic = (typeof VoicePhrase !== 'undefined')
      ? VoicePhrase.forTts(text, { lang: 'pt' })
      : text;
    const u = new SpeechSynthesisUtterance(phonetic);
    u.lang = 'pt-BR';
    if (voices.length) u.voice = voices[hash(ac.cs) % voices.length];
    u.rate = 1.15 + (hash(ac.cs) % 4) * 0.06;
    u.pitch = 0.8 + (hash(ac.cs) % 7) * 0.09;
    u.volume = 0.9;
    speechSynthesis.speak(u);
  }
  function hash(s) { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h; }

  // ---------------- log de comunicações ----------------
  function log(from, text, cls, cs) {
    const el = document.createElement('div');
    el.className = 'msg ' + (cls || '');
    const t = game.clock();
    // o "quem" vira indicativo clicável quando a mensagem se refere a uma aeronave
    const who = cs ? csTag(cs, from) : from;
    el.innerHTML = `<span class="t">${t}</span> <span class="who">${who}</span> ${text}`;
    const box = $('log');
    box.appendChild(el);
    while (box.children.length > 120) box.removeChild(box.firstChild);
    box.scrollTop = box.scrollHeight;
  }
  function logATC(text, meta) {
    let body = text;
    if (meta && meta.cs && typeof RadioPhrase !== 'undefined') {
      const spoken = RadioPhrase.speakCallsign(meta.cs, { radio: meta.radio, lang: 'pt' });
      const re = new RegExp('^' + String(meta.cs).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*,?\\s*', 'i');
      body = spoken + ', ' + String(text || '').replace(re, '');
    }
    log('SBCV APP', body, 'atc', meta && meta.cs);
    radioClick();
  }
  function logPilot(ac, text) {
    const spoken = (typeof RadioPhrase !== 'undefined')
      ? RadioPhrase.speakCallsign(ac.cs, { radio: ac.radio, lang: 'pt' })
      : (ac.radio || ac.cs);
    log(spoken, text, 'pilot' + (ac.emergency ? ' emg' : ''), ac.cs);
    radioClick();
    const body = String(text || '').replace(ac.cs, '').trim();
    speak(ac, (body ? body + ', ' : '') + spoken);
  }
  function logSys(text, cls) { log('SISTEMA', text, 'sys ' + (cls || '')); }

  // chat do multiplayer (conteúdo vem de outros jogadores: escapar HTML)
  function esc(s) {
    return String(s).replace(/[&<>"']/g, c =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function logChat(from, text, priv) {
    const who = priv ? '🔒 ' + esc(from) + ' → você:' : '💬 ' + esc(from) + ':';
    log(who, esc(text), 'chatmsg' + (priv ? ' priv' : ''));
  }

  function emergencySummary(a) {
    if (!a.emergency) return '';
    return `${a.emergency.title || 'Emergência'} · ${Emergency.labelSeverity(a.emergency.severity || 'medium')} · ${Emergency.labelStage(a.emergency.stage || 'declared')}`;
  }

  function emergencyEvolutionLabel(ev) {
    return { stable: 'estável', improving: 'melhorando', worsening: 'piorando' }[ev] || ev || '';
  }

  function emergencyInfoHtml(a) {
    if (!a.emergency) return '';
    const entries = Emergency.queryEntries(a.emergency).filter(it => {
      if (it.key === 'status') return true;
      return !!(a.emergency.answers && a.emergency.answers[it.key]);
    });
    if (!entries.length) return '';
    return '<span class="ttl">Informações da emergência</span>' +
      entries.map(it => `<div><b>${it.label}:</b> ${it.value}</div>`).join('');
  }

  // ---------------- strips ----------------
  // Os elementos são REUTILIZADOS entre atualizações (reconciliação): destruir
  // e recriar o DOM a cada refresh engolia cliques que estivessem em andamento.
  const stripEls = new Map(); // callsign -> elemento
  function syncChildren(box, desired) {
    const current = [...box.children];
    if (current.length === desired.length && current.every((c, i) => c === desired[i])) return;
    desired.forEach(el => box.appendChild(el));
  }
  function refreshStrips() {
    const arrBox = $('stripsArr'), depBox = $('stripsDep');
    const seen = new Set();
    const order = { arr: [], dep: [] };
    let na = 0, nd = 0;
    for (const a of game.aircraft) {
      if (a.state === 'done') continue;
      seen.add(a.cs);
      let el = stripEls.get(a.cs);
      if (!el) {
        el = document.createElement('div');
        const cs = a.cs;
        el.onclick = () => {
          const ac = game.aircraft.find(x => x.cs === cs && x.state !== 'done');
          if (ac) game.select(ac);
        };
        stripEls.set(a.cs, el);
      }
      const myPos = game.myPos ? game.myPos() : null;
      const cls = 'strip ' + a.kind + (game.selected === a ? ' sel' : '') +
        (myPos && a.ctlPos === myPos ? ' mine' : '') +
        (a.stca === 2 ? ' alert' : a.stca === 1 ? ' warn' : '') + (a.emergency ? ' emg' : '');
      if (el.className !== cls) el.className = cls;
      const status = stripStatus(a);
      const proc = a.kind === 'arr' ? (a.star || '—') : a.kind === 'hel' ? 'VFR' : (a.sid || '—');
      const html =
        `<div class="s1"><b>${csTag(a.cs)}</b><span>${a.type}/${a.perf.wtc}</span><span>${a.kind === 'arr' ? '' : a.dest || ''}</span>${a.ctlPos ? `<span class="ctl">${a.ctlPos}</span>` : ''}</div>` +
        `<div class="s2"><span>${proc}</span><span>${a.onGround ? '' : Math.round(a.alt / 100).toString().padStart(3, '0') + '↦' + Math.round(a.clrAlt / 100).toString().padStart(3, '0')}</span><span class="st">${status}</span></div>`;
      if (el._html !== html) { el._html = html; el.innerHTML = html; }
      // helicópteros entram na lista de chegadas (tráfego que chama você)
      if (a.kind === 'dep') { order.dep.push(el); nd++; } else { order.arr.push(el); na++; }
    }
    for (const [cs, el] of stripEls) if (!seen.has(cs)) { el.remove(); stripEls.delete(cs); }
    syncChildren(arrBox, order.arr);
    syncChildren(depBox, order.dep);
    $('countArr').textContent = na;
    $('countDep').textContent = nd;
  }

  function stripStatus(a) {
    if (a.emergency && a.emergency.active) {
      const base = Emergency.labelStage(a.emergency.stage || 'declared').toUpperCase();
      if (a.state === 'rollout') return 'EMG PÓS-POUSO';
      return 'EMG ' + base;
    }
    if (a.kind === 'hel') {
      if (a.hovering) return 'HOVER';
      if (!a.heliAuto) return 'VETOR';
      return { inbound: a.crossRequested ? 'PEDE CRZ' : 'VFR', waiting: 'AGUARDA CRZ',
               crossing: 'CRUZANDO', clear: 'DEIXANDO' }[a.heliState] || 'VFR';
    }
    if (a.state === 'taxi') return 'TÁXI ' + Math.ceil(a.timer) + 's';
    if (a.state === 'holdshort') return 'PRONTO ' + a.rwy;
    if (a.state === 'lineup') return 'ALINHADO';
    if (a.state === 'takeoff') return 'DECOLANDO';
    if (a.state === 'abort') return a.vacateClr ? 'RTO LIVRANDO' : 'RTO — LIVRAR';
    if (a.state === 'rollout') return a.vacateClr ? 'LIVRANDO' : 'POUSOU — LIVRAR';
    if (a.goingAround) return 'ARREMET.';
    if (a.app.phase === 'gs') {
      const tag = a.app.type === 'visual' ? 'VIS ' : '';
      return (a.landClr ? 'POUSO ' : 'FINAL ') + tag + a.app.rwy;
    }
    if (a.app.phase === 'loc')
      return (a.app.type === 'visual' ? 'VIS ' : 'LOC ') + a.app.rwy;
    if (a.app.phase === 'cleared')
      return (a.app.type === 'visual' ? '→VIS ' : 'ILS ') + a.app.rwy;
    if (a.nav.mode === 'hold') return 'ESPERA';
    if (a.via) return 'DESC VIA';
    if (a.nav.mode === 'hdg' && a.airborne) return 'VETOR';
    return a.kind === 'arr' ? 'STAR' : 'SUBIDA';
  }

  // ---------------- roletas de ajuste fino (ALT / PROA / VEL) ----------------
  const WHEELS = {
    alt: { el: 'wAlt', min: 2000, max: 24000, step: 1000, cmd: 'A',
           fmt: v => v >= 10000 ? 'FL' + v / 100 : (v / 1000).toFixed(0) + '.000' },
    hdg: { el: 'wHdg', min: 5, max: 360, step: 5, wrap: true, cmd: 'P', fmt: v => U.fmtHdg(v) },
    spd: { el: 'wSpd', min: 120, max: 340, step: 10, cmd: 'V', fmt: v => v + '' },
  };
  const wheelVals = { alt: 5000, hdg: 90, spd: 250 };
  // roleta "tocada" (ajuste ainda não transmitido) não é sobrescrita pelo sync
  const wheelStaged = { alt: false, hdg: false, spd: false };
  let wheelCs = null;  // callsign para o qual as roletas foram inicializadas
  let quickSig = '';   // assinatura do conjunto atual de botões rápidos

  function wheelDisplay() {
    for (const [k, w] of Object.entries(WHEELS)) {
      const el = document.querySelector('#' + w.el + ' .wv');
      el.textContent = w.fmt(wheelVals[k]);
      el.classList.toggle('staged', !!wheelStaged[k]);
    }
  }
  // valores de referência: a autorização vigente da aeronave
  // ALT = autorizada · PROA = designada (vetor) ou atual · VEL = designada ou indicada
  function wheelBasis(a) {
    return {
      alt: Math.max(2000, Math.min(24000, Math.round(a.clrAlt / 1000) * 1000 || 5000)),
      hdg: (Math.round((a.nav.mode === 'hdg' ? a.nav.hdg : a.depHdg != null && a.onGround ? a.depHdg : a.hdg) / 5) * 5) % 360 || 360,
      spd: Math.max(120, Math.min(340, Math.round((a.clrSpd > 0 ? a.clrSpd : a.spd || 250) / 10) * 10)),
    };
  }
  function wheelInitFor(a) {
    wheelCs = a.cs;
    Object.assign(wheelVals, wheelBasis(a));
    wheelStaged.alt = wheelStaged.hdg = wheelStaged.spd = false;
    wheelDisplay();
  }
  // acompanha novas autorizações (ex.: V 210 dado por texto) sem apagar ajustes em curso
  function wheelSync(a) {
    const b = wheelBasis(a);
    let changed = false;
    for (const k of Object.keys(wheelVals)) {
      if (!wheelStaged[k] && wheelVals[k] !== b[k]) { wheelVals[k] = b[k]; changed = true; }
    }
    if (changed) wheelDisplay();
  }
  function wheelUnstage() {
    wheelStaged.alt = wheelStaged.hdg = wheelStaged.spd = false;
    wheelDisplay();
  }
  function bumpWheel(k, dir) {
    wheelStaged[k] = true;
    const w = WHEELS[k];
    let v = wheelVals[k] + dir * w.step;
    if (w.wrap) { if (v > w.max) v = w.min; if (v < w.min) v = w.max; }
    else v = Math.max(w.min, Math.min(w.max, v));
    wheelVals[k] = v;
    wheelDisplay();
  }
  // Monta um único comando com todas as roletas ajustadas (ex.: CS A 6000 P 270 V 220)
  function proposeWheels() {
    const a = game.selected;
    if (!a || a.state === 'done') return;
    const parts = [a.cs];
    for (const k of ['alt', 'hdg', 'spd']) {
      if (!wheelStaged[k]) continue;
      const w = WHEELS[k];
      parts.push(w.cmd, k === 'hdg' ? U.fmtHdg(wheelVals[k]) : String(wheelVals[k]));
    }
    if (parts.length === 1) return;
    propose(parts.join(' '));
    $('btnQuickSend').classList.add('pending');
    wheelDisplay();
  }
  function proposeWheel(/* k */) {
    proposeWheels();
  }
  function attachWheel(k) {
    const w = WHEELS[k];
    const box = document.getElementById(w.el);
    const val = box.querySelector('.wv');
    box.querySelector('.wm').onclick = () => { bumpWheel(k, -1); proposeWheel(k); };
    box.querySelector('.wp').onclick = () => { bumpWheel(k, +1); proposeWheel(k); };
    val.addEventListener('wheel', e => { e.preventDefault(); bumpWheel(k, e.deltaY < 0 ? 1 : -1); proposeWheel(k); }, { passive: false });
    // arrastar (mouse ou dedo): para cima aumenta, para baixo diminui
    let lastY = null, dragged = false;
    val.addEventListener('pointerdown', e => {
      lastY = e.clientY; dragged = false;
      val.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
    val.addEventListener('pointermove', e => {
      if (lastY === null) return;
      let dy = lastY - e.clientY;
      while (dy >= 12) { bumpWheel(k, 1); dy -= 12; lastY -= 12; dragged = true; }
      while (dy <= -12) { bumpWheel(k, -1); dy += 12; lastY += 12; dragged = true; }
    });
    val.addEventListener('pointerup', () => {
      if (dragged) proposeWheel(k);
      lastY = null;
    });
    val.addEventListener('pointercancel', () => { lastY = null; });
  }

  // ---------------- ação reutilizável: inserir indicativo na caixa ----------
  // Qualquer indicativo clicável na UI usa este mesmo comportamento.
  // fragmento HTML de um indicativo clicável (delegação trata o clique)
  function csTag(cs, label) {
    if (!cs) return esc(label || '');
    return `<span class="csref" role="button" tabindex="0" data-cs="${esc(cs)}" title="Selecionar ${esc(cs)} / inserir na caixa de comando">${esc(label || cs)}</span>`;
  }
  // Insere o indicativo na caixa de comando (ver SPEC aircraft-information-panel).
  // Vazia → só o indicativo; mesmo indicativo → preserva a edição em curso;
  // indicativo diferente → substitui. No toque, NÃO foca (não abre o teclado).
  function insertCallsign(cs) {
    if (!cs) return;
    const input = $('cmdInput');
    if (!input) return;
    const lead = input.value.replace(/^\s+/, '');
    const m = lead.match(/^(\S+)(?:\s+([\s\S]*))?$/);
    const first = m ? m[1] : '';
    if (!lead) {
      input.value = cs + ' ';
    } else if (first.toUpperCase() === cs.toUpperCase()) {
      const rest = m && m[2] != null ? m[2] : '';
      input.value = rest ? cs + ' ' + rest : cs + ' ';
    } else {
      input.value = cs + ' ';
    }
    if (!isTouch) {
      input.focus();
      const end = input.value.length;
      try { input.setSelectionRange(end, end); } catch (e) {}
    }
  }
  // Clique no indicativo de uma aeronave viva: mesmo caminho do radar
  // (game.select → caixa de comando + selPanel + quickPanel). Se a aeronave
  // já saiu, só insere o texto (log / histórico).
  function activateCallsign(cs) {
    if (!cs) return;
    const ac = game.aircraft.find(x => x.cs === cs && x.state !== 'done');
    if (ac) game.select(ac);
    else insertCallsign(cs);
  }

  // ---------------- painéis de seleção (informações + ações) ----------------
  // estado de expansão do detalhamento: aberto no desktop, recolhido no toque
  let selExpanded = !isTouch;

  function fieldsHtml(fields) {
    return (fields || [])
      .map(f => `<div class="selField"><span class="fl">${esc(f.label)}</span><span class="fv">${esc(f.value)}</span></div>`)
      .join('');
  }
  function renderSelInfoPanel(vm) {
    const compactEl = $('selCompact');
    const expandBtn = $('selExpand');
    const detailEl = $('selDetail');
    if (!vm) {
      if (compactEl) compactEl.innerHTML = '';
      if (detailEl) detailEl.innerHTML = '';
      if (expandBtn) expandBtn.classList.add('hidden');
      return;
    }
    // chips essenciais (sempre visíveis)
    if (compactEl) {
      compactEl.innerHTML = (vm.compact || [])
        .map(f => `<span class="chip"><b>${esc(f.label)}</b> ${esc(f.value)}</span>`)
        .join('');
      compactEl.style.display = (vm.compact && vm.compact.length) ? '' : 'none';
    }
    // detalhamento agrupado (expansível)
    if (detailEl) {
      detailEl.innerHTML = (vm.groups || [])
        .map(g => `<div class="selGroup"><div class="sgTitle">${esc(g.title)}</div>${fieldsHtml(g.fields)}</div>`)
        .join('');
      detailEl.classList.toggle('hidden', !selExpanded);
    }
    if (expandBtn) {
      const hasDetail = vm.groups && vm.groups.length;
      expandBtn.classList.toggle('hidden', !hasDetail);
      expandBtn.setAttribute('aria-expanded', String(selExpanded));
      expandBtn.textContent = selExpanded ? 'Menos informações ▴' : 'Mais informações ▾';
    }
  }

  function refreshSelPanel() {
    const p = $('selPanel');
    const q = $('quickPanel');
    const a = game.selected;
    if (!a || a.state === 'done') { p.classList.add('hidden'); q.classList.add('hidden'); wheelCs = null; quickSig = ''; return; }
    p.classList.remove('hidden');
    q.classList.remove('hidden');
    if (wheelCs !== a.cs) wheelInitFor(a);
    else wheelSync(a);

    // view-model consolidado (o painel NÃO lê a aeronave diretamente): o serviço
    // AircraftInfo agrupa os dados operacionais e calcula o ETA.
    const vm = (typeof AircraftInfo !== 'undefined')
      ? AircraftInfo.build(a, { arrRwys: game.arrRwys(), depRwys: game.depRwys(), stateLabel: stripStatus(a) })
      : null;

    $('selCs').innerHTML = csTag(a.cs) + (a.emergency ? ' <span class="emgFlag">⚠ EMERGÊNCIA</span>' : '');
    $('selInfo').textContent =
      `${a.type}/${a.perf.wtc} · ` + (a.kind === 'arr' ? 'Chegada ' + (a.star || '')
        : a.kind === 'hel' ? 'Helicóptero VFR — cruzamento da zona'
        : 'Saída ' + (a.sid || '') + (a.dest ? ' → ' + a.dest : '')) +
      (a.ctlPos ? ' · com ' + a.ctlPos : '');
    let nextFix = '';
    if (a.airborne && a.nav.mode === 'route' && a.nav.route[a.nav.idx])
      nextFix = ` · →${a.nav.route[a.nav.idx]} ${a.fixDist(a.nav.route[a.nav.idx]).toFixed(1)} NM`;
    $('selData').textContent = a.onGround
      ? `No solo — ${stripStatus(a)}`
      : `ALT ${Math.round(a.alt)} ft (autz ${Math.round(a.clrAlt)}) · VEL ${Math.round(a.spd)} kt · PROA ${U.fmtHdg(a.hdg)} · ${stripStatus(a)}${nextFix}`;

    // resumo compacto (sempre visível) + detalhamento agrupado (expansível)
    renderSelInfoPanel(vm);

    if (a.emergency) {
      $('selEmergency').classList.remove('hidden');
      $('selEmergency').textContent = emergencySummary(a) +
        (a.emergency.evolution ? ' · ' + emergencyEvolutionLabel(a.emergency.evolution) : '') +
        (a.emergency.info && a.emergency.info.runway ? ' · prefere ' + a.emergency.info.runway : '');
      const infoHtml = emergencyInfoHtml(a);
      // informações extras da emergência: opcionais, só quando expandido
      $('selEmergencyInfo').classList.toggle('hidden', !infoHtml || !selExpanded);
      $('selEmergencyInfo').innerHTML = infoHtml;
    } else {
      $('selEmergency').classList.add('hidden');
      $('selEmergency').textContent = '';
      $('selEmergencyInfo').classList.add('hidden');
      $('selEmergencyInfo').innerHTML = '';
    }
    const pendingHtml = []
      .concat((a.pending || []).map(p => '⏳ ' + p.label))
      .concat((a.reports || []).map(r => '📍 ' + r.label));
    $('selPend').innerHTML = pendingHtml.join('<br>');
    $('selPend').style.display = pendingHtml.length ? '' : 'none';

    // ações contextuais (o ajuste fino de ALT/PROA/VEL fica nas roletas).
    // Os botões só são recriados quando o conjunto muda — recriar a cada
    // refresh (400 ms) engolia cliques em andamento.
    const items = [];
    const btn = (label, cmd, cls) => items.push({ label, cmd, cls: cls || '' });
    const cfg = DATA.CONFIGS[game.cfg];
    if (a.state === 'holdshort') {
      btn('Alinhar ' + a.rwy, 'ALINHAR ' + a.rwy);
      btn('Decolagem ' + a.rwy, 'DEC ' + a.rwy, 'good');
      btn('Decolagem + subir VIA SID', 'DEC ' + a.rwy + ' VIA', 'good');
      const deps = game.depRwys();
      if (deps.length && !deps.some(r => DATA.RWY_PAIR[a.rwy] === DATA.RWY_PAIR[r]))
        btn('Táxi p/ ' + deps[0], 'TAXI ' + deps[0], 'alt');
    } else if (a.state === 'lineup') {
      btn('Decolagem ' + a.rwy, 'DEC ' + a.rwy, 'good');
      btn('Decolagem + subir VIA SID', 'DEC ' + a.rwy + ' VIA', 'good');
      btn('Livrar pista', 'LIVRAR', 'bad');
    } else if (a.state === 'takeoff') {
      btn('ABORTAR decolagem', 'ABORTAR', 'bad');
    } else if (a.state === 'rollout' || a.state === 'abort') {
      btn('Livrar pista', 'LIVRAR', 'good');
      btn('Livrar à esquerda', 'LIVRAR L');
      btn('Livrar à direita', 'LIVRAR R');
      btn('Livrar quando possível', 'LIVRAR ABLE');
    } else if (a.airborne) {
      if (a.kind === 'arr') {
        if (a.star && !a.via && a.nav.mode === 'route') btn('Descer VIA STAR', 'VIA', 'good');
        if (a.star) btn('Cancelar STAR', 'CANCELSTAR', 'alt');
        if (typeof Approach !== 'undefined' && Approach.canResume && Approach.canResume(a))
          btn('Retomar navegação', 'RESUME', 'good');
        btn('Vetores radar', 'VETORES', 'alt');
      } else if (a.sid && DATA.SIDS[a.sid] && a.clrAlt < (DATA.SIDS[a.sid].top || 15000)) {
        btn('Subir VIA SID', 'VIA', 'good');
        if (typeof Approach !== 'undefined' && Approach.canResume && Approach.canResume(a))
          btn('Retomar navegação', 'RESUME', 'good');
      } else if (a.kind === 'dep' && typeof Approach !== 'undefined' && Approach.canResume && Approach.canResume(a)) {
        btn('Retomar navegação', 'RESUME', 'good');
      }
      if (a.kind === 'arr') {
        const arrs = game.arrRwys();
        const otherRwys = game.cfgRunways().filter(r => !arrs.includes(r));
        if (a.app.phase === 'none') {
          if (!a.airportInSight) btn('Reporte aeroporto', 'REPORTEAERO');
          for (const r of arrs) btn('ILS ' + r, 'ILS ' + r, 'good');
          for (const r of otherRwys) btn('ILS ' + r, 'ILS ' + r);
          for (const r of arrs) btn('Visual ' + r, 'VISUAL ' + r);
          for (const r of otherRwys) btn('Visual ' + r, 'VISUAL ' + r);
        } else {
          if (!a.landClr) btn('Autorizar pouso', 'AP', 'good');
          btn('Arremeter', 'ARR', 'bad');
          if (a.app.type === 'visual') {
            btn('Cancelar visual', 'CANCELVISUAL', 'alt');
            for (const r of arrs) {
              if (r !== a.app.rwy) btn('ILS ' + r, 'ILS ' + r);
              if (r !== a.app.rwy) btn('Alterar pista ' + r, 'ALTPISTA ' + r, 'alt');
            }
            for (const r of otherRwys) {
              if (r !== a.app.rwy) btn('Alterar pista ' + r, 'ALTPISTA ' + r, 'alt');
            }
          } else {
            btn('Aprox. visual ' + (a.app.rwy || arrs[0] || ''), 'VISUAL ' + (a.app.rwy || arrs[0] || ''));
            for (const r of arrs.concat(otherRwys)) {
              if (r !== a.app.rwy) btn('Alterar pista ' + r, 'ALTPISTA ' + r, 'alt');
            }
          }
        }
      } else if (a.kind === 'hel') {
        if (a.hovering) btn('Prosseguir', 'PROSSEGUIR', 'good');
        else btn('Hover', 'HOVER');
        if (!a.crossCleared) btn('Autorizar cruzamento', 'CRZ', 'good');
      } else {
        btn('Transferir ao Centro', 'HO', 'good');
      }
      if (a.emergency) {
        Emergency.availableQuickActions(a.emergency).forEach(it => btn(it.label, it.cmd, it.cls));
        if (typeof EmergencyResponse !== 'undefined') {
          EmergencyResponse.quickActions(game.emergencyResponse, a).forEach(it =>
            btn(it.label, it.cmd, it.cls));
        }
      }
      // Standby / previsão — só com solicitação pendente do piloto
      const ask = a.pilotAi && a.pilotAi.pendingAsk;
      if (ask) {
        btn('Aguarde', 'AGUARDE');
        btn('Aguarde - Tráfego', 'AGUARDE TRAFFIC');
        if (game.airportState && game.airportState.state === 'emergency')
          btn('Aguarde - Emergência', 'AGUARDE EMERGENCY');
        if (ask === 'descent' || ask === 'hold' || ask === 'vectors' || ask === 'app')
          btn('Aproximação em breve', 'PREVISAO APP');
        if (ask === 'land') btn('Pouso em breve', 'PREVISAO LAND');
        if (ask === 'climb' || ask === 'center') btn('Autorização em breve', 'PREVISAO CLR');
        if (ask === 'to') btn('Decolagem em breve', 'PREVISAO TO');
      }
      btn('V mín', 'V MIN', 'spd');
      btn('Vel. livre', 'V LIVRE', 'spd');
    }
    // multiplayer: passar a aeronave para a outra posição (HO dirigido, §4.1)
    const me = game.myPos ? game.myPos() : null;
    if (a.ctlPos && (me === 'TWR' || me === 'APP') && a.ctlPos === me) {
      const other = me === 'TWR' ? 'APP' : 'TWR';
      const pend = game.pendingHandoffs().some(h => h.cs === a.cs);
      if (!pend) btn('Passar para ' + other, 'HO ' + other, 'good');
    }
    // Solo: aguardar por emergência (saídas no ponto de espera / alinhadas)
    if ((a.state === 'holdshort' || a.state === 'lineup') && game.airportState && game.airportState.state === 'emergency') {
      btn('Aguarde - Emergência', 'AGUARDE EMERGENCY');
      btn('Decolagem em breve', 'PREVISAO TO');
    }
    const wheelsOn = a.airborne || (a.kind === 'dep' && a.state !== 'rollout');
    const sig = a.cs + '|' + items.map(i => i.label + '~' + i.cmd + '~' + i.cls).join(';') + '|' + wheelsOn;
    if (sig !== quickSig) {
      quickSig = sig;
      const qb = $('quickBtns');
      qb.innerHTML = '';
      for (const it of items) {
        const b = document.createElement('button');
        b.textContent = it.label; b.className = it.cls;
        b.onclick = () => game.runCommand(a.cs + ' ' + it.cmd);
        qb.appendChild(b);
      }
      // roletas: em voo sempre; no solo só para saídas (autorizações pré-decolagem)
      $('wheelRow').style.display = wheelsOn ? '' : 'none';
    }
  }

  // ---------------- passagem de aeronaves entre posições (multiplayer) ----------------
  let hoSig = '';
  function refreshHandoffs() {
    const box = $('hoBox');
    if (!box) return;
    const list = game.pendingHandoffs ? game.pendingHandoffs() : [];
    if (!list.length) {
      if (hoSig) { hoSig = ''; box.innerHTML = ''; box.classList.add('hidden'); }
      return;
    }
    box.classList.remove('hidden');
    // recria só quando o conjunto muda (recriar a cada refresh engolia cliques)
    const sig = list.map(h => h.cs + h.from + h.to + h.forMe).join(';');
    if (sig !== hoSig) {
      hoSig = sig;
      box.innerHTML = '';
      for (const h of list) {
        const row = document.createElement('div');
        row.className = 'hoRow' + (h.forMe ? ' forMe' : '');
        row.dataset.cs = h.cs;
        const txt = document.createElement('div');
        txt.className = 'hoTxt';
        txt.innerHTML = `<b>${csTag(h.cs)}</b> ${h.from} → ${h.to} <span class="hoTtl"></span>`;
        row.appendChild(txt);
        if (h.forMe) {
          const ok = document.createElement('button');
          ok.className = 'good'; ok.textContent = 'Aceitar';
          ok.onclick = () => { game.answerHandoff(h.cs, true); refreshHandoffs(); };
          const no = document.createElement('button');
          no.className = 'bad'; no.textContent = 'Recusar';
          no.onclick = () => { game.answerHandoff(h.cs, false); refreshHandoffs(); };
          row.appendChild(ok); row.appendChild(no);
        } else {
          const w = document.createElement('div');
          w.className = 'hoWait tiny';
          w.textContent = 'aguardando ' + h.to;
          row.appendChild(w);
        }
        box.appendChild(row);
      }
    }
    for (const h of list) {
      const el = box.querySelector(`.hoRow[data-cs="${h.cs}"] .hoTtl`);
      if (el) el.textContent = h.ttl + ' s';
    }
  }

  // ---------------- cartas ----------------
  function openCharts() {
    $('chartsModal').classList.remove('hidden');
    const list = $('chartList');
    list.innerHTML = '';
    const mk = (title, items, kind) => {
      const h = document.createElement('div'); h.className = 'chartGroup'; h.textContent = title; list.appendChild(h);
      for (const [id, p] of items) {
        const active = !game.started || p.cfg === game.cfg;
        const b = document.createElement('button');
        b.textContent = id + (active ? '' : ' (inativa)');
        b.className = active ? '' : 'dim';
        b.onclick = () => { drawChart(id, p, kind); list.querySelectorAll('button').forEach(x => x.classList.remove('on')); b.classList.add('on'); };
        list.appendChild(b);
      }
    };
    mk('CHEGADAS (STAR)', Object.entries(DATA.STARS), 'star');
    mk('SAÍDAS (SID)', Object.entries(DATA.SIDS), 'sid');
    const first = Object.entries(DATA.STARS).find(([, p]) => p.cfg === game.cfg)
      || Object.entries(DATA.STARS)[0];
    if (first) { drawChart(first[0], first[1], 'star'); list.querySelectorAll('button')[0].classList.add('on'); }
  }

  function drawChart(id, proc, kind) {
    const cv = $('chartCanvas');
    const ctx = cv.getContext('2d');
    const W = cv.width = cv.clientWidth * 2, H = cv.height = cv.clientHeight * 2;
    ctx.fillStyle = '#f4efe4'; ctx.fillRect(0, 0, W, H); // papel de carta aeronáutica
    ctx.scale(2, 2);
    const w = W / 2, h = H / 2;

    const pts = kind === 'star' ? proc.route.map(r => U.fix(r.fix)) : proc.route.map(f => U.fix(f));
    const all = [...pts, [0, 0], [3, 3], [-3, -3]];
    const xs = all.map(p => p[0]), ys = all.map(p => p[1]);
    const minX = Math.min(...xs) - 6, maxX = Math.max(...xs) + 6;
    const minY = Math.min(...ys) - 6, maxY = Math.max(...ys) + 6;
    const sc = Math.min((w - 60) / (maxX - minX), (h - 110) / (maxY - minY));
    const px = x => 30 + (x - minX) * sc + (w - 60 - (maxX - minX) * sc) / 2;
    const py = y => h - 70 - (y - minY) * sc - (h - 130 - (maxY - minY) * sc) / 2;

    // cabeçalho
    ctx.fillStyle = '#1a1a2e';
    ctx.font = 'bold 15px Georgia, serif';
    ctx.fillText(`${DATA.AIRPORT.icao} — ${proc.name}`, 14, 22);
    ctx.font = '11px Georgia, serif';
    ctx.fillText(kind === 'star'
      ? 'Chegada padrão por instrumentos · Restrições: cruzar NO fixo na altitude/velocidade indicadas ("descer via")'
      : 'Saída padrão · Com "subir via SID": proa de pista até 900 ft AGL, então navega pelos fixos até o teto da carta', 14, 38);
    ctx.strokeStyle = '#1a1a2e'; ctx.strokeRect(6, 6, w - 12, h - 12);

    // aeroporto: pistas conforme o JSON carregado
    ctx.strokeStyle = '#333'; ctx.lineWidth = 3;
    const drawnPairs = new Set();
    for (const [rid, rw] of Object.entries(DATA.RUNWAYS)) {
      const pair = DATA.RWY_PAIR[rid];
      if (drawnPairs.has(pair)) continue;
      drawnPairs.add(pair);
      const ex = rw.thr[0] + Math.sin(U.d2r(rw.hdg)) * rw.len;
      const ey = rw.thr[1] + Math.cos(U.d2r(rw.hdg)) * rw.len;
      ctx.beginPath(); ctx.moveTo(px(rw.thr[0]), py(rw.thr[1])); ctx.lineTo(px(ex), py(ey)); ctx.stroke();
    }
    ctx.fillStyle = '#333';
    ctx.font = 'bold 10px Georgia, serif';
    ctx.fillText(DATA.AIRPORT.icao, px(0) - 14, py(0) + 18);

    // rota
    ctx.strokeStyle = '#20206a'; ctx.lineWidth = 2;
    ctx.beginPath();
    pts.forEach(([x, y], i) => i === 0 ? ctx.moveTo(px(x), py(y)) : ctx.lineTo(px(x), py(y)));
    ctx.stroke();
    // setas
    for (let i = 1; i < pts.length; i++) {
      const [x1, y1] = pts[i - 1], [x2, y2] = pts[i];
      const mx = px((x1 + x2) / 2), my = py((y1 + y2) / 2);
      const ang = Math.atan2(py(y2) - py(y1), px(x2) - px(x1));
      ctx.save(); ctx.translate(mx, my); ctx.rotate(ang);
      ctx.beginPath(); ctx.moveTo(6, 0); ctx.lineTo(-4, -4); ctx.lineTo(-4, 4); ctx.closePath();
      ctx.fillStyle = '#20206a'; ctx.fill(); ctx.restore();
    }

    // fixos + restrições
    ctx.lineWidth = 1.4;
    (kind === 'star' ? proc.route : proc.route.map(f => ({ fix: f }))).forEach((r, i) => {
      const [x, y] = U.fix(r.fix);
      const X = px(x), Y = py(y);
      ctx.strokeStyle = '#20206a'; ctx.fillStyle = '#20206a';
      ctx.beginPath(); ctx.moveTo(X, Y - 6); ctx.lineTo(X - 5, Y + 4); ctx.lineTo(X + 5, Y + 4); ctx.closePath(); ctx.stroke();
      ctx.font = 'bold 11px Georgia, serif';
      ctx.fillText(r.fix, X + 8, Y - 2);
      if (r.alt) {
        ctx.font = '10px Georgia, serif';
        ctx.fillStyle = '#8a2020';
        ctx.fillText((r.alt >= 10000 ? 'FL' + r.alt / 100 : r.alt.toLocaleString('pt-BR') + ' ft'), X + 8, Y + 10);
        if (r.spd) ctx.fillText(r.spd + ' kt', X + 8, Y + 21);
      }
    });

    // rodapé
    ctx.fillStyle = '#1a1a2e'; ctx.font = '10px Georgia, serif';
    const cfgLab = (DATA.CONFIGS[proc.cfg] && DATA.CONFIGS[proc.cfg].label) || 'Config ' + proc.cfg;
    ctx.fillText(`${cfgLab} · Uso exclusivo em simulação — ${DATA.AIRPORT.icao}`, 14, h - 14);
  }

  // ---------------- topo / status ----------------
  function refreshTop() {
    $('score').textContent = game.score;
    $('clockEl').textContent = game.clock() + 'Z';
    $('windEl').textContent = game.windStr();
    $('atisLetter').textContent = game.atisLetter();
    $('airportState').textContent = game.airportState.label || 'Normal';
    $('airportState').className = 'stat opstate ' + (game.airportState.state || 'normal');
    $('rankEl').textContent = game.rank();
    $('statLanded').textContent = game.stats.landed;
    $('statDeparted').textContent = game.stats.departed;
    $('statGA').textContent = game.stats.goarounds;
    $('statSep').textContent = game.stats.sepLoss;
    $('appVersion').textContent = game.versionInfo && game.versionInfo.label ? game.versionInfo.label : 'v—';
    const verTitle = (game.versionInfo && game.versionInfo.fullLabel ? game.versionInfo.fullLabel : 'Versão —')
      + ' — clique para ver o changelog';
    $('appVersion').title = verTitle;
    const vb = $('versionBtn');
    if (vb) vb.title = verTitle;
    $('versionLine').textContent = game.versionInfo && game.versionInfo.fullLabel ? game.versionInfo.fullLabel : 'Versão —';
  }

  // Markdown mínimo do version.md → HTML seguro o suficiente para conteúdo nosso
  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
  function inlineMd(s) {
    return escapeHtml(s)
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
      .replace(/\*([^*]+)\*/g, '<i>$1</i>');
  }
  function markdownToHtml(md) {
    const lines = String(md || '').replace(/\r\n/g, '\n').split('\n');
    const out = [];
    let inUl = false;
    const closeUl = () => { if (inUl) { out.push('</ul>'); inUl = false; } };
    for (const raw of lines) {
      const line = raw.replace(/\s+$/, '');
      if (/^---+\s*$/.test(line)) { closeUl(); out.push('<hr>'); continue; }
      if (!line.trim()) { closeUl(); continue; }
      const h = line.match(/^(#{1,3})\s+(.*)$/);
      if (h) {
        closeUl();
        const n = h[1].length;
        out.push('<h' + n + '>' + inlineMd(h[2]) + '</h' + n + '>');
        continue;
      }
      if (/^>\s?/.test(line)) {
        closeUl();
        out.push('<blockquote>' + inlineMd(line.replace(/^>\s?/, '')) + '</blockquote>');
        continue;
      }
      if (/^[-*]\s+/.test(line)) {
        if (!inUl) { out.push('<ul>'); inUl = true; }
        out.push('<li>' + inlineMd(line.replace(/^[-*]\s+/, '')) + '</li>');
        continue;
      }
      closeUl();
      out.push('<p>' + inlineMd(line) + '</p>');
    }
    closeUl();
    return out.join('\n');
  }

  function openChangelog() {
    const body = $('changelogBody');
    const md = game.versionInfo && game.versionInfo.markdown;
    if (!md) {
      body.innerHTML = '<p>Changelog indisponível.</p>';
    } else {
      body.innerHTML = markdownToHtml(md);
      body.scrollTop = 0;
    }
    $('changelogModal').classList.remove('hidden');
  }

  function flashBanner(text, cls) {
    const b = $('banner');
    b.textContent = text;
    b.className = 'show ' + (cls || '');
    clearTimeout(flashBanner._t);
    flashBanner._t = setTimeout(() => b.className = '', 3500);
  }

  function init(g) {
    game = g;
    if ('speechSynthesis' in window) speechSynthesis.onvoiceschanged = loadVoices;

    // entrada de comandos
    const input = $('cmdInput');
    const history = [];
    let hIdx = -1;
    function transmit() {
      if (!input.value.trim()) return;
      game.runCommand(input.value);
      history.unshift(input.value); if (history.length > 30) history.pop();
      hIdx = -1;
      input.value = '';
      $('btnSend').classList.remove('pending');
      $('btnQuickSend').classList.remove('pending');
      wheelUnstage(); // roletas voltam a espelhar a autorização vigente
      if (isTouch) input.blur(); // fecha o teclado do sistema após transmitir
    }
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter') transmit();
      else if (e.key === 'ArrowUp') { if (hIdx < history.length - 1) input.value = history[++hIdx]; e.preventDefault(); }
      else if (e.key === 'ArrowDown') { if (hIdx > 0) input.value = history[--hIdx]; else { hIdx = -1; input.value = ''; } e.preventDefault(); }
      else if (e.key === 'Escape') { input.value = ''; game.select(null); }
    });
    $('btnSend').onclick = transmit;
    $('btnQuickSend').onclick = transmit;
    for (const k of Object.keys(WHEELS)) attachWheel(k);
    // seleção preenche o callsign
    document.addEventListener('keydown', e => {
      if (e.target === input) return;
      if (e.key === 'Escape') { game.select(null); return; }
      if (e.key === 'p' || e.key === 'P') game.togglePause();
      if (/^[a-zA-Z0-9]$/.test(e.key)) { input.focus(); }
    });
    $('selClose').onclick = () => game.select(null);

    // expandir/recolher o detalhamento do painel de informações
    const selExpandBtn = $('selExpand');
    if (selExpandBtn) selExpandBtn.onclick = () => { selExpanded = !selExpanded; refreshSelPanel(); };

    // clique/Enter em qualquer indicativo (.csref): seleciona a aeronave viva
    // (painéis + caixa) — paridade com o clique no radar; senão só insere o texto
    document.addEventListener('click', e => {
      const t = e.target.closest && e.target.closest('.csref');
      if (t && t.dataset.cs) {
        e.preventDefault();
        e.stopPropagation();
        activateCallsign(t.dataset.cs);
      }
    }, true);
    document.addEventListener('keydown', e => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const t = e.target && e.target.closest && e.target.closest('.csref');
      if (t && t.dataset.cs) {
        e.preventDefault();
        activateCallsign(t.dataset.cs);
      }
    });

    $('btnCharts').onclick = openCharts;
    $('btnHelp').onclick = () => $('helpModal').classList.remove('hidden');
    const openVer = () => openChangelog();
    const vb = $('versionBtn');
    if (vb) {
      vb.onclick = openVer;
      vb.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openVer(); } };
    }
    const vl = $('versionLine');
    if (vl) {
      vl.onclick = openVer;
      vl.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openVer(); } };
    }
    document.querySelectorAll('.modal .close').forEach(b => b.onclick = () => b.closest('.modal').classList.add('hidden'));
    document.querySelectorAll('.modal').forEach(m => m.addEventListener('click', e => { if (e.target === m) m.classList.add('hidden'); }));

    $('btnPause').onclick = () => game.togglePause();
    document.querySelectorAll('#speedBtns button').forEach(b => b.onclick = () => {
      game.simSpeed = parseInt(b.dataset.s, 10);
      document.querySelectorAll('#speedBtns button').forEach(x => x.classList.toggle('on', x === b));
    });
    $('btnSound').classList.toggle('off', !game.settings.sound);
    $('btnTts').classList.toggle('off', !game.settings.tts);
    $('btnSound').onclick = () => { game.settings.sound = !game.settings.sound; $('btnSound').classList.toggle('off', !game.settings.sound); if (!game.settings.sound) setAlarm(false); game.savePrefs(); };
    $('btnTts').onclick = () => { game.settings.tts = !game.settings.tts; $('btnTts').classList.toggle('off', !game.settings.tts); if (!game.settings.tts) speechSynthesis.cancel(); game.savePrefs(); };
    $('btnCenter').onclick = () => Radar.fitView();

    // configurações de exibição (persistidas em localStorage)
    const setChk = (id, key, onChange) => {
      const el = $(id);
      if (!el) return;
      el.checked = !!game.settings[key];
      el.onchange = () => {
        game.settings[key] = el.checked;
        game.savePrefs();
        if (onChange) onChange(el.checked);
      };
    };
    setChk('setTrailLine', 'trailLine');
    setChk('setSweep', 'sweep');
    setChk('setFixNames', 'fixNames');
    setChk('setHistoricalAirlines', 'historicalAirlines', () => {
      if (game.applyAirlines) game.applyAirlines();
    });
    $('btnSettings').onclick = () => $('settingsModal').classList.remove('hidden');

    // sidebar recolhível (essencial no celular)
    const applySidebar = show => {
      $('sidebar').classList.toggle('hidden', !show);
      $('btnSidebar').classList.toggle('off', !show);
      window.dispatchEvent(new Event('resize'));
    };
    let sbOpen = window.innerWidth > 980; // começa fechada em telas pequenas
    applySidebar(sbOpen);
    $('btnSidebar').onclick = () => { sbOpen = !sbOpen; applySidebar(sbOpen); };

    // ATIS / METAR / pistas em uso
    $('atisBtn').onclick = () => { refreshAtisModal(); $('atisModal').classList.remove('hidden'); };

    // tela cheia (desktop e Android/Chrome)
    $('btnFull').onclick = () => {
      const el = document.documentElement;
      const req = el.requestFullscreen || el.webkitRequestFullscreen;
      const exit = document.exitFullscreen || document.webkitExitFullscreen;
      try {
        if (!document.fullscreenElement && req) {
          const p = req.call(el, { navigationUI: 'hide' });
          if (p && p.catch) p.catch(() => logSys('Tela cheia indisponível neste navegador.', 'bad'));
        } else if (document.fullscreenElement && exit) {
          exit.call(document);
        } else if (!req) {
          logSys('Tela cheia indisponível neste navegador.', 'bad');
        }
      } catch (e) {
        logSys('Tela cheia indisponível neste navegador.', 'bad');
      }
    };
    document.addEventListener('fullscreenchange', () => {
      $('btnFull').classList.toggle('on', !!document.fullscreenElement);
      window.dispatchEvent(new Event('resize'));
    });
  }

  function refreshAtisModal() {
    $('atisLetterBig').textContent = game.atisLetter();
    $('metarText').textContent = game.metar();
    const tw = game.tailwind();
    $('atisWarn').classList.toggle('hidden', tw < 8);
    if (tw >= 8) $('atisWarn').textContent =
      `⚠ Componente de cauda de ${Math.round(tw)} kt na pista ${DATA.CONFIGS[game.cfg].arrRwy} — considere trocar a configuração.`;
    const box = $('cfgSwitch');
    box.innerHTML = '';
    // MP: troca de pistas é da posição APP (ou de qualquer um se APP vaga)
    const mp = typeof Net !== 'undefined' && Net.active;
    const locked = mp && !game.canSetRunways();
    for (const [k, c] of Object.entries(DATA.CONFIGS)) {
      const b = document.createElement('button');
      const twK = game.tailwind(k);
      b.textContent = (k === game.cfg ? '● ' : '○ ') + c.label +
        `  (cauda ${twK > 0 ? Math.round(twK) : 0} kt)`;
      b.classList.toggle('on', k === game.cfg);
      b.disabled = locked;
      b.onclick = () => { game.setConfig(k); refreshAtisModal(); };
      box.appendChild(b);
    }
    if (locked) {
      const n = document.createElement('p');
      n.className = 'tiny';
      n.textContent = 'No multiplayer, a troca de pistas é da posição APP.';
      box.appendChild(n);
    }

    // uso de cada pista do fluxo: pouso / decolagem / ambas
    const useBox = $('rwyUse');
    useBox.innerHTML = '';
    const uses = [['pouso', 'Pouso'], ['dec', 'Decolagem'], ['ambas', 'Ambas']];
    for (const rwy of game.cfgRunways()) {
      const row = document.createElement('div');
      row.className = 'rwyUseRow';
      const name = document.createElement('b');
      name.textContent = rwy;
      row.appendChild(name);
      for (const [val, label] of uses) {
        const b = document.createElement('button');
        b.textContent = label;
        b.classList.toggle('on', (game.runwayUse[rwy] || 'ambas') === val);
        b.disabled = locked;
        b.onclick = () => { game.setRunwayUse(rwy, val); refreshAtisModal(); };
        row.appendChild(b);
      }
      useBox.appendChild(row);
    }
    const resumo = document.createElement('p');
    resumo.className = 'tiny';
    resumo.textContent = '✈ Pouso: ' + game.arrRwys().join(' / ') +
      '  ·  🛫 Decolagem: ' + game.depRwys().join(' / ');
    useBox.appendChild(resumo);

    // Restrições contextuais de emergência (Emergency Traffic Manager)
    if (game.airportState && game.airportState.state !== 'normal' && game.emergencyTrafficSummary) {
      const sum = game.emergencyTrafficSummary();
      const lines = [];
      for (const [rwy, info] of Object.entries(sum)) {
        if (info.state === 'available' || info.state === 'occupied') continue;
        const tag = info.state === 'blocked' ? 'bloqueada'
          : info.state === 'inspecting' ? 'em inspeção'
          : 'restrita (emergência)';
        lines.push(rwy + ': ' + tag + (info.reason ? ' — ' + info.reason : ''));
      }
      if (lines.length) {
        const emgP = document.createElement('p');
        emgP.className = 'tiny';
        emgP.style.color = 'var(--alert, #c44)';
        emgP.textContent = 'Emergência · ' + lines.join(' · ');
        useBox.appendChild(emgP);
      } else if (game.airportState.state === 'emergency') {
        const okP = document.createElement('p');
        okP.className = 'tiny';
        okP.textContent = 'Emergência ativa — pistas paralelas independentes podem operar normalmente.';
        useBox.appendChild(okP);
      }
    }
  }

  // preenche a barra de comando com uma instrução pendente de confirmação
  function propose(text) {
    const input = $('cmdInput');
    input.value = text;
    $('btnSend').classList.add('pending');
    if (!isTouch) input.focus();
  }

  // fecha o teclado do sistema se estiver aberto (chamado ao tocar no radar)
  function dismissKeyboard() {
    if (isTouch && document.activeElement === $('cmdInput')) $('cmdInput').blur();
  }

  return { init, refreshHandoffs, logATC, logPilot, logSys, logChat, refreshStrips, refreshSelPanel, refreshTop, setAlarm, chime, flashBanner, openCharts, openChangelog, propose, refreshAtisModal, dismissKeyboard, insertCallsign, isTouch };
})();
