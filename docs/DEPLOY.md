# Deploy — VPS com Coolify (atc.brittz.dev.br)

O jogo e o servidor multiplayer rodam **num container só**: o `server/index.js`
entrega os arquivos estáticos e atende o WebSocket em `/ws` (mesma origem, então o
cliente conecta em `wss://atc.brittz.dev.br/ws` sem configuração).

## Como está montado

- **Build:** `Dockerfile` na raiz (node:22-slim, `npm ci` só do `server/`).
- **Porta:** `3000` (variável `PORT`; o Coolify expõe essa porta no domínio).
- **Saúde:** `GET /saude` → `{"ok":true,...}` (usado pelo `HEALTHCHECK` do container).
- **Deploy automático:** a cada commit na `main` (GitHub → Coolify).
- **Domínio:** `atc.brittz.dev.br` (registro A na zona `brittz.dev.br`, Registro.br,
  apontando para a VPS); HTTPS pelo Coolify (Let's Encrypt).
- **Persistência:** opcional. Sem `MONGODB_URI` o servidor usa o fallback em memória
  (sessões e chat somem num redeploy, o que é aceitável no MVP).

## Rodar o container localmente

```
docker build -t brittz-atc .
docker run --rm -p 3000:3000 brittz-atc
# http://localhost:3000  (multiplayer em ws://localhost:3000/ws)
```

## Vercel

O deploy estático antigo (brittz-atc.vercel.app) continua publicando a `main` até ser
desligado. Ele só serve o single-player; o multiplayer exige o servidor Node.
