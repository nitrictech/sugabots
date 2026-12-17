FROM debian:bookworm-slim
WORKDIR /app
RUN mkdir /data && chown 65532:65532 /data
COPY node_modules/@cloudflare/workerd-linux-64/bin/workerd /usr/local/bin/workerd
COPY config.capnp .
COPY dist/worker.js dist/
USER 65532:65532
EXPOSE 8080
ENTRYPOINT ["workerd", "serve", "config.capnp"]
