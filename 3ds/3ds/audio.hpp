#pragma once
#include "ima.hpp"
#include "vm.hpp"
#include <3ds.h>
#include <algorithm>
#include <array>
#include <cstdio>
#include <fstream>
#include <limits>
#include <memory>
#include <stdexcept>

class Audio {
    static constexpr int bufferFrames = 2048;
    static constexpr int bufferCount = 3;
    static constexpr int voiceBlocks = 4;
    struct Clip {
        uint32_t offset, size, rate, channels, frames, loopStart, loopEnd;
        bool ima;
    };
    struct Stream {
        const Clip* clip = nullptr;
        uint32_t position = 0;
        int next = 0;
        bool starved = false;
        std::array<ndspWaveBuf, bufferCount> buffers{};
        int16_t* memory = nullptr;
    };
    using EncodedBlocks = std::array<uint8_t, voiceBlocks * rl::imaBlockBytes * 2>;
    std::array<Stream, 3> streams{};
    std::map<std::string, Clip> clips;
    std::unique_ptr<FILE, decltype(&std::fclose)> file{nullptr, &std::fclose};
    EncodedBlocks prefetched{}, blocks{};
    std::array<int16_t, rl::imaBlockFrames * 2> decoded{};
    const Clip* prefetchedClip = nullptr;
    std::string bgm;
    int fading = 0, fadeTotal = 0;
    u64 fadeTick = 0, requestTick = 0;
    std::vector<double> latency;
    bool waitingForStart = false;

    static std::string voiceKey(const std::string& id) {
        std::string key = "voice/" + id;
        for (auto& c : key) if (c >= 'A' && c <= 'Z') c += 'a' - 'A';
        return key;
    }

