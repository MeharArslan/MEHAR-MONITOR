FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY migrations ./migrations
COPY web ./web
USER node
EXPOSE 8095
CMD ["node", "src/index.js"]
