# Production Dockerfile for MusicFlow
FROM node:20-slim AS base

# Install system dependencies (curl, python3, ffmpeg)
RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    python3 \
    ca-certificates \
    ffmpeg \
 && rm -rf /var/lib/apt/lists/* \
 && ln -sf /usr/local/bin/node /usr/bin/node

WORKDIR /app

# Copy package manifests and prepare-binaries script
COPY package*.json prepare-binaries.js version.json ./

# Install production dependencies
RUN npm ci --omit=dev --ignore-scripts || npm install --omit=dev --ignore-scripts

# Copy runtime application files only
COPY server.js ./
COPY lib ./lib
COPY public ./public

# Download Linux yt-dlp binary strictly during image build
RUN node prepare-binaries.js --strict

# Ensure writable data directory owned by non-root user
RUN mkdir -p /app/data /app/temp_downloads && chown -R node:node /app
USER node

EXPOSE 3000

ENV NODE_ENV=production
ENV PORT=3000
ENV HOST=0.0.0.0

CMD ["node", "server.js"]
