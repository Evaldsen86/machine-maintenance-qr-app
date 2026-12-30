# Frontend image: build the Vite SPA and serve it with Nginx.
# Same origin as the API, so VITE_API_URL is the relative path /api/v1.
FROM node:20-alpine AS build

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .

ARG VITE_API_URL=/api/v1
ENV VITE_API_URL=$VITE_API_URL

RUN npm run build

FROM nginx:1.27-alpine AS runtime

RUN apk add --no-cache openssl curl

COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY docker/nginx.conf /etc/nginx/maskiina.conf.template
COPY docker/nginx-entrypoint.sh /docker-entrypoint.d/40-maskiina-certs.sh
COPY --from=build /app/dist /usr/share/nginx/html

RUN chmod +x /docker-entrypoint.d/40-maskiina-certs.sh \
  && mkdir -p /etc/nginx/certs

EXPOSE 80 443
