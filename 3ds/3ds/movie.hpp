#pragma once
#include <3ds.h>
#include <citro2d.h>
#include <algorithm>
#include <array>
#include <cstdio>
#include <cstring>
#include <memory>
#include <ostream>
#include <string>
#include <vector>

class Movie {
    static constexpr int channel = 3;
    static constexpr uint32_t blockSamples = 4096;
    static constexpr uint32_t rate = 32000;
    static constexpr uint32_t sampleBytes = 4;
    static constexpr uint32_t headerBytes = 20;
    struct Buffer {
        ndspWaveBuf wave{};
        uint32_t start = 0;
    };
    struct Result {
        std::string name, reason;
        uint32_t drawn = 0, dropped = 0, underruns = 0, maxAge = 0, position = 0;
        bool dsp = false;
    };

    std::unique_ptr<FILE, decltype(&std::fclose)> file{nullptr, &std::fclose};
    C3D_Tex texture{};
    Tex3DS_SubTexture region{};
    std::vector<uint8_t> pixels;
    std::array<Buffer, 4> buffers{};
    int16_t* pcm = nullptr;
    uint32_t frameCount = 0, fps = 0, videoBytes = 0, audioOffset = 0;
    uint32_t totalSamples = 0, queued = 0, clock = 0, nextBuffer = 0;
    uint32_t current = 0, nextFrameOnDisk = 0;
    bool textured = false, sound = false, starved = false;
    u64 startTick = 0, pausedAt = 0, lastAudioTick = 0;
    Result result;
    std::vector<Result> results;

    static uint32_t powerOfTwo(uint32_t n) {
        uint32_t size = 8;
        while (size < n) size *= 2;
        return size;
    }
    bool read(uint32_t offset, void* data, size_t bytes) {
        return std::fseek(file.get(), offset, SEEK_SET) == 0 && std::fread(data, 1, bytes, file.get()) == bytes;
    }
    bool frame(uint32_t index) {
        if (index != nextFrameOnDisk &&
            std::fseek(file.get(), headerBytes + index * videoBytes, SEEK_SET) != 0) return false;
        if (std::fread(pixels.data(), 1, videoBytes, file.get()) != videoBytes) return false;
        nextFrameOnDisk = index + 1;
        C3D_FrameSync();
        const size_t band = region.width * 8 * 2;
        auto* dest = static_cast<uint8_t*>(texture.data);
        for (size_t i = 0; i < pixels.size() / band; ++i)
            std::memcpy(dest + i * texture.width * 8 * 2, pixels.data() + i * band, band);
        C3D_TexFlush(&texture);
        result.dropped += result.drawn ? index - current - 1 : 0;
        current = index;
        ++result.drawn;
        return true;
    }
    bool queueAudio() {
        while (queued < totalSamples) {
            auto& buffer = buffers[nextBuffer];
            if (buffer.wave.status != NDSP_WBUF_FREE && buffer.wave.status != NDSP_WBUF_DONE) break;
            const auto samples = std::min(blockSamples, totalSamples - queued);
            auto* data = pcm + nextBuffer * blockSamples * 2;
            const size_t bytes = samples * sampleBytes;
            if (!read(audioOffset + queued * sampleBytes, data, bytes)) return false;
            nextFrameOnDisk = frameCount;
            buffer.start = queued;
            buffer.wave.data_pcm16 = data;
            buffer.wave.nsamples = samples;
            DSP_FlushDataCache(data, bytes);
            ndspChnWaveBufAdd(channel, &buffer.wave);
            queued += samples;
            nextBuffer = (nextBuffer + 1) % buffers.size();
        }
        return true;
    }
    void sampleClock() {
        const auto sequence = ndspChnGetWaveBufSeq(channel);
        const auto position = ndspChnGetSamplePos(channel);
        const bool stable = sequence == ndspChnGetWaveBufSeq(channel);
        bool live = false;
        for (const auto& buffer : buffers) {
            const auto& wave = buffer.wave;
            live |= wave.status == NDSP_WBUF_PLAYING || wave.status == NDSP_WBUF_QUEUED;
            if (wave.status == NDSP_WBUF_DONE)
                clock = std::max(clock, buffer.start + wave.nsamples);
            else if (wave.status == NDSP_WBUF_PLAYING && stable && wave.sequence_id == sequence)
                clock = std::max(clock, buffer.start + std::min(position, wave.nsamples));
        }
        if (clock > 0 && !live && queued < totalSamples && !starved) ++result.underruns;
        starved = !live;
    }
    void close() {
        if (sound) {
            ndspChnWaveBufClear(channel);
            ndspChnSetPaused(channel, false);
        }
        if (pcm) linearFree(pcm);
        pcm = nullptr;
        if (textured) {
            C3D_FrameSync();
            C3D_TexDelete(&texture);
        }
        textured = sound = false;
        file.reset();
        std::vector<uint8_t>().swap(pixels);
    }
public:
    enum class Update { Playing, End, Error };
    ~Movie() { close(); }
    bool active() const { return file != nullptr; }

