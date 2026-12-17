.PHONY: web-build build test dev-go dev-web

VERSION ?= $(shell git describe --tags --always 2>/dev/null || echo dev)

web-build:
	cd web && pnpm install && pnpm build

build: web-build
	CGO_ENABLED=0 go build -trimpath -ldflags="-s -w -X github.com/eallion/ProxiHub/internal/server.Version=$(VERSION)" -o bin/proxihub ./cmd/proxihub

test:
	go test -v ./...

dev-go:
	go run ./cmd/proxihub -config config.yaml

dev-web:
	cd web && pnpm dev
