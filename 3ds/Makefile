DEVKITPRO ?= /opt/devkitpro
DEVKITARM ?= $(DEVKITPRO)/devkitARM
export PATH := $(DEVKITARM)/bin:$(DEVKITPRO)/tools/bin:$(PATH)

ARM_CXX := $(DEVKITARM)/bin/arm-none-eabi-g++
ARM_FLAGS := -march=armv6k -mtune=mpcore -mfloat-abi=hard -mtp=soft -mword-relocations -Wno-psabi
CXXFLAGS := -std=c++17 -O2 -Wall -Wextra -Wpedantic -ffunction-sections -fdata-sections
HEADERS := $(wildcard core/*.hpp) core/ops.def
APP := build/RagingLoopSample
FULL_APP := build/RagingLoopFull
SD := local/sdmc/3ds/RagingLoopSample
MOVIE_PROFILE ?= small
MOVIE_SOURCE ?= ../web/assets_extracted/streaming/Movies
UI_TITLE_SHEET ?= ../web/assets_extracted/streaming/ui/n_back02.png
BANNERTOOL ?= bannertool
MAKEROM ?= makerom
FULL_CIA := local/full/RagingLoopFull.cia
STANDALONE_CIA := local/full/RagingLoopFull-Standalone.cia
ARM_CORE = $(patsubst core/%.cpp,build/%.arm.o,$(wildcard core/*.cpp))

.PHONY: all desktop core-ts record data test test-full package package-full full-audio full-graphics full-font full-movies cia cia-standalone movie-checkpoint movie-test clean
all: $(APP).3dsx

build:
	mkdir -p $@

build/%.arm.o: core/%.cpp $(HEADERS) | build
	$(ARM_CXX) $(CXXFLAGS) $(ARM_FLAGS) -Icore -c $< -o $@

build/main.arm.o: 3ds/main.cpp $(wildcard 3ds/*.hpp) $(HEADERS) | build
	$(ARM_CXX) $(CXXFLAGS) $(ARM_FLAGS) -D__3DS__ -Icore -isystem $(DEVKITPRO)/libctru/include -c $< -o $@

build/main-full.arm.o: 3ds/main.cpp $(wildcard 3ds/*.hpp) $(HEADERS) | build
	$(ARM_CXX) $(CXXFLAGS) $(ARM_FLAGS) -D__3DS__ -DRL_FULL_MEDIA -Icore -isystem $(DEVKITPRO)/libctru/include -c $< -o $@

$(APP).elf: build/main.arm.o $(ARM_CORE)
$(FULL_APP).elf: build/main-full.arm.o $(ARM_CORE)
$(APP).elf $(FULL_APP).elf:
	$(ARM_CXX) $(ARM_FLAGS) -specs=3dsx.specs -Wl,--gc-sections,-Map,$(@:.elf=.map) $^ -L$(DEVKITPRO)/libctru/lib -lcitro2d -lcitro3d -lctru -lm -o $@

$(APP).smdh: Makefile | build
	smdhtool --create "Raging Loop Sample" "Native scenario runner" "RagingLoopRev" $(DEVKITPRO)/libctru/default_icon.png $@

$(APP).3dsx: $(APP).elf $(APP).smdh
	3dsxtool $< $@ --smdh=$(APP).smdh

build/cia-icon.png build/cia-banner.png build/cia-banner.wav: tools/cia-assets.py | build
	python3 tools/cia-assets.py --ui-sheet "$(UI_TITLE_SHEET)" --audio-dir local/full/audio --out-dir build

$(FULL_APP).smdh: Makefile build/cia-icon.png | build
	@if command -v "$(BANNERTOOL)" >/dev/null; then \
		"$(BANNERTOOL)" makesmdh -s "人狼村之谜" -l "人狼村之谜 Raging Loop" -p "RagingLoopRev" -i build/cia-icon.png -o $@; \
	else \
		smdhtool --create "人狼村之谜" "Raging Loop (3DS)" "RagingLoopRev" build/cia-icon.png $@; \
	fi

$(FULL_APP).3dsx: $(FULL_APP).elf $(FULL_APP).smdh
	3dsxtool $< $@ --smdh=$(FULL_APP).smdh

$(FULL_APP).bnr: build/cia-banner.png build/cia-banner.wav | build
	@command -v "$(BANNERTOOL)" >/dev/null || { printf '未找到 %s，请先安装 bannertool（如 yay -S bannertool-git）。\n' "$(BANNERTOOL)" >&2; exit 1; }
	"$(BANNERTOOL)" makebanner -i build/cia-banner.png -a build/cia-banner.wav -o $@

$(FULL_CIA): $(FULL_APP).elf $(FULL_APP).smdh $(FULL_APP).bnr cia.rsf
	@command -v "$(MAKEROM)" >/dev/null || { printf '未找到 %s，请先安装 makerom（如 yay -S makerom-git）。\n' "$(MAKEROM)" >&2; exit 1; }
	@mkdir -p $(dir $@)
	"$(MAKEROM)" -f cia -o $@ -rsf cia.rsf -target t -exefslogo -elf $(FULL_APP).elf -icon $(FULL_APP).smdh -banner $(FULL_APP).bnr

$(STANDALONE_CIA): $(FULL_APP).elf $(FULL_APP).smdh $(FULL_APP).bnr cia.rsf tools/cia-assets.py
	@test -f local/full/sdmc/3ds/RagingLoopFull/data/content.id || { printf '未找到已展开的全量资源目录 local/full/sdmc/3ds/RagingLoopFull/data。\n' >&2; exit 1; }
	@command -v "$(MAKEROM)" >/dev/null || { printf '未找到 %s，请先安装 makerom（如 yay -S makerom-git）。\n' "$(MAKEROM)" >&2; exit 1; }
	@mkdir -p $(dir $@)
	python3 tools/cia-assets.py --romfs-rsf cia.rsf local/full/sdmc/3ds/RagingLoopFull/data build/cia-standalone.rsf
	"$(MAKEROM)" -f cia -o $@ -rsf build/cia-standalone.rsf -target t -exefslogo -elf $(FULL_APP).elf -icon $(FULL_APP).smdh -banner $(FULL_APP).bnr

cia: $(FULL_CIA)
cia-standalone: $(STANDALONE_CIA)

desktop: build/replay
build/replay: desktop/replay.cpp $(wildcard core/*.cpp) $(HEADERS) | build
	$(CXX) $(CXXFLAGS) -Icore $(filter %.cpp,$^) -o $@

build/encode-audio: tools/encode-audio.cpp core/ima.hpp | build
	$(CXX) $(CXXFLAGS) -Icore $< $$(pkg-config --cflags --libs vorbisfile libavcodec libavutil libswresample) -o $@

core-ts:
	pnpm -C ../web --filter @ragingloop/core build

record: core-ts
	node tools/record.mjs

data: record
	node tools/export.mjs

test: data desktop
	build/replay local/chapters local/trace.tsv local/checkpoint local/desktop-save
	node tools/record.mjs --verify

test-full: core-ts desktop
	node tools/export.mjs --full
	node tools/record-full.mjs
	build/replay local/full/chapters local/full/trace.tsv --full local/full/desktop-save
	node tools/record-full.mjs --verify

package: all test
	DEVKITPRO=$(DEVKITPRO) node tools/media.mjs
	install -Dm644 $(APP).3dsx $(SD)/RagingLoopSample.3dsx
	cd local/sdmc && zip -q -r ../RagingLoopSample-SD.new.zip 3ds/RagingLoopSample/data 3ds/RagingLoopSample/RagingLoopSample.3dsx
	mv local/RagingLoopSample-SD.new.zip local/RagingLoopSample-SD.zip

full-audio: build/encode-audio core-ts
	node tools/full-audio.mjs

full-graphics: core-ts
	DEVKITPRO=$(DEVKITPRO) node tools/full-graphics.mjs

full-font: core-ts
	DEVKITPRO=$(DEVKITPRO) node tools/full-graphics.mjs --font-only

full-movies:
	python3 tools/movie-clips.py "$(MOVIE_SOURCE)" local/full/movies --profile "$(MOVIE_PROFILE)" --full

package-full: $(FULL_APP).3dsx test-full test full-audio full-graphics full-movies
	build/replay local/full/chapters local/trace.tsv local/full/checkpoint local/full/desktop-save
	node tools/package-full.mjs

movie-checkpoint: core-ts desktop
	node tools/record-movies.mjs
	build/replay local/full/chapters local/movies/trace.tsv local/movies/checkpoint local/movies/scratch

movie-test: $(FULL_APP).3dsx movie-checkpoint
	python3 tools/movie-clips.py "$(MOVIE_SOURCE)" "local/movies/$(MOVIE_PROFILE)" --profile "$(MOVIE_PROFILE)"
	@set -eu; \
		source=local/full/sdmc/3ds/RagingLoopFull/data; \
		test -f "$$source/content.id"; \
		cmp "$$source/content.id" local/full/chapters/content.id; \
		dest=$$(mktemp -d "local/movies/$(MOVIE_PROFILE)-azahar-XXXXXX"); \
		app="$$dest/azahar-emu/sdmc/3ds/RagingLoopFull"; \
		mkdir -p "$$app/data"; \
		cp -al "$$source/." "$$app/data"; \
		rm -r "$$app/data/checkpoint"; \
		cp -r local/movies/checkpoint "$$app/data/checkpoint"; \
		mkdir "$$app/data/movies"; \
		cp "local/movies/$(MOVIE_PROFILE)/"*.rlm "$$app/data/movies/"; \
		cp $(FULL_APP).3dsx "$$app/"; \
		: > "$$app/boot-checkpoint"; \
		truncate -s 4096 "$$app/../dspfirm.cdc"; \
		printf 'APPIMAGE_EXTRACT_AND_RUN=1 XDG_DATA_HOME="%s" azahar "%s"\n' \
			"$$(realpath "$$dest")" "$$(realpath "$$app/RagingLoopFull.3dsx")"

clean:
	rm -rf build
