FROM node:24-bookworm-slim AS deps
WORKDIR /srv/messenger
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

FROM node:24-bookworm-slim
ENV NODE_ENV=production PORT=8080
WORKDIR /srv/messenger
COPY --from=deps /srv/messenger/node_modules ./node_modules
COPY package.json server.mjs email-auth.mjs index.html app.css app.js ./
USER node
EXPOSE 8080
CMD ["node", "server.mjs"]
