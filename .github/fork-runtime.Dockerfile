FROM ubuntu:24.04
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates git openssh-client \
    && rm -rf /var/lib/apt/lists/*
COPY runtime/ /opt/t3/
USER ubuntu
WORKDIR /home/ubuntu
ENTRYPOINT ["/opt/t3/t3"]
CMD ["serve", "--host", "0.0.0.0", "--port", "3773"]
