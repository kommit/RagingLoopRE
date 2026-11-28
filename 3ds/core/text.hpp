#pragma once
#include <cstdint>
#include <string>
#include <string_view>
#include <vector>

namespace rl {
using TextLine = std::u32string;

inline TextLine utf8(std::string_view text) {
    TextLine result;
    for (size_t i = 0; i < text.size();) {
        const auto head = uint8_t(text[i++]);
        if (head < 128) { result.push_back(head); continue; }
        const int len = head >= 0xf0 && head <= 0xf4 ? 4 : head >= 0xe0 && head <= 0xef ? 3 :
                        head >= 0xc2 && head <= 0xdf ? 2 : 0;
        char32_t value = len ? head & (0xff >> (len + 1)) : 0xfffd;
        for (int j = 1; j < len; ++j) {
            if (i == text.size() || (uint8_t(text[i]) & 0xc0) != 0x80) { value = 0xfffd; break; }
            value = (value << 6) | (uint8_t(text[i++]) & 0x3f);
        }
        if (value > 0x10ffff || (value >= 0xd800 && value <= 0xdfff) ||
            (len == 3 && value < 0x800) || (len == 4 && value < 0x10000)) value = 0xfffd;
        result.push_back(value);
    }
    return result;
}
template<class Width>
std::vector<TextLine> wrap(std::string_view text, int pixels, Width width) {
    constexpr std::u32string_view noStart = U"，。！？、；：）〕】》〉」』］｝…—・﹐﹒!?.,;:)]}";
    constexpr std::u32string_view noEnd = U"（〔【《〈「『［｛([{";
    const auto input = utf8(text);
    std::vector<TextLine> rows;
    size_t start = 0;
    while (start < input.size()) {
        size_t end = start;
        int used = 0;
        while (end < input.size() && input[end] != U'\n' && used + width(input[end]) <= pixels)
            used += width(input[end++]);
        if (end == start && input[end] != U'\n') ++end;
        if (end < input.size() && input[end] != U'\n') {
            size_t adjusted = end;
            while (adjusted > start + 1 && (noStart.find(input[adjusted]) != noStart.npos ||
                   noEnd.find(input[adjusted - 1]) != noEnd.npos)) --adjusted;
            end = adjusted;
        }
        rows.push_back(input.substr(start, end - start));
        start = end + (end < input.size() && input[end] == U'\n');
    }
    if (rows.empty()) rows.emplace_back();
    return rows;
}
}