    void read(uint32_t at, void* buffer, uint32_t size) {
        if (std::fseek(file.get(), at, SEEK_SET) || std::fread(buffer, 1, size, file.get()) != size)
            throw std::runtime_error("audio pack read failed");
    }
    void stop(int channel) {
        if (!available) return;
        ndspChnWaveBufClear(channel);
        streams[channel].clip = nullptr;
        streams[channel].buffers = {};
        streams[channel].next = 0;
        if (channel == 1) waitingForStart = false;
    }
    void mix(int channel, float volume) {
        float levels[12] = {volume, volume};
        ndspChnSetMix(channel, levels);
    }
    bool more(const Stream& stream) const {
        return stream.clip && (stream.clip->loopEnd || stream.position < stream.clip->frames);
    }
    void queue(int channel, int index) {
        auto& stream = streams[channel];
        const auto& clip = *stream.clip;
        auto& wave = stream.buffers[index];
        auto* samples = stream.memory + index * bufferFrames * 2;
        uint32_t frames = 0;
        const uint32_t end = clip.loopEnd ? clip.loopEnd : clip.frames;
        if (clip.ima) {
            const uint32_t blockSize = rl::imaBlockBytes * clip.channels;
            uint32_t cachedStart = 0, cachedEnd = 0;
            constexpr uint32_t capacity = voiceBlocks * rl::imaBlockFrames;
            while (frames < capacity && more(stream)) {
                const uint32_t blockIndex = stream.position / rl::imaBlockFrames;
                const uint32_t blockOffset = blockIndex * blockSize;
                if (blockOffset < cachedStart || blockOffset >= cachedEnd) {
                    const uint32_t size = std::min<uint32_t>(clip.size - blockOffset, voiceBlocks * blockSize);
                    if (!blockOffset && prefetchedClip == &clip) std::copy_n(prefetched.data(), size, blocks.data());
                    else read(clip.offset + blockOffset, blocks.data(), size);
                    cachedStart = blockOffset;
                    cachedEnd = cachedStart + size;
                }
                const uint32_t start = stream.position % rl::imaBlockFrames;
                const uint32_t n = std::min({capacity - frames, end - stream.position, rl::imaBlockFrames - start});
                auto* output = samples + frames * clip.channels;
                const auto* block = blocks.data() + blockOffset - cachedStart;
                if (start == 0) rl::decodeIma(block, output, n, clip.channels);
                else {
                    rl::decodeIma(block, decoded.data(), start + n, clip.channels);
                    std::copy_n(decoded.data() + start * clip.channels, n * clip.channels, output);
                }
                stream.position += n;
                frames += n;
                if (clip.loopEnd && stream.position == end) stream.position = clip.loopStart;
            }
        } else {
            while (frames < bufferFrames && more(stream)) {
                const auto n = std::min<uint32_t>(bufferFrames - frames, end - stream.position);
                read(clip.offset + stream.position * clip.channels * 2,
                     samples + frames * clip.channels, n * clip.channels * 2);
                frames += n;
                stream.position += n;
                if (clip.loopEnd && stream.position == end) stream.position = clip.loopStart;
            }
        }
        if (!frames) return;
        wave.data_pcm16 = samples;
        wave.nsamples = frames;
        DSP_FlushDataCache(samples, frames * clip.channels * 2);
        ndspChnWaveBufAdd(channel, &wave);
    }
    void pump(int channel) {
        auto& stream = streams[channel];
        if (!stream.clip) return;
        bool live = false;
        for (const auto& buffer : stream.buffers)
            live |= buffer.status == NDSP_WBUF_PLAYING || buffer.status == NDSP_WBUF_QUEUED;
        if (!live && more(stream) && !stream.starved) ++underruns;
        stream.starved = !live;
        for (int i = 0; i < bufferCount && more(stream); ++i) {
            const auto status = stream.buffers[stream.next].status;
            if (status != NDSP_WBUF_FREE && status != NDSP_WBUF_DONE) break;
            queue(channel, stream.next);
            stream.next = (stream.next + 1) % bufferCount;
        }
    }
    void play(int channel, const std::string& key) {
        if (!available) return;
        stop(channel);
        const auto found = clips.find(key);
        if (found == clips.end()) return;
        auto& stream = streams[channel];
        stream.clip = &found->second;
        stream.position = 0;
        stream.starved = true;
        ndspChnSetInterp(channel, NDSP_INTERP_LINEAR);
        ndspChnSetRate(channel, stream.clip->rate);
        ndspChnSetFormat(channel, stream.clip->channels == 2 ? NDSP_FORMAT_STEREO_PCM16 : NDSP_FORMAT_MONO_PCM16);
        if (channel == 1) waitingForStart = true;
        pump(channel);
    }
public:
    bool available = false;
    uint32_t underruns = 0, interrupted = 0;
    explicit Audio(const std::string& root) {
        file.reset(std::fopen((root + "/audio.bin").c_str(), "rb"));
        if (!file || std::fseek(file.get(), 0, SEEK_END)) throw std::runtime_error("missing audio.bin");
        const long size = std::ftell(file.get());
        std::ifstream index(root + "/audio.tsv");
        std::string row;
        while (std::getline(index, row)) {
            const auto fields = rl::split(row, '\t');
            if (fields.size() != 9) throw std::runtime_error("invalid audio.tsv");
            const auto number = [&](int i) -> uint32_t {
                const auto n = std::stoul(fields[i]);
                if (n > std::numeric_limits<uint32_t>::max()) throw std::runtime_error("audio number overflow");
                return n;
            };
            Clip c{number(1), number(2), number(3), number(5), number(6), number(7), number(8), fields[4] == "ima"};
            const bool valid = c.frames && (c.rate == 22050 || c.rate == 32000) &&
                c.loopEnd <= c.frames && (!c.loopEnd || c.loopStart < c.loopEnd) &&
                (c.ima ? ((c.channels == 1 || c.channels == 2) && c.size % (rl::imaBlockBytes * c.channels) == 0 &&
                    uint64_t(c.size / (rl::imaBlockBytes * c.channels)) * rl::imaBlockFrames >= c.frames) :
                    (fields[4] == "pcm" && (c.channels == 1 || c.channels == 2) &&
                    uint64_t(c.frames) * c.channels * 2 == c.size));
            if (!valid || size < 0 || uint64_t(c.offset) + c.size > static_cast<uint64_t>(size))
                throw std::runtime_error("invalid audio clip " + fields[0]);
            clips.emplace(fields[0], c);
        }
        if (clips.empty()) throw std::runtime_error("missing audio index");
        available = R_SUCCEEDED(ndspInit());
        if (!available) return;
        ndspSetOutputMode(NDSP_OUTPUT_STEREO);
        for (int channel = 0; channel < static_cast<int>(streams.size()); ++channel) {
            auto& stream = streams[channel];
            stream.memory = static_cast<int16_t*>(linearAlloc(bufferFrames * 2 * bufferCount * sizeof(int16_t)));
            if (!stream.memory) {
                shutdown();
                throw std::runtime_error("cannot allocate audio buffers");
            }
            ndspChnReset(channel);
        }
        mix(0, 0.32f);
        mix(1, 0.85f);
        mix(2, 0.45f);
    }
    ~Audio() { shutdown(); }
    void shutdown() {
        if (!available) return;
        for (int ch = 0; ch < static_cast<int>(streams.size()); ++ch) stop(ch);
        ndspExit();
        for (auto& stream : streams) if (stream.memory) linearFree(stream.memory);
        available = false;
    }
    void pause(bool paused) {
        if (!available) return;
        for (int ch = 0; ch < static_cast<int>(streams.size()); ++ch) ndspChnSetPaused(ch, paused);
        if (paused) waitingForStart = false;
    }
    void reset() {
        for (int ch = 0; ch < static_cast<int>(streams.size()); ++ch) stop(ch);
        bgm.clear();
        fading = 0;
    }
    void playBgm(int id) {
        if (!available) return;
        const std::string key = "bgm/" + std::to_string(id);
        if (bgm != key) {
            play(0, key);
            bgm = key;
        }
        fading = 0;
        mix(0, 0.32f);
    }
    void cancelVoice() {
        if (waitingForStart) ++interrupted;
        stop(1);
    }
    bool voiceIdle() const {
        const auto& voice = streams[1];
        if (more(voice)) return false;
        for (const auto& wave : voice.buffers)
            if (wave.status == NDSP_WBUF_PLAYING || wave.status == NDSP_WBUF_QUEUED) return false;
        return true;
    }
    void replayVoice(const std::string& id, u64 now) {
        cancelVoice();
        requestTick = now;
        play(1, voiceKey(id));
        // Replay is a menu action. Keep gameplay latency samples comparable.
        waitingForStart = false;
    }
    void prefetch(const std::string& voice) {
        if (!available || voice.empty()) return;
        const auto found = clips.find(voiceKey(voice));
        if (found == clips.end() || prefetchedClip == &found->second) return;
        prefetchedClip = &found->second;
        read(prefetchedClip->offset, prefetched.data(), std::min<size_t>(prefetched.size(), prefetchedClip->size));
    }
    void state(const rl::Stage& stage, const rl::Event& event, u64 requested, bool voiceEnabled = true) {
        if (!available) return;
        const std::string track = stage.bgm >= 0 ? "bgm/" + std::to_string(stage.bgm) : "";
        const auto beginBgm = [&](const std::string& key) {
            if (bgm != key) { play(0, key); bgm = key; }
            fading = 0;
            mix(0, 0.32f);
        };
        const auto stopBgm = [&]() { stop(0); bgm.clear(); fading = 0; };
        for (const auto& effect : event.effects) {
            const auto& name = effect.type;
            if (name == "bgm_play") beginBgm("bgm/" + std::to_string(effect.args[0]));
            else if (name == "bgm_stop") stopBgm();
            else if (name == "bgm_fade_out") {
                fadeTotal = effect.args[0];
                if (fadeTotal <= 0) stopBgm();
                else { fading = -1; fadeTick = svcGetSystemTick(); }
            } else if (name == "bgm_fade_in" && !track.empty()) {
                beginBgm(track);
                fadeTotal = effect.args[0];
                if (fadeTotal > 0) { fading = 1; fadeTick = svcGetSystemTick(); mix(0, 0); }
            } else if (name == "se_play") play(2, "se/" + std::to_string(effect.args[0]));
        }
        if (stage.playing && !track.empty() && track != bgm) beginBgm(track);
        if (!stage.playing && !bgm.empty() && fading != -1) stopBgm();
        if (voiceEnabled && (event.kind == rl::Event::Dialogue || event.kind == rl::Event::Bonus) && !event.voice.empty()) {
            requestTick = requested;
            play(1, voiceKey(event.voice));
        }
    }
    void tick(u64 now) {
        if (!available) return;
        if (waitingForStart) {
            for (const auto& b : streams[1].buffers) {
                if (b.status != NDSP_WBUF_PLAYING && b.status != NDSP_WBUF_DONE) continue;
                if (latency.size() < 16384)
                    latency.push_back((now - requestTick) * 1000.0 / SYSCLOCK_ARM11);
                waitingForStart = false;
                break;
            }
        }
        if (fading) {
            const double amount = std::min(1.0, (now - fadeTick) * 30.0 / SYSCLOCK_ARM11 / fadeTotal);
            mix(0, 0.32f * (fading < 0 ? 1 - amount : amount));
            if (amount >= 1) {
                if (fading < 0) { stop(0); bgm.clear(); }
                fading = 0;
            }
        }
        for (int ch = 0; ch < static_cast<int>(streams.size()); ++ch) pump(ch);
    }
    void metrics(std::ostream& out) const {
        auto sorted = latency;
        std::sort(sorted.begin(), sorted.end());
        out << "dsp_ready\t" << available << "\nunderruns\t" << underruns
            << "\nvoices_cancelled_before_play\t" << interrupted << "\nvoice_samples\t" << sorted.size() << '\n';
        if (!sorted.empty()) {
            const auto at = [&](size_t percent) { return sorted[(sorted.size() - 1) * percent / 100]; };
            out << "voice_ms_min\t" << at(0) << "\nvoice_ms_p50\t" << at(50) << "\nvoice_ms_p95\t"
                << at(95) << "\nvoice_ms_max\t" << at(100) << '\n';
        }
    }
};
