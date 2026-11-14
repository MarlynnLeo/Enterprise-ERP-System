# Frontend production image
FROM node:22-alpine AS builder

WORKDIR /app

ARG APP_BUILD_ID
ARG NPM_REGISTRY=https://registry.npmmirror.com
ENV APP_BUILD_ID=$APP_BUILD_ID

COPY package*.json ./
RUN npm config set registry "${NPM_REGISTRY}" && \
    npm ci --fetch-retries=5 --fetch-retry-mintimeout=20000 --fetch-retry-maxtimeout=120000

COPY . .

RUN npm run build
RUN node scripts/validate-menu-implementation.mjs --dist dist

FROM nginx:1.27-alpine

ARG APK_MIRROR=mirrors.tuna.tsinghua.edu.cn

COPY --from=builder /app/dist /usr/share/nginx/html
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY nginx-security-headers.conf /etc/nginx/snippets/security-headers.conf

# Vite preserves public file modes from the release archive. The nginx worker
# must be able to traverse directories and read assets even after a 077 umask.
RUN find /usr/share/nginx/html -type d -exec chmod 755 {} + && \
    find /usr/share/nginx/html -type f -exec chmod 644 {} + && \
    chmod 755 /etc/nginx/snippets && \
    chmod 644 /etc/nginx/snippets/security-headers.conf

RUN sed -i "s|dl-cdn.alpinelinux.org|${APK_MIRROR}|g" /etc/apk/repositories && \
    apk add --no-cache tzdata
ENV TZ=Asia/Shanghai

EXPOSE 80

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://localhost:80/ && \
      wget --no-verbose --tries=1 --spider http://localhost:80/avatar-frames/rainbow-star.png || exit 1

CMD ["nginx", "-g", "daemon off;"]
