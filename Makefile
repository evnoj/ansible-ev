# Emulator test harness artifacts (see tests/README.md). The firmware itself is
# built in src/ (cd src && make).
#
# The harness runs built files and never builds them; these targets make what
# it needs, in $(HARNESS_ARTIFACTS):
#   harness-native            ansible.native, this firmware compiled for Linux
#                             against the harness's mock hardware (rules in
#                             harness/harness.mk)
#   harness-elf               ansible.elf, the real firmware, built by the AVR32
#                             toolchain container exactly as for flashing
#   harness-teletype-native,  the same two for the teletype submodule, which the
#   harness-teletype-elf      rack tests run alongside ansible
# All are incremental. Normally run through mise (mise run test).

# the docker-compatible CLI to run containers with; set yours in mise.local.toml
CONTAINER_TOOL ?= docker
HARNESS_ARTIFACTS ?= build/harness
HARNESS_MODULE ?= ansible
HARNESS_VERSION ?= $(shell git describe --always --dirty 2>/dev/null)
# the AVR32 cross toolchain
FIRMWARE_IMAGE ?= docker.io/dewb/monome-build

-include harness/harness.mk

# src/config.mk derives the version from ../.git/HEAD and ../.git/index, and
# runs git. In a plain checkout mounting it at /target is enough. In a linked
# worktree, .git is a file pointing at a git directory elsewhere: there the
# checkout and that git directory are mounted at their own paths so git still
# works in the container, and --old-file lets make accept the two missing
# prerequisites. The stale version file is removed because --old-file would
# keep it.
GIT_COMMON := $(shell git rev-parse --path-format=absolute --git-common-dir 2>/dev/null)
ifeq ($(GIT_COMMON),$(CURDIR)/.git)
FIRMWARE_MOUNT := -v "$(CURDIR)":/target
FIRMWARE_MAKE := make
else
FIRMWARE_MOUNT := -v "$(CURDIR)":"$(CURDIR)" -v "$(GIT_COMMON)":"$(GIT_COMMON)" -w "$(CURDIR)"
FIRMWARE_MAKE := rm -f gitversion.c; make -o ../.git/HEAD -o ../.git/index
endif

harness-elf: $(HARNESS_IMAGE_FILE)
	@mkdir -p $(HARNESS_ARTIFACTS)
	$(CONTAINER_TOOL) run --rm $(FIRMWARE_MOUNT) $(FIRMWARE_IMAGE) "cd src; $(FIRMWARE_MAKE)"
	@cmp -s src/ansible.elf $(HARNESS_ARTIFACTS)/ansible.elf || cp src/ansible.elf $(HARNESS_ARTIFACTS)/ansible.elf

# teletype, for the rack tests. Its native binary is built with this repo's
# harness so that it matches the daemon that runs it; its ELF doesn't depend
# on the harness, so teletype's own makefile builds it.
harness-teletype-native:
	@$(MAKE) --no-print-directory harness-native HARNESS_SRC=teletype HARNESS_MODULE=teletype \
		HARNESS_VERSION="$$(git -C teletype describe --always --dirty --exclude '*' | tr '[a-z]' '[A-Z]')"

harness-teletype-elf:
	@$(MAKE) --no-print-directory -C teletype harness-elf CONTAINER_TOOL="$(CONTAINER_TOOL)" \
		FIRMWARE_IMAGE="$(FIRMWARE_IMAGE)" HARNESS_ARTIFACTS="$(abspath $(HARNESS_ARTIFACTS))"

.PHONY: harness-elf harness-teletype-native harness-teletype-elf
