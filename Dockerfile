# circle - HTTP + WebSocket server, no build step, five dependencies (ws, @noble/post-quantum, bootstrap's stylesheet, overlayscrollbars, the Manrope font).
FROM node:24-alpine

ENV NODE_ENV=production
WORKDIR /app

# Manifests first: this keeps the npm layer cached as long as the
# dependencies do not change.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY shared ./shared
COPY server ./server
COPY client ./client
COPY test ./test

# Managing accounts from outside: docker exec circle users add oma
RUN printf '#!/bin/sh\nCIRCLE_CMD="${CIRCLE_CMD:-docker exec circle users}" exec node /app/server/users.js "$@"\n' > /usr/local/bin/users && chmod 755 /usr/local/bin/users

# Accounts, chats and messages live outside the image so a new image does
# not take them along. The directory belongs to the node user - otherwise
# "docker exec circle users add ..." could not write to it.
ENV CIRCLE_USERS_FILE=/data/users.json
RUN mkdir -p /data && chown node:node /data
VOLUME /data

USER node
# The messenger.
EXPOSE 8090

CMD ["node", "server/index.js"]
