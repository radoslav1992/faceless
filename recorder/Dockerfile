# The demo recorder (recorder/server.cjs): a headed Chromium on a virtual screen, captured by FFmpeg.
# Playwright's own image brings Chromium and what it needs; its version is the `playwright` package's below.
FROM mcr.microsoft.com/playwright:v1.63.0-noble
RUN apt-get update && apt-get install -y --no-install-recommends xvfb ffmpeg fonts-noto-core fonts-noto-color-emoji ca-certificates && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production
WORKDIR /app
RUN npm install --no-audit --no-fund --omit=dev playwright@1.63.0 && npm cache clean --force
COPY server.cjs record.cjs /app/
# The recording's own sounds: keys, clicks, pops and a whoosh.
COPY sounds /app/sounds
# Pages are the customers': the browser never runs as root, and the machine holds no secrets.
USER pwuser
EXPOSE 8080
CMD ["node", "/app/server.cjs"]
