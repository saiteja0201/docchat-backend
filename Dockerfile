FROM node:22-slim
WORKDIR /app
COPY package.json tsconfig.json tsconfig.build.json ./
RUN npm install
COPY config ./config
COPY src ./src
COPY migrations ./migrations
RUN npm run build
EXPOSE 4000
CMD ["node", "build/src/app.js"]
