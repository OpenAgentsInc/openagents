FROM node:22-alpine
WORKDIR /app
COPY profiles.ts hunter.ts ./
ENTRYPOINT ["node", "--experimental-strip-types", "/app/hunter.ts"]
