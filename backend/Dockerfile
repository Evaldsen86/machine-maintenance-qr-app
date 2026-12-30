# Backend image for the PostgreSQL (Prisma) API and worker.
# Build from the repository root: docker build -f backend/Dockerfile .
FROM node:20-alpine

RUN apk add --no-cache openssl wget

WORKDIR /app/backend

COPY backend/package.json backend/package-lock.json ./
RUN npm ci

COPY database/prisma /app/database/prisma
RUN npx prisma generate --schema /app/database/prisma/schema.prisma

COPY backend/src ./src

RUN mkdir -p /data/uploads \
  && chown -R node:node /app /data/uploads

ENV NODE_ENV=production
ENV PORT=3000
ENV UPLOAD_DIR=/data/uploads

USER node
EXPOSE 3000

CMD ["node", "src/server.js"]
