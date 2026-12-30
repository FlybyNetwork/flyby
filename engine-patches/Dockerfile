# Builds Thruput's engine with the patches beside this file, which are for how a Flyby session uses it. From the root folder:
#   docker build --platform linux/amd64 --output type=local,dest=.engine engine-patches
# For Linux on ARM it's linux/arm64. engine-patches/mac.sh is for a Mac.
# With --build-arg JOBS=1 it took 50 minutes on 4 threads, 3.7 GB of memory and 7.1 GB of disk (evidence/engine-build.txt). More jobs need more memory.
FROM ubuntu:26.04 AS tools
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates wget curl build-essential cmake make ninja-build ccache flex bison git \
 gcc-15 g++-15 pkg-config python3 python3-yaml wabt binaryen gdb jq strace libjemalloc-dev libssl-dev libjitterentropy3-dev lz4 liblz4-dev \
 libsnappy-dev zlib1g-dev libbz2-dev libzstd-dev linux-tools-generic util-linux rsync && rm -rf /var/lib/apt/lists/*
ENV RUSTUP_HOME=/usr/local/rustup CARGO_HOME=/usr/local/cargo PATH=/usr/local/cargo/bin:$PATH
RUN wget -qO- https://sh.rustup.rs | sh -s -- -y --default-toolchain 1.93.0 --profile minimal \
 && rustup toolchain install 1.96.0 --profile minimal \
 && rustup component add rustfmt --toolchain 1.96.0 && rustup component add rustfmt --toolchain 1.93.0 \
 && rustup target add riscv32im-unknown-none-elf --toolchain 1.96.0 \
 && rustup toolchain install nightly-2026-05-01 --profile minimal \
 && rustup component add rust-src rustfmt --toolchain nightly-2026-05-01 \
 && cargo install --locked --version 0.29.2 cbindgen \
 && cargo +1.96.0 install --locked thruput@0.48.0 && cargo +1.96.0 install --locked thruput-rv32-lower@0.48.0
WORKDIR /src

FROM tools AS engine
ARG JOBS=2
ARG TARGETARCH
RUN git clone -q https://github.com/thruputchain/hogd.git . && git checkout -q 3796a3ebbcb86a5f5b80572c824c098e726730f8 \
 && git submodule update -q --init --recursive
COPY hogd /patches
RUN for p in /patches/*.patch; do git apply "$p" || exit 1; done
RUN printf "GCC_CC=gcc-15\nGCC_CXX=g++-15\n" > scripts/conf.sh && chmod u+x scripts/conf.sh \
 && ./scripts/fetch.sh \
 && case "$TARGETARCH" in arm64) cpu=armv8.2-a rust=neoverse-n1 ;; *) cpu=x86-64-v2 rust=x86-64-v2 ;; esac \
 && HOGD_DISTRIBUTION_VERSION=0.1.38-rc.2 ./scripts/build.sh -d /build -t Release -c gcc -j "$JOBS" -x -DHOGD_USE_SCCACHE=OFF -x -DBUILD_BENCHMARKS=OFF \
  -x -DBUILD_ARCHITECTURE=$cpu -x -DRUST_BUILD_CPU=$rust -x -DHOGD_STATIC_DEPS=ON hog-devnode \
 && mkdir -p /out/contracts && strip -o /out/hog-devnode /build/hogd/devnode/hog-devnode && cp /build/built_contracts/genesis_root.rv32a /out/contracts/

FROM tools AS cli
ARG JOBS=2
RUN git clone -q https://github.com/thruputchain/thruput-tools.git . && git checkout -q e68283dff4477fbf957bb54db32da18a26c68f97 \
 && git submodule update -q --init --recursive
COPY thruput /patches
RUN for p in /patches/*.patch; do git apply "$p" || exit 1; done
RUN GROUNDHOG_SOURCE_COMMIT=e68283dff4477fbf957bb54db32da18a26c68f97 cargo build --locked --release -j "$JOBS" -p thruput \
 && mkdir /out && strip -o /out/thruput target/release/thruput

FROM scratch
COPY --from=engine /out /
COPY --from=cli /out /
