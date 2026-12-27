# Build from the repository root: docker build -f services/grpc-runner/Dockerfile .
FROM golang:1.27-alpine AS build
WORKDIR /src
COPY services/grpc-runner/go.mod services/grpc-runner/go.sum ./
RUN go mod download
COPY services/grpc-runner/*.go ./
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /grpc-runner .

FROM scratch
# To check the certificates of the servers that people call.
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/
COPY --from=build /grpc-runner /grpc-runner
USER 1000
EXPOSE 4002
ENTRYPOINT ["/grpc-runner"]
