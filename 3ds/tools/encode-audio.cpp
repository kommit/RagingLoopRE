// Desktop batch converter for the 3DS audio pack. Input records are four
// little-endian u32s (Ogg bytes, output rate, channels, IMA flag), then the Ogg.
#include "ima.hpp"
#include <array>
#include <cstdio>
#include <cstring>
#include <fstream>
#include <iostream>
#include <memory>
#include <stdexcept>
#include <vector>

extern "C" {
#include <libavcodec/avcodec.h>
#include <libavutil/opt.h>
#include <libswresample/swresample.h>
#include <vorbis/vorbisfile.h>
}

namespace {
void check(int code, const char* what) {
    if (code < 0) {
        char message[AV_ERROR_MAX_STRING_SIZE]{};
        av_strerror(code, message, sizeof(message));
        throw std::runtime_error(std::string(what) + ": " + message);
    }
}
uint32_t word(const uint8_t* bytes) {
    return bytes[0] | uint32_t(bytes[1]) << 8 | uint32_t(bytes[2]) << 16 | uint32_t(bytes[3]) << 24;
}
struct OggBuffer {
    const std::vector<uint8_t>& data;
    size_t cursor = 0;
    static size_t read(void* out, size_t size, size_t count, void* pointer) {
        auto& source = *static_cast<OggBuffer*>(pointer);
        if (size == 0) return 0;
        const size_t available = std::min(count, (source.data.size() - source.cursor) / size);
        std::memcpy(out, source.data.data() + source.cursor, available * size);
        source.cursor += available * size;
        return available;
    }
};
struct Vorbis {
    OggBuffer buffer;
    OggVorbis_File file{};
    explicit Vorbis(const std::vector<uint8_t>& data) : buffer{data} {
        const ov_callbacks callbacks{OggBuffer::read, nullptr, nullptr, nullptr};
        if (ov_open_callbacks(&buffer, &file, nullptr, 0, callbacks) != 0)
            throw std::runtime_error("invalid reconstructed Ogg");
    }
    ~Vorbis() { ov_clear(&file); }
};
struct ResampleDeleter {
    void operator()(SwrContext* ctx) const { swr_free(&ctx); }
};
std::vector<int16_t> decode(const std::vector<uint8_t>& ogg, int rate, int channels) {
    Vorbis vorbis(ogg);
    const auto* info = ov_info(&vorbis.file, -1);
    if (!info || (info->channels != 1 && info->channels != 2) || info->rate <= 0)
        throw std::runtime_error("unsupported Vorbis channel layout or sample rate");
    AVChannelLayout source{}, output{};
    av_channel_layout_default(&source, info->channels);
    av_channel_layout_default(&output, channels);
    SwrContext* context = nullptr;
    const int setup = swr_alloc_set_opts2(&context, &output, AV_SAMPLE_FMT_S16, rate,
        &source, AV_SAMPLE_FMT_FLTP, info->rate, 0, nullptr);
    std::unique_ptr<SwrContext, ResampleDeleter> resampler(context);
    av_channel_layout_uninit(&source);
    av_channel_layout_uninit(&output);
    check(setup, "configure resampler");
    check(swr_init(context), "initialize resampler");

    std::vector<int16_t> pcm;
    const auto append = [&](const uint8_t** input, int frames) {
        const int capacity = swr_get_out_samples(context, frames);
        check(capacity, "resample size");
        const auto offset = pcm.size();
        pcm.resize(offset + size_t(capacity) * channels);
        auto* dest = reinterpret_cast<uint8_t*>(pcm.data() + offset);
        const int count = swr_convert(context, &dest, capacity, input, frames);
        check(count, "convert samples");
        pcm.resize(offset + size_t(count) * channels);
        return count;
    };
    for (;;) {
        float** input = nullptr;
        int section = 0;
        const long frames = ov_read_float(&vorbis.file, &input, 4096, &section);
        if (frames < 0) throw std::runtime_error("Vorbis packet decode failed");
        if (frames == 0) break;
        const uint8_t* samples[2]{};
        for (int ch = 0; ch < info->channels; ++ch)
            samples[ch] = reinterpret_cast<const uint8_t*>(input[ch]);
        append(samples, frames);
    }
    while (append(nullptr, 0)) {}
    if (pcm.empty()) throw std::runtime_error("empty decoded clip");
    return pcm;
}

struct CodecDeleter {
    void operator()(AVCodecContext* ctx) const { avcodec_free_context(&ctx); }
};
struct FrameDeleter {
    void operator()(AVFrame* frame) const { av_frame_free(&frame); }
};
struct PacketDeleter {
    void operator()(AVPacket* packet) const { av_packet_free(&packet); }
};
class ImaEncoder {
    std::unique_ptr<AVCodecContext, CodecDeleter> codec;
    std::unique_ptr<AVFrame, FrameDeleter> frame{av_frame_alloc()};
    std::unique_ptr<AVPacket, PacketDeleter> packet{av_packet_alloc()};
    int channels;
public:
    ImaEncoder(int rate, int channelCount) : channels(channelCount) {
        const auto* encoder = avcodec_find_encoder(AV_CODEC_ID_ADPCM_IMA_WAV);
        if (!encoder) throw std::runtime_error("FFmpeg IMA WAV encoder unavailable");
        codec.reset(avcodec_alloc_context3(encoder));
        if (!codec || !frame || !packet) throw std::bad_alloc();
        auto* c = codec.get();
        c->sample_rate = rate;
        c->thread_count = 1;
        c->sample_fmt = AV_SAMPLE_FMT_S16P;
        c->time_base = {1, rate};
        av_channel_layout_default(&c->ch_layout, channels);
        check(av_opt_set_int(c->priv_data, "block_size", rl::imaBlockBytes * channels, 0), "set IMA block size");
        check(avcodec_open2(c, encoder, nullptr), "open IMA encoder");
        if (c->frame_size != rl::imaBlockFrames || c->block_align != rl::imaBlockBytes * channels)
            throw std::runtime_error("unexpected IMA block parameters");
        frame->format = c->sample_fmt;
        frame->sample_rate = rate;
        frame->nb_samples = c->frame_size;
        check(av_channel_layout_copy(&frame->ch_layout, &c->ch_layout), "copy IMA channel layout");
        check(av_frame_get_buffer(frame.get(), 0), "allocate encoder frame");
    }
    size_t write(std::ostream& out, const std::vector<int16_t>& pcm) {
        const size_t frames = pcm.size() / channels;
        size_t bytes = 0;
        for (size_t base = 0; base < frames; base += rl::imaBlockFrames) {
            check(av_frame_make_writable(frame.get()), "make IMA frame writable");
            for (int ch = 0; ch < channels; ++ch) {
                auto* plane = reinterpret_cast<int16_t*>(frame->data[ch]);
                for (size_t i = 0; i < rl::imaBlockFrames; ++i)
                    plane[i] = pcm[(std::min(base + i, frames - 1) * channels) + ch];
            }
            check(avcodec_send_frame(codec.get(), frame.get()), "send IMA frame");
            check(avcodec_receive_packet(codec.get(), packet.get()), "receive IMA block");
            if (packet->size != rl::imaBlockBytes * channels)
                throw std::runtime_error("invalid encoded IMA block size");
            // Reject blocks that the same decoder on the handheld cannot read.
            std::array<int16_t, rl::imaBlockFrames * 2> decoded{};
            rl::decodeIma(packet->data, decoded.data(), rl::imaBlockFrames, channels);
            out.write(reinterpret_cast<const char*>(packet->data), packet->size);
            bytes += packet->size;
            av_packet_unref(packet.get());
        }
        return bytes;
    }
};
size_t writePcm(std::ostream& out, const std::vector<int16_t>& pcm) {
    std::vector<char> bytes;
    bytes.reserve(pcm.size() * 2);
    for (uint16_t sample : pcm) {
        bytes.push_back(static_cast<char>(sample));
        bytes.push_back(static_cast<char>(sample >> 8));
    }
    out.write(bytes.data(), bytes.size());
    return bytes.size();
}
}

