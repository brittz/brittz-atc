# Contrato de Arquitetura — Multiplayer MVP (F1+F3)

> Contrato entre os módulos. Agentes implementadores: sigam EXATAMENTE esta interface.
> Convenções: JavaScript puro (sem build/bundler), 'use strict', comentários em pt-BR,
> mesmo estilo dos arquivos existentes. O single-player DEVE continuar funcionando igual.

## 1. Estrutura de pastas alvo

```
engine/            motor compartilhado (browser + Node)
  data.js          (movido de js/data.js — DATA + U)
  radio_phrase.js   fraseologia de callsigns (Uno/Meia, ICAO)
  voice_phrase.js   conversão fonética p/ TTS (pistas, FL, freq…)
  emergency.js     perfis/estados/evolução das emergências (V2)
  runway_state.js  estados por pista (livre/ocupada/bloqueada/inspeção)
  emergency_units.js  veículos de resposta (ARFF, ambulância, etc.)
  emergency_response.js  despacho / fases da resposta de aeroporto
  emergency_traffic.js restrições contextuais de tráfego durante emergência
  approach.js      Procedure/Nav/Approach managers (STAR, ILS, visual, ALTPISTA…)
  aircraft.js      (movido de js/aircraft.js)
  commands.js      (movido de js/commands.js)
  core.js          NOVO: classe GameCore (simulação headless, extraída de js/main.js)
js/                cliente browser
  main.js          adapta GameCore ao DOM/single-player (facade `game` preservada)
  airline_service.js  base de companhias (data/airlines.json) → DATA.AIRLINES
  net.js           NOVO: cliente WebSocket + modo multiplayer
  radar.js, ui.js  inalterados na medida do possível
server/
  index.js         NOVO: HTTP estático + WebSocket + sessões
  sessions.js      NOVO: gerência de sessões/posições/chat
  store.js         NOVO: persistência (MongoDB opcional via env, fallback memória)
  package.json     deps: ws (mongodb opcional)
data/
  airlines.json    companhias ativas e históricas (AirlineService)
```

Compatibilidade dual: cada arquivo de `engine/` termina com:
```js
if (typeof module !== 'undefined') module.exports = { ... };
```
No browser continuam expondo os globais atuais (`DATA`, `U`, `Aircraft`, `Commands`,
`GameCore`). O `index.html` passa a carregar `engine/*.js` no lugar de `js/data.js`,
`js/aircraft.js`, `js/commands.js`.

## 2. GameCore (engine/core.js)

Extraído do objeto `game` de js/main.js: TODA a simulação, ZERO DOM/UI.

```js
class GameCore {
  constructor(airportJson, { cfg, traffic, emit })
  // emit(ev) é chamado para todo efeito não-simulado; ev.type ∈:
  //  'radio' {who:'atc'|'pilot'|'sys', cs?, radio?, text, cls?}
  //    atc: text = corpo da instrução (sem callsign); cs/radio p/ fraseologia no cliente
  //    pilot: text = readback; cs identifica a aeronave
  //  'score' {delta, why, total}
  //  'banner'{text, cls} · 'chime' {} · 'alarm' {on}
  //  'atis'  {letter, metar}
  //  'heli-crossed' etc. NÃO existem: usar radio/score

  tick(dt)                    // avança simulação (substeps internos como hoje)
  runCommand(line)            // parse+aplica; retorna {ok, err?}; emite radio
  setConfig(k)                // troca de fluxo/cabeceiras (reseta runwayUse ao padrão)
  setRunwayUse(rwy, use)      // 'pouso'|'dec'|'ambas' por pista do fluxo;
                              // valida ≥1 pista de pouso E ≥1 de decolagem;
                              // se o uso exclusivo esgotar um papel, complementar
                              // automaticamente outra pista do fluxo (troca L↔R)
  cfgRunways() / arrRwys() / depRwys()  // pistas do fluxo e listas por papel
  serialize()                 // snapshot completo p/ rede (ver §5)
  // campos públicos (leitura): aircraft[], score, stats, time, cfg, runwayUse,
  //   weather, conflictPairs, airportState, started, traffic
  // métodos públicos que o motor de aeronaves usa (mantidos): radioPilot,
  //   execPending, touchdown, onGoAround, runwayOccupied, windStr, clock,
  //   completeHandoff, onHeliCrossed, addScore, metar, atisLetter, tailwind,
  //   spawnArrival, spawnDeparture, spawnHeli
}
```

