.PHONY: build web test e2e check

build: web ## Build ./groundplan with the web app inside
	go build -o groundplan ./cmd/groundplan

web: ## Build the web app into the Go package that serves it
	cd web && pnpm install --frozen-lockfile && pnpm build
	touch internal/site/dist/.gitkeep

test: ## Unit tests. Set GROUNDPLAN_TEST_DSNS to also measure accuracy on real databases
	go test ./...

e2e: web ## Browser tests of the built app. Once before: cd web && pnpm exec playwright install chromium webkit
	cd web && pnpm e2e

check: test ## Everything a change should pass
	test -z "$$(gofmt -l cmd internal)"
	go vet ./...
	cd web && pnpm typecheck
