# Philcoino-S3 — a thin shim over ./pc, so `make deploy` and shell tab
# completion work. All the logic lives in ./pc; see `./pc help`.
#
# Pass a port with:  make flash PORT=/dev/cu.usbmodem1101
# Pass a host with:  make ota HOST=192.168.1.50

PC   := ./pc
PORT ?=
HOST ?=
ARGS := $(if $(PORT),--port $(PORT),)$(if $(HOST), --host $(HOST),)

.DEFAULT_GOAL := help
.PHONY: help deploy run web firmware build flash flash-web flash-app ota ota-web ota-app monitor dev ios test check smoke size menuconfig erase-web clean

## list every command
help:
	@$(PC) help $(ARGS)

## compile web + firmware, then flash both
deploy:
	@$(PC) deploy $(ARGS)

## deploy, then attach the serial monitor
run:
	@$(PC) deploy --monitor $(ARGS)

## export the web UI into firmware/web/
web:
	@$(PC) web $(ARGS)

## idf.py build (packs firmware/web/ as-is)
firmware:
	@$(PC) firmware $(ARGS)

## compile both, no flashing
build:
	@$(PC) build $(ARGS)

## flash bootloader + table + app + web
flash:
	@$(PC) flash $(ARGS)

## flash only the web partition (~10s)
flash-web:
	@$(PC) flash --web-only $(ARGS)

## flash only the app partition
flash-app:
	@$(PC) flash --app-only $(ARGS)

## build and push over Wi-Fi — app slot, plus the web UI if it changed
ota:
	@$(PC) ota $(ARGS)

## push only the web UI over Wi-Fi (no firmware write, no reboot)
ota-web:
	@$(PC) ota --web-only $(ARGS)

## push only the firmware over Wi-Fi (skips the Expo export)
ota-app:
	@$(PC) ota --app-only $(ARGS)

## serial monitor
monitor:
	@$(PC) monitor $(ARGS)

## expo dev server for the web UI, no flashing
dev:
	@$(PC) dev $(ARGS)

## expo run:ios --device
ios:
	@$(PC) ios $(ARGS)

## host tests
test:
	@$(PC) test $(ARGS)

## app typecheck under strict
check:
	@$(PC) check $(ARGS)

## smoke test against a live machine
smoke:
	@$(PC) smoke $(ARGS)

## sizes against their partitions
size:
	@$(PC) size $(ARGS)

## idf.py menuconfig
menuconfig:
	@$(PC) menuconfig $(ARGS)

## erase the web partition
erase-web:
	@$(PC) erase-web $(ARGS)

## fullclean + drop build dirs
clean:
	@$(PC) clean $(ARGS)