O que fica FORA do core (permanece em js/main.js): `selected`, `settings`, `simSpeed`,
`paused` (pausa/velocidade são do cliente SP; no MP o servidor manda o tempo), DOM,
localStorage, bootstrap, seleção de aeroporto. `js/main.js` mantém a facade `game`
com os MESMOS nomes usados por radar.js/ui.js (game.aircraft → core.aircraft etc.),
para que radar.js e ui.js não precisem mudar.

## 3. Protocolo WebSocket (JSON, 1 mensagem por frame)

Cliente → Servidor:
```
{t:'hello', nick}                       → responde hello-ok|error
{t:'create', cfg, traffic, historicalAirlines?}  → cria sessão SBCV, vira host, responde session
{t:'join', code}                        → entra no lobby
{t:'position', pos}                     → 'TWR'|'APP'|'OBS' (livre se vaga)
{t:'start'}                             → só host; inicia
{t:'cmd', line}                         → comando ATC (valida posição, §4)
{t:'chat', text, to?}                   → to = nick (privado) ou ausente (sessão)
{t:'setconfig', cfg}                    → troca o fluxo/pistas em uso (autoridade APP, §4)
{t:'setrunwayuse', rwy, use}            → uso de uma pista do fluxo: 'pouso'|'dec'|'ambas' (autoridade APP, §4)
{t:'handoff', cs, accept}               → resposta da posição de destino a uma proposta de HO (§4.1)
{t:'leave'}
```
`historicalAirlines` (bool, opcional): se true, o host inclui companhias
encerradas/incorporadas na geração de tráfego da sessão (via AirlineService →
DATA.AIRLINES antes do GameCore). Padrão false.

Servidor → Cliente:
```
{t:'hello-ok', nick}
{t:'session', code, host, state:'lobby'|'ativa', players:[{nick,pos}], cfg, traffic, historicalAirlines?}
{t:'start', airport:<JSON completo do aeroporto>, cfg, time}
{t:'snap', time, score, stats, weather:{dir,spd,qnh,temp}, atis, cfg, runwayUse, airportState, runwayStates, emergencyUnits, emergencyResponse, conflictPairs:[{a,b,d,loss}], handoffs:[{cs,from,to,ttl}], aircraft:[...]}
{t:'radio', who, cs?, radio?, text, cls?}
{t:'chat', from, to?, text}
{t:'handoff', cs, from, to, status, ttl?, by?}   → status 'proposta'|'aceita'|'recusada'|'expirada'|'cancelada' (§4.1)
{t:'event', kind:'banner'|'chime'|'alarm'|'config', ...payload}
{t:'error', msg}
```
`conflictPairs` (snap): pares em alerta STCA na forma leve `{a:csA, b:csB, d:NM, loss:bool}`
(`loss` true = perda de separação; false = previsão). O cliente resolve os callsigns nas
aeronaves hidratadas e recalcula a distância a cada quadro para desenhar as linhas.

`{t:'event', kind:'config', cfg, label}`: emitido quando o fluxo (`setconfig`) ou o uso das
pistas (`setrunwayuse`) muda; o cliente atualiza `cfg` e o rótulo do cabeçalho. O novo
`runwayUse` chega no snapshot seguinte; o ATIS novo chega como `radio` de sistema.

Recorde: é conceito do single-player. Sessão multiplayer não grava recorde local; o
placar da sessão fica em `results` no store (§7).

Snapshots a 1 Hz por sessão; radio/chat/event imediatos. Sessão: código de 5 letras
maiúsculas. Sessão morre 60 s depois do último jogador sair.

