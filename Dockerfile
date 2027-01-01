# ============================================================
# Dockerfile — jogo + servidor multiplayer num container só
# (Coolify na VPS; o servidor Node entrega os estáticos e o WebSocket /ws)
# ============================================================
FROM node:22-slim

ENV NODE_ENV=production \
    PORT=3000

WORKDIR /app

# dependências do servidor primeiro (aproveita o cache de camadas do Docker)
COPY server/package.json server/package-lock.json ./server/
RUN cd server && npm ci --omit=dev && npm cache clean --force

# resto do projeto (o .dockerignore deixa de fora .git, testes e docs)
COPY . .

USER node
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/saude').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server/index.js"]
