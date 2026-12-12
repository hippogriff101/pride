# Stage 1: read the git commit from the build context (never fails if .git is missing).
FROM node:22-alpine AS version
WORKDIR /src
COPY . .
RUN node src/version.js /src /version.json

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY public ./public
COPY --from=version /version.json ./version.json
EXPOSE 3000
USER node
CMD ["node", "src/server.js"]
