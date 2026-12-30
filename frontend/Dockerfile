FROM docker.arvancloud.ir/node:20-alpine

RUN apk add --no-cache openssl

WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm install
COPY . .

RUN chmod +x /app/scripts/generate-dev-certs.sh /app/docker-entrypoint.sh

EXPOSE 5173

ENTRYPOINT ["/app/docker-entrypoint.sh"]
CMD ["npm", "run", "dev", "--", "--host", "0.0.0.0"]
