FROM oven/bun:1.3.14
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production
COPY . .
ENV TOGGLE_DATA_DIR=/data/live
CMD ["bun", "src/server.ts"]
