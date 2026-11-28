# InstaSave en contenedor: Node + ffmpeg + yt-dlp
FROM node:22-bookworm-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg ca-certificates curl \
 && rm -rf /var/lib/apt/lists/*

# Motor yt-dlp (binario independiente, no necesita Python)
RUN curl -fsSL -o /usr/local/bin/yt-dlp \
      https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux \
 && chmod +x /usr/local/bin/yt-dlp

WORKDIR /app
COPY package.json server.js ./
COPY public ./public

RUN mkdir -p descargas .tmp .cookies bin \
 && chown -R node:node /app
USER node

ENV NODE_ENV=production \
    PUBLIC_MODE=1 \
    PORT=8080 \
    FILE_TTL_HOURS=3 \
    MAX_CONCURRENT_JOBS=2

EXPOSE 8080
CMD ["node", "server.js"]
