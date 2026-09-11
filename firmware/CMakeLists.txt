cmake_minimum_required(VERSION 3.16)

include($ENV{IDF_PATH}/tools/cmake/project.cmake)

# The version, from the environment when `pc` set it, else firmware/version.txt.
#
# This is NOT the redundant belt-and-braces it looks like. The precedence list in
# ESP-IDF's own docs — environment variable first, then version.txt — describes
# tools/cmakev2/project.cmake. Line 3 above includes tools/cmake/project.cmake,
# the one still in use, and that one tests `if(NOT DEFINED PROJECT_VER)` against
# the CMake variable only: it never reads the environment, so version.txt wins
# and an exported PROJECT_VER is silently ignored. Measured, not assumed — the
# first build with this in place stamped 1.0.0 instead of 1.0.0+<sha>.
#
# With the line below, `pc` supplies <version>+<sha>[-dirty] and a bare
# `idf.py build` still gets the plain number out of version.txt.
if(DEFINED ENV{PROJECT_VER})
    set(PROJECT_VER "$ENV{PROJECT_VER}")
endif()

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
