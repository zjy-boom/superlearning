FROM node:24-bookworm-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && mkdir -p /data && chown node:node /data
COPY --chown=node:node server server
COPY --chown=node:node public public
COPY tests/study-planner.test.js tests/
RUN node --test tests/study-planner.test.js
USER node
CMD ["node", "server/index.js"]
