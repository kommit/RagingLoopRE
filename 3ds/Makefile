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
ARM_CORE = $(patsubst core/%.cpp,build/%.arm.o,$(wildcard core/*.cpp))

.PHONY: all desktop core-ts record data test test-full package package-full full-audio full-graphics clean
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

$(FULL_APP).smdh: Makefile | build
	smdhtool --create "Raging Loop Full" "Full-media test build" "RagingLoopRev" $(DEVKITPRO)/libctru/default_icon.png $@

$(FULL_APP).3dsx: $(FULL_APP).elf $(FULL_APP).smdh
	3dsxtool $< $@ --smdh=$(FULL_APP).smdh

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

package-full: $(FULL_APP).3dsx test-full test full-audio full-graphics
	build/replay local/full/chapters local/trace.tsv local/full/checkpoint local/full/desktop-save
	node tools/package-full.mjs

clean:
	rm -rf build
