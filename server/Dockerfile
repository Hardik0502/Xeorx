FROM node:22-bookworm-slim

# Install LibreOffice Writer/Impress/Calc for accurate DOCX/DOC/PPTX/XLSX conversion & page counting
RUN apt-get update && apt-get install -y --no-install-recommends \
    libreoffice-writer \
    libreoffice-impress \
    libreoffice-calc \
    fonts-liberation \
    fonts-dejavu-core \
    ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

COPY . .

RUN mkdir -p /app/uploads

ENV NODE_ENV=production
ENV PORT=5000
ENV SHOP_TIMEZONE=Asia/Kolkata

EXPOSE 5000

CMD ["node", "server.js"]
