FROM node:26-alpine
WORKDIR /app
COPY server.mjs page.html client.js style.css ./
USER 10001:10001
EXPOSE 8080
ENTRYPOINT ["node","/app/server.mjs"]
