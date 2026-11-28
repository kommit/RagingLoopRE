#include "vm.hpp"
#include <algorithm>
#include <fstream>
#include <stdexcept>

namespace rl {
namespace {
constexpr std::string_view schemas[] = {
#define OP(name, schema) schema,
#include "ops.def"
#undef OP
};
uint32_t word(const std::vector<uint8_t>& b, size_t at) {
    if (at > b.size() || b.size() - at < 4) throw std::runtime_error("truncated word");
    return b[at] | uint32_t(b[at + 1]) << 8 | uint32_t(b[at + 2]) << 16 | uint32_t(b[at + 3]) << 24;
}
}

Chapter::Chapter(const std::string& dir, const std::string& script) : name(script) {
    int line = -1;
    try {
        if (script.empty() || script.find_first_not_of("abcdefghijklmnopqrstuvwxyz0123456789_") != std::string::npos)
            throw std::runtime_error("invalid chapter name");
        std::ifstream in(dir + "/" + name + ".rlc", std::ios::binary | std::ios::ate);
        const auto size = in.tellg();
        if (size < 20 || size > 8 * 1024 * 1024) throw std::runtime_error("missing chapter or invalid size");
        bytes.resize(size);
        if (!in.seekg(0).read(reinterpret_cast<char*>(bytes.data()), size)) throw std::runtime_error("read failed");
        if (std::string_view(reinterpret_cast<const char*>(bytes.data()), 4) != "RLC1")
            throw std::runtime_error("invalid chapter version");

        const uint32_t lines = word(bytes, 4), count = word(bytes, 8);
        const uint32_t labelCount = word(bytes, 12), total = word(bytes, 16);
        const uint64_t base = 20ull + 4ull * count + 8ull * labelCount;
        if (base + total + lines > bytes.size() || !lines) throw std::runtime_error("invalid section sizes");
        stringBase = base;
        strings.reserve(count + 1);
        for (uint32_t i = 0; i < count; ++i) {
            const auto at = word(bytes, 20 + i * 4);
            if (at > total || (i && at < strings.back()) || (!i && at))
                throw std::runtime_error("invalid string offset");
            strings.push_back(at);
        }
        strings.push_back(total);
        size_t cursor = stringBase + total;
        positions.reserve(lines);
        for (line = 0; line < static_cast<int>(lines); ++line) {
            if (cursor >= bytes.size() || bytes[cursor] >= static_cast<uint8_t>(Op::Count))
                throw std::runtime_error("missing or invalid opcode");
            positions.push_back(cursor);
            auto schema = schemas[bytes[cursor++]];
            if (schema == "*") {
                if (cursor >= bytes.size() || !bytes[cursor] || bytes[cursor] > 32)
                    throw std::runtime_error("invalid choice count");
                static constexpr char stringOperands[] =
                    "ssssssssssssssssssssssssssssssssssssssssssssssssssssssssssssssss";
                schema = std::string_view(stringOperands, bytes[cursor++] * 2);
            }
            for (const auto type : schema) {
                const auto n = word(bytes, cursor);
                if ((type == 's' && n >= count) || (type == 'j' && n >= lines))
                    throw std::runtime_error("operand index out of range");
                cursor += 4;
            }
        }
        if (cursor != bytes.size()) throw std::runtime_error("trailing chapter bytes");
        for (uint32_t i = 0; i < labelCount; ++i) {
            const auto at = 20 + 4 * count + 8 * i;
            const auto id = word(bytes, at);
            const auto target = word(bytes, at + 4);
            if (id >= count || target >= lines || op(target) != Op::L || arg(target, 0) != static_cast<int>(id) ||
                !labels.emplace(string(id), target).second)
                throw std::runtime_error("invalid label index");
        }
        for (line = 0; line < static_cast<int>(lines); ++line) {
            const auto command = op(line);
            if (command == Op::Jump || command == Op::JumpC) {
                if (op(arg(line, command == Op::JumpC)) != Op::L) throw std::runtime_error("jump does not target a label");
            }
            if (command == Op::Else || command == Op::If) {
                const int target = arg(line, command == Op::If ? 2 : 0);
                if (target <= line || (op(target) != Op::EndIf && (command != Op::If || op(target) != Op::Else)))
                    throw std::runtime_error("invalid branch target");
            }
        }
    } catch (const std::exception& error) {
        throw std::runtime_error(name + ":" + std::to_string(line + 1) + ": " + error.what());
    }
}
Op Chapter::op(int line) const { return static_cast<Op>(bytes.at(positions.at(line))); }
int Chapter::choices(int line) const { return bytes.at(positions.at(line) + 1); }
int Chapter::arg(int line, int index) const {
    const auto command = op(line);
    const int header = command == Op::Select || command == Op::SelectLimited ? 2 : 1;
    return static_cast<int32_t>(word(bytes, positions.at(line) + header + 4 * index));
}
std::string_view Chapter::string(uint32_t index) const {
    if (index >= strings.size() - 1) throw std::runtime_error("missing string");
    return {reinterpret_cast<const char*>(bytes.data()) + stringBase + strings[index],
        strings[index + 1] - strings[index]};
}
std::string Chapter::str(int line, int index) const { return std::string(string(arg(line, index))); }
size_t Chapter::residentBytes() const {
    return bytes.capacity() + (positions.capacity() + strings.capacity()) * sizeof(uint32_t);
}
std::vector<std::string> split(std::string_view line, char delimiter) {
    std::vector<std::string> fields;
    size_t start = 0;
    for (auto end = line.find(delimiter); end != line.npos; end = line.find(delimiter, start)) {
        fields.emplace_back(line.substr(start, end - start));
        start = end + 1;
    }
    fields.emplace_back(line.substr(start));
    return fields;
}
}
