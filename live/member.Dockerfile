# A member of a session's council, for Linux, or Docker on Windows, with an Intel or AMD processor. It opens no port.
# docker run -d --name flyby-member --restart unless-stopped -v flyby-member:/data \
#   $(docker build -q -f live/member.Dockerfile https://github.com/FlybyNetwork/flyby.git) \
#   --session https://session.flyby.network --by "Your name"
FROM node:24-trixie-slim
ARG ENGINE=https://github.com/FlybyNetwork/flyby/releases/download/engine-flyby.3/flyby-engine-linux-x86-64.tgz
ARG ENGINE_SHA256=8384e0c671a1f04a547f85fc942993bf84653159b4adf81e697817c9a8956c8a
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl eatmydata procps && rm -rf /var/lib/apt/lists/*
RUN mkdir -p /engine/ours /engine/quick /data && curl -fsSL -o /engine.tgz "$ENGINE" && echo "$ENGINE_SHA256  /engine.tgz" | sha256sum -c \
  && tar -xzf /engine.tgz -C /engine/ours && rm /engine.tgz && ln -s ../ours/hog-devnode /engine/quick/ \
  # The engine can make its blocks again after a power cut, so it needn't wait for the disk. The member's own memory has to.
  && printf '#!/bin/sh\nexec eatmydata /engine/ours/thruput "$@"\n' > /engine/quick/thruput && chmod +x /engine/quick/thruput && chown node:node /data
# As much as our public session's engine may take. It stops if what contracts store outgrows it.
ENV ENGINE_MEMORY=4G FLYBY_ENGINE=/engine/quick NODE_OPTIONS=--disable-warning=ExperimentalWarning
WORKDIR /flyby
COPY package.json package-lock.json old-node.cjs ./
COPY sdk/package.json sdk/
COPY gateway/package.json gateway/
RUN npm ci --omit=dev --workspace sdk --workspace gateway
COPY sdk sdk
COPY gateway gateway
COPY contracts contracts
COPY apps/ending.ts apps/
USER node
VOLUME /data
STOPSIGNAL SIGINT
ENTRYPOINT ["node", "gateway/src/member-main.ts", "--dir", "/data", "--network", "testnet"]
