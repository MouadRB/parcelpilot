# syntax=docker/dockerfile:1
# ParcelPilot storefront image (Next.js standalone output).
#   docker build -t parcelpilot/storefront:1.0 ui/
FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

FROM deps AS build
COPY . .
# NEXT_PUBLIC_* values are compiled into the browser bundle at build time
ARG NEXT_PUBLIC_SHOW_TEST_PAYMENTS=true
# the version (CI tag) is also needed here: pages rendered at build time show it in the footer
ARG APP_VERSION=dev
ENV NEXT_PUBLIC_SHOW_TEST_PAYMENTS=${NEXT_PUBLIC_SHOW_TEST_PAYMENTS} NEXT_TELEMETRY_DISABLED=1 APP_VERSION=${APP_VERSION}
RUN npm run build

FROM node:22-alpine AS runtime
ARG APP_VERSION=dev
ENV NODE_ENV=production PORT=3000 HOSTNAME=0.0.0.0 NEXT_TELEMETRY_DISABLED=1 APP_VERSION=${APP_VERSION}
WORKDIR /app
# the runtime only needs node: drop the package managers shipped with the base image (npm, npx,
# corepack, yarn): their bundled dependencies were most of the Trivy findings (smaller attack surface).
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
           /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-*
RUN addgroup -S -g 1001 nextjs && adduser -S -u 1001 -G nextjs nextjs
COPY --from=build --chown=nextjs:nextjs /app/.next/standalone ./
COPY --from=build --chown=nextjs:nextjs /app/.next/static ./.next/static
COPY --from=build --chown=nextjs:nextjs /app/public ./public
USER nextjs
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.js"]