## 4. Posições e autoridade de comando (MVP)

Primeiro token do comando (após callsign) define o domínio:
- **TWR**: ALINHAR/LU, DEC/TO/CTO/DECOLAR/TAKEOFF/TKFF/TKOF, AP/POUSO/CTL,
  ABORTAR/ABT/RTO/REJECT, LIVRAR/VACATE, TAXI/TAXIAR, CRZ/CRUZAR/CROSS/CRUZAMENTO, ARR/GA/ARREMETER,
  DISPATCH_FIRE/DISPATCH_AMBULANCE/DISPATCH_MEDICAL/DISPATCH_FULL, END_EMERGENCY
  (aliases naturais: ACIONE BOMBEIROS, ENCERRAR EMERGÊNCIA, etc. — canonicamente os tokens acima)
- **APP**: todo o resto (A, V, P, DCT, VIA, ILS, VISUAL, CANCELSTAR, VETORES,
  ALTPISTA, CANCELVISUAL, RNAV, VOR, STAR, SID, ESPERA, HO, APOS, REPORTE…)
- **OBS**: nenhum comando; só chat.
Regra: se a posição dona do comando estiver ocupada por OUTRO jogador, quem não é o
dono recebe `{t:'error', msg:'instrução da posição TWR/APP'}`. Se a posição está vaga,
qualquer jogador (não-OBS) pode dar o comando (cobertura).

Pistas em uso (`setconfig` / `setrunwayuse`): autoridade da posição **APP**, com a mesma
cobertura — se APP estiver vaga, qualquer jogador não-OBS troca; OBS nunca troca.

### 4.1 Controle da aeronave e passagem entre posições (HO dirigido)

- Cada aeronave tem `ctlPos`: a posição que a controla agora. O servidor define no
  primeiro tick em que a vê: saída (`dep`) e helicóptero (`hel`) → `TWR`; chegada
  (`arr`) → `APP`. Vai no snapshot (§5). No single-player fica `null` e nada muda.
- Autoridade de comando, nesta ordem:
  1. se `ctlPos` está ocupada por OUTRO jogador → `{t:'error', msg:'TAM3412 está com a posição APP'}`;
  2. depois, a regra de domínio por token acima (domínio máximo da posição: a TWR não
     dá instrução de APP nem na aeronave que controla, e vice-versa), com cobertura.
- `CS HO TWR` / `CS HO APP` (aliases `TRANSFERIR`/`TRF`, e `TORRE` = TWR): proposta de
  transferência. O servidor exige que o remetente controle a aeronave (`ctlPos` é a
  posição dele, ou está vaga e ele não é OBS), que o destino seja outra posição, ocupada
  por um jogador, e que não haja outra proposta pendente para o mesmo callsign. Destino
  vago → erro (com a posição vaga o remetente já pode dar as instruções por cobertura).
- Proposta: todos recebem `{t:'handoff', cs, from, to, status:'proposta', ttl:30, by}`;
  só o jogador na posição `to` pode responder `{t:'handoff', cs, accept}`.
  - Aceite → `ctlPos = to`, +25 pts para a sessão, o piloto confirma a troca no rádio,
    todos recebem `status:'aceita'`.
  - Recusa → `status:'recusada'`; a aeronave fica com quem propôs.
  - 30 s sem resposta → `status:'expirada'` (recusa implícita).
  - Aeronave sumiu (pousou/saiu) ou a posição de destino ficou vaga → `status:'cancelada'`.
- `snap.handoffs` lista as propostas pendentes `{cs, from, to, ttl}` (ttl em segundos
  restantes), para o cliente redesenhar o aviso mesmo se perder uma mensagem.
- `CS HO` sem posição e `CS HO CTR`: comportamento de sempre (Centro controlado pelo
  computador, `completeHandoff`), sujeito à autoridade acima.

## 5. Serialização de aeronave (snapshot)

