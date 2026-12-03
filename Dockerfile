FROM node:22-slim

WORKDIR /app

# Install dependencies first for Docker layer caching
COPY package*.json ./
RUN npm ci

# Copy application source and build both React frontend and Node backend
COPY . .
RUN npm run build && npm prune --omit=dev

# Persistent directories for SQLite database, backups, and logs
RUN mkdir -p /data/backups /data/logs

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    DB_PATH=/data/monitor.sqlite \
    BACKUP_DIR=/data/backups \
    LOG_DIR=/data/logs \
    MONITOR_TIMEZONE=Asia/Tehran \
    CYCLE_START_TIME_TEHRAN=18:30

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["npm", "start"]
