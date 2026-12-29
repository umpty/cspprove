BROWSERS ?= $(if $(CI),chromium firefox webkit,chromium)

.PHONY: browsers

test: browsers

browsers:
	node node_modules/playwright-core/cli.js install --only-shell $(if $(CI),--with-deps) $(BROWSERS)

.PHONY: prove

prove:
	bash prove/run.sh
