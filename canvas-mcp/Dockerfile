FROM node:22-alpine
WORKDIR /app
COPY package.json server.mjs ./
ENV PORT=3213
EXPOSE 3213
CMD ["node", "server.mjs"]