Whitelist (nada além disso): `cs, radio, type, kind, x, y, alt, spd, hdg, vs, clrAlt,
clrSpd, spdMode, state, ctlPos, nav, app, landClr, star, sid, dest, origin, rwy, emergency, via, stca,
goingAround, timer, vacateClr, vacateSide, pilotAi:{pendingAsk,standbyUntil}, heliState, heliAuto, hovering, hoverPos, hoverHdg, crossRequested, crossCleared, wptExit,
trail, pending:[{label}], reports:[{label}], airportInSight, sightRequested, flightPlan:{type,name,route}.

`app` é `{phase:'none'|'cleared'|'loc'|'gs', rwy, type:'ils'|'visual'|null}` — `type`
distingue ILS de aproximação visual (mesmo eixo de pista na v1).

`origin` (procedência da chegada) é simétrico a `dest` (destino da saída), usado pelo
painel de informações (`AircraftInfo`). Sorteado no spawn a partir de
`DATA.ORIGINS[<fixo de entrada da STAR>]` (opcional no JSON do aeroporto).

`airportState` do snapshot é um objeto leve `{state:'normal'|'emergency'|'recovery',
label, active:[callsigns], emergencyCs?, summary?}`. O campo `emergency` da aeronave
também é serializado como resumo leve (`active, kind, title, declaration, severity,
stage, evolution, answers, info, outcome, resultNote`) para o cliente reidratar com
o módulo `engine/emergency.js` sem depender do servidor para a UI.

Campos de resposta de aeroporto (Airport Emergency Response):
- `runwayStates`: mapa `{[rwyId]: {state, reason, blockedBy, until, label}}` — estados
  `free|occupied|blocked|inspecting|cleared` (ver `engine/runway_state.js`).
- `emergencyUnits`: lista de veículos `{id, type, x, y, hdg, phase, targetRwy, targetCs,
  short, color, ...}` para o radar desenhar marcadores.
- `emergencyResponse`: `{occurrences:{[cs]:{phase, assistance, dispatched, ...}}, units}`
  (espelho completo leve; `emergencyUnits` no topo do snap é a lista pronta para UI).

No cliente MP, cada snapshot HIDRATA instâncias reais de `Aircraft`
(`Object.assign(new Aircraft({...}), dados)`) para radar.js/ui.js funcionarem sem
mudanças; entre snapshots o cliente roda `ac.update(dt, coreFake)` para interpolar
(dead reckoning com o próprio motor; o snapshot seguinte corrige).

## 6. Cliente multiplayer (js/net.js + lobby)

- Tela inicial ganha bloco "Multiplayer": nick + [Criar sessão] | [código + Entrar].
- Lobby: lista de jogadores/posições (botões TWR/APP/OBS), host tem [▶ Iniciar].
- Em jogo: `game` entra em modo remoto: `runCommand` → `{t:'cmd'}`; radio/score/atis
  vêm dos eventos; pausa/velocidade desabilitados; strips/radar/roletas idênticos.
- Chat pela caixa de comando: linha começando com `/c texto` (sessão) ou
  `/w nick texto` (privado). Mensagens de chat aparecem no log com classe própria.
- URL do servidor: mesma origem (o server serve os estáticos); `ws://host/ws`.

## 7. Persistência (server/store.js)

- `MONGODB_URI` definido → usa driver mongodb (users por nick, results, chats TTL 30d).
- Sem env → fallback em memória com a MESMA interface (o servidor nunca depende do
  Mongo para funcionar). Login Google fica para fase seguinte (scaffold: função
  `authGoogle()` stub documentado).

## 8. Como rodar

- SP (como hoje): `python -m http.server 8123` ou o próprio server abaixo.
- MP: `cd server && npm install && node index.js` → http://localhost:8124 (estáticos
  da raiz do projeto + `/ws`). Porta via `PORT`. O servidor não entrega arquivos
  ocultos, `server/` nem `node_modules`; `GET /saude` responde a verificação de saúde;
  ping WS a cada 30 s (heartbeat, não muda o protocolo JSON).
- Produção: container (`Dockerfile`) no Coolify, em https://atc.brittz.dev.br —
  ver `docs/DEPLOY.md`.
```
