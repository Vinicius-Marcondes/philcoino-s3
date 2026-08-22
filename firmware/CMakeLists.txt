cmake_minimum_required(VERSION 3.16)

include($ENV{IDF_PATH}/tools/cmake/project.cmake)

project(philcoino)

# Web UI -> the `web` SPIFFS partition. Source is firmware/web/, produced by
# scripts/build-web.sh from the SAME app/src that builds the native app.
#
# FLASH_IN_PROJECT so `idf.py flash` writes the image with everything else —
# there is no separate step to forget. Note that if the `web` partition were
# missing from partitions.csv this call would be SILENTLY SKIPPED, so the two
# belong together.
#
# On a fresh clone firmware/web/ holds only .gitkeep, and the resulting image
# has no index.html — web_ui.c answers 503 with a message pointing at
# scripts/build-web.sh. The firmware still builds and the API still works.
spiffs_create_partition_image(web web FLASH_IN_PROJECT)
