#
# Backend Dockerfile for the PostgreSQL (Prisma) API.
# Build from the repository root: docker build -f backend/Dockerfile .
# Not verified with Docker yet; see docs/DEVELOPER_TASK_LIST.md P0-5.
#
FROM node:20-alpine

RUN apk add --no-cache openssl

WORKDIR /app/backend

COPY backend/package*.json ./
RUN npm ci

COPY database/prisma /app/database/prisma
RUN npx prisma generate --schema /app/database/prisma/schema.prisma

COPY backend/src ./src

ENV NODE_ENV=production
EXPOSE 3000

CMD ["node", "src/server.js"]
