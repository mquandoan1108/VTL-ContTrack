FROM node:22-slim

WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm install --omit=dev --legacy-peer-deps

COPY tsconfig.json server.ts ./
COPY server ./server
COPY src/types ./src/types
COPY src/data ./src/data
COPY src/utils ./src/utils

ENV NODE_ENV=production
ENV PORT=3000

EXPOSE 3000

CMD ["npm", "start"]
