FROM node:24.22.1-bookworm-slim@sha256:be8204d4bd327363357f532187b752ff62759c31bedf98e9e18fc08c9cbd605c
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl fonts-liberation gcc libc6-dev && rm -rf /var/lib/apt/lists/*
WORKDIR /opt/kataku-browser
RUN npm install --ignore-scripts --save-exact playwright-core@1.66.1 ws@8.23.4
RUN curl -fL --connect-timeout 15 --max-time 90 https://github.com/context-dot-dev/blood-browser/releases/download/v0.1.13/blood-browser-linux-x64.gz -o /tmp/blood.gz && echo "9ea35971e51934b295c6e6e6606f6ca60de7f0338057a55712b70b9045dd4727  /tmp/blood.gz" | sha256sum -c - && gzip -dc /tmp/blood.gz > /usr/local/bin/blood-browser && chmod 755 /usr/local/bin/blood-browser && rm /tmp/blood.gz
ENV BLOOD_BROWSER_NO_UPDATE_NOTIFIER=1
USER node
