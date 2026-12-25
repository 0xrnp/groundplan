GOVULNCHECK ?= golang.org/x/vuln/cmd/govulncheck@v1.9.0
VERSION ?= $(shell git describe --tags --always --dirty 2>/dev/null || echo dev)

.PHONY: build web test e2e vuln check

build: web ## Build ./groundplan with the web app inside
	go build -ldflags "-X main.version=$(VERSION)" -o groundplan ./cmd/groundplan

web: ## Build the web app into the Go package that serves it
	cd web && pnpm install --frozen-lockfile && node licences.mjs && pnpm build

test: ## Unit tests. Set GROUNDPLAN_TEST_DSNS to also compare with real databases
	go test ./...

e2e: web ## Browser tests of the built app. Once before: cd web && pnpm exec playwright install chromium webkit
	cd web && pnpm e2e

vuln: ## Known vulnerabilities in the code and the dependencies it calls. Needs the network
	go run $(GOVULNCHECK) ./...

check: test ## Everything a change should pass
	test -z "$$(gofmt -l cmd internal)"
	go vet ./...
	cd web && pnpm typecheck
