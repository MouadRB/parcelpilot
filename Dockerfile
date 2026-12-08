# syntax=docker/dockerfile:1
# One multi-stage Dockerfile for every microservice of the npm workspace:
#   docker build --build-arg SERVICE=order-service -t ecommerce/order-service .
# Phase 7 builds versioned images for Kubernetes:
#   docker build --build-arg SERVICE=order-service --build-arg APP_VERSION=1.0 -t order-service:1.0 .
# The dependency and build stages are identical for all services, so Docker
# builds them once and reuses the cache for the 8 images.

# ---------------------------------------------------------------- dependencies
FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/common/package.json packages/common/
COPY services/auth-service/package.json services/auth-service/
COPY services/customer-service/package.json services/customer-service/
COPY services/inventory-service/package.json services/inventory-service/
COPY services/order-service/package.json services/order-service/
COPY services/payment-service/package.json services/payment-service/
COPY services/shipping-service/package.json services/shipping-service/
COPY services/notification-service/package.json services/notification-service/
COPY services/cart-service/package.json services/cart-service/
RUN npm ci --no-audit --no-fund

# ----------------------------------------------------------------------- build
FROM deps AS build
COPY tsconfig.base.json tsconfig.json ./
COPY packages packages
COPY services services
RUN npx tsc -b && npm prune --omit=dev --no-audit --no-fund

# --------------------------------------------------------------------- runtime
FROM node:22-alpine AS runtime
ARG SERVICE
ARG APP_VERSION=dev
ENV NODE_ENV=production \
    SERVICE_NAME=${SERVICE} \
    OTEL_SERVICE_NAME=${SERVICE} \
    APP_VERSION=${APP_VERSION}
WORKDIR /app
# the runtime only needs node: drop the package managers shipped with the base image (npm, npx,
# corepack, yarn): their bundled dependencies were most of the Trivy findings (smaller attack surface).
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
           /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-*
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/packages/common/package.json ./packages/common/package.json
COPY --from=build --chown=node:node /app/packages/common/dist ./packages/common/dist
COPY --from=build --chown=node:node /app/services/${SERVICE}/package.json ./services/${SERVICE}/package.json
COPY --from=build --chown=node:node /app/services/${SERVICE}/dist ./services/${SERVICE}/dist
WORKDIR /app/services/${SERVICE}
USER node
# Docker Compose only (Kubernetes ignores HEALTHCHECK and uses the liveness /
# readiness probes): a container is healthy when it is ready to serve.
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "--enable-source-maps", "-r", "@ecom/common/tracing", "dist/index.js"]
