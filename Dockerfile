FROM rust:1-trixie AS engine
RUN cargo install thruput --version 0.49.1 --locked --root /engine

FROM node:24-trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates procps && rm -rf /var/lib/apt/lists/*
COPY --from=engine /engine/bin/thruput /usr/local/bin/
WORKDIR /flyby
RUN mkdir -p dist gateway/data apps/tapline/data apps/outgrow/data apps/exchange/data apps/dice/data apps/auction/data apps/predict/data apps/budget/data apps/stream/data apps/roulette/data apps/coinflip/data apps/holdfast/data site/data && chown -R node:node /flyby
USER node
COPY --chown=node:node package.json package-lock.json ./
COPY --chown=node:node sdk/package.json sdk/
COPY --chown=node:node gateway/package.json gateway/
COPY --chown=node:node apps/starter/package.json apps/starter/
COPY --chown=node:node apps/tapline/package.json apps/tapline/
COPY --chown=node:node apps/outgrow/package.json apps/outgrow/
COPY --chown=node:node apps/exchange/package.json apps/exchange/
COPY --chown=node:node apps/oracle/package.json apps/oracle/
COPY --chown=node:node apps/dice/package.json apps/dice/
COPY --chown=node:node apps/auction/package.json apps/auction/
COPY --chown=node:node apps/predict/package.json apps/predict/
COPY --chown=node:node apps/budget/package.json apps/budget/
COPY --chown=node:node apps/stream/package.json apps/stream/
COPY --chown=node:node apps/roulette/package.json apps/roulette/
COPY --chown=node:node apps/coinflip/package.json apps/coinflip/
COPY --chown=node:node apps/offer/package.json apps/offer/
COPY --chown=node:node apps/board/package.json apps/board/
COPY --chown=node:node apps/holdfast/package.json apps/holdfast/
COPY --chown=node:node site/package.json site/
RUN npm ci
COPY --chown=node:node . .
# Or start.ts takes the packages for older than their list, and gets them all again at every start.
RUN touch node_modules/.package-lock.json
# The engine is the one above.
CMD ["node", "start.ts", "--host", "0.0.0.0", "--release"]
