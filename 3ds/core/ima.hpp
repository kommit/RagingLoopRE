#pragma once
#include <algorithm>
#include <cstdint>
#include <stdexcept>

namespace rl {
// IMA WAV block, with one little-endian predictor header per channel.
inline constexpr int imaBlockBytes = 256;
inline constexpr int imaBlockFrames = 505;
inline void decodeIma(const uint8_t* block, int16_t* output, int frames, int channels) {
    constexpr int steps[] = {7,8,9,10,11,12,13,14,16,17,19,21,23,25,28,31,34,37,41,45,
        50,55,60,66,73,80,88,97,107,118,130,143,157,173,190,209,230,253,279,307,337,
        371,408,449,494,544,598,658,724,796,876,963,1060,1166,1282,1411,1552,1707,
        1878,2066,2272,2499,2749,3024,3327,3660,4026,4428,4871,5358,5894,6484,7132,
        7845,8630,9493,10442,11487,12635,13899,15289,16818,18500,20350,22385,24623,
        27086,29794,32767};
    constexpr int adjust[] = {-1,-1,-1,-1,2,4,6,8};
    if (frames < 1 || frames > imaBlockFrames || (channels != 1 && channels != 2))
        throw std::runtime_error("invalid IMA block");
    for (int channel = 0; channel < channels; ++channel) {
        const auto* header = block + 4 * channel;
        int sample = static_cast<int16_t>(header[0] | header[1] << 8);
        int step = header[2];
        if (step > 88) throw std::runtime_error("invalid IMA step index");
        output[channel] = sample;
        for (int i = 0; i < frames - 1; ++i) {
            // Each group holds four bytes for each channel, low nibble first.
            const int at = 4 * channels + (i / 8) * 4 * channels + 4 * channel + (i % 8) / 2;
            const int code = (block[at] >> (4 * (i % 2))) & 15;
            const int size = steps[step];
            const int delta = (size >> 3) + ((code & 4) ? size : 0) +
                ((code & 2) ? size >> 1 : 0) + ((code & 1) ? size >> 2 : 0);
            sample = std::clamp(sample + (code & 8 ? -delta : delta), -32768, 32767);
            step = std::clamp(step + adjust[code & 7], 0, 88);
            output[(i + 1) * channels + channel] = sample;
        }
    }
}
}
