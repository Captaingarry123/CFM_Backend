# Production image for the DexCentral API (and the one-off migration task).
# Two stages: build TypeScript with dev tools, then ship only compiled code and
# production dependencies on a small base, running as a non-root user.
# Built for ARM64 (Graviton) to match the Fargate task definition:
#   docker buildx build --platform linux/arm64 -t <ecr-repo>:<git-sha> .

FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build \
 && mkdir -p dist/db/migrations \
 && cp src/db/migrations/*.sql dist/db/migrations/

FROM node:22-bookworm-slim
ENV NODE_ENV=production
# Amazon RDS certificate authorities, so database connections verify the server
# certificate (sslmode=require is verified in full by node-postgres) instead of trusting any certificate.
ADD --chmod=644 https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem /etc/ssl/certs/rds-global-bundle.pem
ENV NODE_EXTRA_CA_CERTS=/etc/ssl/certs/rds-global-bundle.pem
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
USER 1000
EXPOSE 4000
CMD ["node", "dist/server.js"]