    bool open(const std::string& root, const std::string& name, bool dsp) {
        if (name != "OP" && name != "ED" && name != "LOOP") return false;
        file.reset(std::fopen((root + "/movies/" + name + ".rlm").c_str(), "rb"));
        if (!file) return false;
        result = {name, {}};
        result.dsp = dsp;
        uint32_t header[5]{};
        if (std::fread(header, 1, sizeof(header), file.get()) != sizeof(header) ||
            std::memcmp(header, "RLM1", 4) != 0) { finish("invalid"); return false; }
        const auto width = header[1], height = header[2];
        fps = header[3];
        frameCount = header[4];
        if (!((width == 256 && height == 144 && fps == 15) ||
              (width == 320 && height == 180 && fps == 20)) ||
            !frameCount || frameCount > 10 * 60 * fps) { finish("invalid"); return false; }

        videoBytes = width * ((height + 7) & ~7u) * 2;
        totalSamples = static_cast<uint64_t>(frameCount) * rate / fps;
        audioOffset = headerBytes + frameCount * videoBytes;
        if (std::fseek(file.get(), 0, SEEK_END) ||
            std::ftell(file.get()) != static_cast<long>(audioOffset + totalSamples * sampleBytes)) {
            finish("invalid");
            return false;
        }
        textured = C3D_TexInit(&texture, powerOfTwo(width), powerOfTwo(height), GPU_RGB565);
        if (!textured) { finish("error"); return false; }
        std::memset(texture.data, 0, texture.size);
        C3D_TexSetFilter(&texture, GPU_LINEAR, GPU_LINEAR);
        C3D_TexSetWrap(&texture, GPU_CLAMP_TO_EDGE, GPU_CLAMP_TO_EDGE);
        region = {static_cast<u16>(width), static_cast<u16>(height),
            0.f, 1.f, static_cast<float>(width) / texture.width, 1.f - static_cast<float>(height) / texture.height};
        pixels.resize(videoBytes);
        nextFrameOnDisk = frameCount;
        if (!frame(0)) { finish("error"); return false; }
        clock = queued = nextBuffer = 0;
        buffers = {};
        starved = false;
        pausedAt = 0;
        if (dsp) {
            pcm = static_cast<int16_t*>(linearAlloc(buffers.size() * blockSamples * sampleBytes));
            if (!pcm) { finish("error"); return false; }
            sound = true;
            ndspChnReset(channel);
            ndspChnSetFormat(channel, NDSP_FORMAT_STEREO_PCM16);
            ndspChnSetRate(channel, rate);
            ndspChnSetInterp(channel, NDSP_INTERP_LINEAR);
            float mix[12] = {0.75f, 0.75f};
            ndspChnSetMix(channel, mix);
            ndspChnSetPaused(channel, true);
            if (!queueAudio()) { finish("error"); return false; }
        }
        startTick = 0;
        return true;
    }

    void pause(bool paused) {
        if (!active()) return;
        const auto now = svcGetSystemTick();
        if (paused && !pausedAt) pausedAt = now;
        if (!paused && pausedAt) {
            if (startTick) startTick += now - pausedAt;
            lastAudioTick = now;
            pausedAt = 0;
        }
        if (sound) ndspChnSetPaused(channel, paused || !startTick);
    }
    Update tick(u64 now) {
        if (!startTick) {
            startTick = lastAudioTick = now;
            if (sound) ndspChnSetPaused(channel, false);
        }
        if (sound) {
            const auto previous = clock;
            sampleClock();
            if (clock != previous) lastAudioTick = now;
            if (!queueAudio() || now - lastAudioTick > 2ULL * SYSCLOCK_ARM11) return Update::Error;
        } else {
            clock = std::min<uint64_t>(totalSamples, (now - startTick) * rate / SYSCLOCK_ARM11);
        }
        result.position = clock;
        if (clock >= totalSamples) {
            result.dropped += frameCount - current - 1;
            return Update::End;
        }
        const auto target = static_cast<uint32_t>(static_cast<uint64_t>(clock) * fps / rate);
        if (target != current && !frame(target)) return Update::Error;
        result.maxAge = std::max(result.maxAge, clock - current * rate / fps);
        return Update::Playing;
    }
    void draw() {
        const auto scale = 400.f / region.width;
        C2D_DrawImageAt({&texture, &region}, 0, (240 - region.height * scale) / 2, 0.1f, nullptr, scale, scale);
    }
    void finish(const std::string& reason) {
        result.reason = reason;
        if (results.size() < 64) results.push_back(result);
        close();
    }
    void metrics(std::ostream& out) const {
        for (const auto& r : results)
            out << "movie\t" << r.name << '\t' << r.reason << '\t' << r.drawn << '\t' << r.dropped
                << '\t' << r.underruns << '\t' << r.maxAge * 1000.0 / rate << '\t'
                << r.position * 1000.0 / rate << '\t' << (r.dsp ? "dsp" : "system") << '\n';
    }
};
