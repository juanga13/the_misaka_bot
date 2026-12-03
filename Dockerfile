# ---- build ----
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# ---- runtime ----
FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
# fonts for the /lol scoreboard picture
COPY assets ./assets
# data.json lives here; mount a host folder to keep it across rebuilds
ENV DATA_PATH=/data/data.json
VOLUME /data
CMD ["node", "dist/bot.js"]
