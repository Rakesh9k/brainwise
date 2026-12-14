FROM mcr.microsoft.com/playwright:v1.51.0-noble

WORKDIR /app

COPY package.json ./
RUN npm install --omit=dev

COPY index.ts ./
RUN npm install --no-save typescript @types/express @types/node \
  && npx tsc index.ts --outDir dist --strict --module nodenext --moduleResolution nodenext --target es2022 --esModuleInterop \
  && rm -rf node_modules/@types

ENV NODE_ENV=production
ENV PORT=8080

EXPOSE 8080

CMD ["node", "dist/index.js"]