int main(int argc, char** argv) {
    if (argc != 3) {
        std::cerr << "usage: encode-audio RECORDS AUDIO.BIN (writes sizes and frames to stdout)\n";
        return 2;
    }
    size_t records = 0;
    try {
        std::ifstream input(argv[1], std::ios::binary);
        std::ofstream output(argv[2], std::ios::binary);
        if (!input || !output) throw std::runtime_error("cannot open batch input/output");
        for (;;) {
            std::array<uint8_t, 16> header{};
            input.read(reinterpret_cast<char*>(header.data()), header.size());
            if (input.gcount() == 0 && input.eof()) break;
            ++records;
            if (!input) throw std::runtime_error("truncated record header");
            const auto size = word(header.data()), rate = word(header.data() + 4);
            const auto channels = word(header.data() + 8), ima = word(header.data() + 12);
            if (!size || size > 64 * 1024 * 1024 || (channels != 1 && channels != 2) ||
                (rate != 22050 && rate != 32000) || ima > 1)
                throw std::runtime_error("invalid batch record");
            std::vector<uint8_t> ogg(size);
            if (!input.read(reinterpret_cast<char*>(ogg.data()), size))
                throw std::runtime_error("truncated Ogg record");
            const auto pcm = decode(ogg, rate, channels);
            // Each indexed clip starts a new codec stream, with its own predictor state.
            const auto bytes = ima ? ImaEncoder(rate, channels).write(output, pcm) : writePcm(output, pcm);
            std::cout << bytes << '\t' << pcm.size() / channels << '\n';
            if (!output || !std::cout) throw std::runtime_error("write failed");
        }
        output.close();
        if (!output || !records) throw std::runtime_error("empty or incomplete audio pack");
    } catch (const std::exception& error) {
        std::cerr << "audio record " << records << ": " << error.what() << '\n';
        return 1;
    }
}
