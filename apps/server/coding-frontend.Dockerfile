FROM node:22-bookworm-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl python3 \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /opt/kataku-frontend
RUN npm install --no-audit --no-fund \
    vite@7.1.2 typescript@5.9.2 \
    react@19.1.1 react-dom@19.1.1 @types/react@19.1.12 @types/react-dom@19.1.9 @vitejs/plugin-react@5.0.2 \
    vue@3.5.21 @vitejs/plugin-vue@6.0.1 \
    svelte@5.38.7 @sveltejs/vite-plugin-svelte@6.1.3 \
    tailwindcss@4.1.13 @tailwindcss/vite@4.1.13
