UNAME_S := $(shell uname -s)
ifeq ($(UNAME_S),Darwin)
  ifeq ($(DEVELOPER_DIR),)
    ifneq ($(wildcard /Library/Developer/CommandLineTools),)
      export DEVELOPER_DIR := /Library/Developer/CommandLineTools
    endif
  endif
endif

ifeq ($(CARGO_TARGET_DIR),)
  ifneq ($(wildcard .cargo-target-dir),)
    export CARGO_TARGET_DIR := $(strip $(shell head -n 1 .cargo-target-dir))
  endif
endif

.PHONY: fmt clippy test test-server test-server-socket bench-ai check-boundaries check-web-safeguards check-glossary check check-sandbox ts-bindings install-hooks web-install web-typecheck web-test web-build web-dist build-icons dist-mac

fmt:
	cargo fmt --all -- --check

clippy: web-dist
	cargo clippy --workspace --all-targets -- -D warnings

test: web-dist
	cargo test --workspace

test-server: web-dist
	cargo test -p mahjong-server

test-server-socket:
	@test -f web/dist/index.html || { echo "ERROR: web/dist/index.html missing; run './scripts/check.sh --sandbox' or 'make web-build' first." >&2; exit 1; }
	@set --; \
	for f in crates/mahjong-server/tests/*.rs; do \
		base="$$(basename "$$f" .rs)"; \
		case "$$base" in \
			lan_discovery|ts_contract_drift|*_virtual_clock|*_offline) ;; \
			*) set -- "$$@" --test "$$base" ;; \
		esac; \
	done; \
	cargo test -p mahjong-server "$$@"

bench-ai:
	cargo run --release -p mahjong-ai --bin bench-ai -- gate

check-boundaries:
	./scripts/check-core-boundaries.sh

check-web-safeguards:
	./scripts/check-web-safeguards.sh

check-glossary:
	./scripts/check-glossary.sh

check:
	./scripts/check.sh

check-sandbox:
	./scripts/check.sh --sandbox

ts-bindings:
	UPDATE_TS_BINDINGS=1 cargo test -p mahjong-server --test ts_contract_drift

install-hooks:
	git config core.hooksPath .githooks

web-install:
	npm ci --prefix web

web-typecheck:
	npm --prefix web run typecheck

web-test:
	npm --prefix web test

web-build:
	npm --prefix web run build

web-dist:
	@if [ -d web/node_modules ]; then \
		npm --prefix web run build; \
	elif [ -f web/dist/index.html ]; then \
		echo "Reusing hydrated web/dist (web/node_modules absent)"; \
	else \
		echo "ERROR: web/dist not found (required by rust-embed in mahjong-server). Run 'make web-install && make web-build' or copy web/dist from the main worktree." >&2; \
		exit 1; \
	fi

build-icons:
	./scripts/build-app-icons.sh

dist-mac: web-build
	cargo build --release -p mahjong-server
	cargo test -p mahjong-server --lib static_assets::tests
	cargo test -p mahjong-server --test lifecycle_and_embed default_server_serves_embedded_assets_with_cache_headers_and_guards
	@test -x target/release/mahjong-server
	@echo "Embedded web/dist size: $$(du -sh web/dist | awk '{print $$1}')"
	@echo "Single binary size: $$(ls -lh target/release/mahjong-server | awk '{print $$5, $$9}')"
