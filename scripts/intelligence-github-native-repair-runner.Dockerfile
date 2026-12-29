FROM docker.io/library/node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a
RUN apk add --no-cache git python3 ruby
RUN npm install --prefix /opt/mehran-tools --no-save --ignore-scripts --no-audit --no-fund typescript@5.9.3
