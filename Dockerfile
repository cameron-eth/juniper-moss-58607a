# The Sleeper Rank worker for Fly.io (CLOUD.md): crawler, ranking, cloud sync and lookup dispatch.
FROM node:22-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY scripts ./scripts
COPY public ./public
CMD ["node", "scripts/cloud-start.js"]
