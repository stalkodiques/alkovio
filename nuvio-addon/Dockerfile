FROM node:22-bookworm-slim

ENV NODE_ENV=production \
    PORT=8080 \
    ALKOSCAN_DATA_DIR=/data

WORKDIR /app

# Explicit source copies keep local configuration, sessions and caches out of the image.
COPY --chown=node:node package.json app.mjs server.mjs cloud.mjs ./
COPY --chown=node:node lib ./lib
COPY --chown=node:node public ./public
RUN mkdir -p /data && chown node:node /data

USER node
VOLUME ["/data"]
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "--input-type=module", "-e", "try { const host = new URL(process.env.ALKOSCAN_PUBLIC_URL).host; const response = await fetch('http://127.0.0.1:' + process.env.PORT + '/healthz', { headers: { Host: host }, signal: AbortSignal.timeout(4000) }); process.exit(response.ok ? 0 : 1); } catch { process.exit(1); }"]

CMD ["node", "cloud.mjs"]
