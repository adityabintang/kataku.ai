FROM node:24.22.1-bookworm-slim@sha256:be8204d4bd327363357f532187b752ff62759c31bedf98e9e18fc08c9cbd605c
WORKDIR /opt/kataku-browser
RUN apt-get update && apt-get install -y --no-install-recommends gcc libc6-dev && rm -rf /var/lib/apt/lists/*
RUN npm install --ignore-scripts --save-exact playwright-core@1.66.1 ws@8.23.4 && npx playwright-core install --with-deps chromium
RUN cp -a /root/.cache/ms-playwright /opt/ms-playwright && chmod -R a+rX /opt/ms-playwright && find /opt/ms-playwright -name chrome_sandbox -exec chown root:root {} \; -exec chmod 4755 {} \;
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright
USER node
