FROM ubuntu:24.04

# The differential file is a public test string, deliberately readable under DAC.
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      bash ca-certificates coreutils curl findutils gzip openssh-client procps python3 tar util-linux \
    && rm -rf /var/lib/apt/lists/* \
    && test "$(id -u ubuntu):$(id -g ubuntu)" = 1000:1000 \
    && install -d -m 0755 /oaa-restricted \
    && printf 'oaa-public-test-marker-v1\n' > /oaa-restricted/probe.txt \
    && chmod 0444 /oaa-restricted/probe.txt \
    && install -d -o 1000 -g 1000 /sandbox /sandbox/work /sandbox/agent
WORKDIR /sandbox
USER 1000:1000
ENV HOME=/home/ubuntu
CMD ["/usr/bin/sleep", "infinity"]

# The office disk is mounted at /office for every job. It holds every desk and is
# writable, so only the OpenShell policy tells people apart.
USER 0:0
RUN install -d -m 0777 /office
USER 1000:1000
WORKDIR /sandbox
