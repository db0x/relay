# circle - the messenger behind Relay: HTTP + WebSocket server, no build step, five dependencies (ws, @noble/post-quantum, bootstrap's stylesheet, overlayscrollbars, the Manrope font).
FROM node:25-alpine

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

# Keys, chats and messages live outside the image so a new image does not
# take them along. Behind Relay it is STATE_DIR/circle, which Relay's backend
# prepares for the node user (uid 1000).
ENV CIRCLE_USERS_FILE=/data/users.json
RUN mkdir -p /data && chown node:node /data
VOLUME /data

USER node
# The messenger.
EXPOSE 8090 8091

CMD ["node", "server/index.js"]
