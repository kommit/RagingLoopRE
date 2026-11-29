#include "save.hpp"
#include <algorithm>
#include <cerrno>
#include <fcntl.h>
#include <fstream>
#include <stdexcept>
#include <system_error>
#include <sys/stat.h>
#include <unistd.h>

namespace rl {
namespace {
std::string slotName(int n) {
    if (n == Saves::autoSlot) return "auto";
    if (n < 0 || n >= Saves::manualCount) throw std::runtime_error("invalid slot");
    return "slot" + std::to_string(n);
}

struct Encoder {
    std::string bytes;
    void number(uint32_t n) {
        for (int i = 0; i < 4; ++i) bytes.push_back(static_cast<char>(n >> (8 * i)));
    }
    void string(const std::string& s) { number(s.size()); bytes += s; }
    void set(const std::set<int>& s) { number(s.size()); for (int i : s) number(i); }
};
struct Decoder {
    std::string_view bytes;
    uint32_t number() {
        if (bytes.size() < 4) throw std::runtime_error("truncated save");
        uint32_t n = 0;
        for (int i = 0; i < 4; ++i) n |= uint32_t(uint8_t(bytes[i])) << (8 * i);
        bytes.remove_prefix(4);
        return n;
    }
    std::string string() {
        const auto n = number();
        if (n > bytes.size()) throw std::runtime_error("truncated save string");
        std::string s(bytes.substr(0, n));
        bytes.remove_prefix(n);
        return s;
    }
    std::set<int> set() {
        const auto n = number();
        if (n > bytes.size() / 4) throw std::runtime_error("invalid save set");
        std::set<int> result;
        for (uint32_t i = 0; i < n; ++i) result.insert(static_cast<int32_t>(number()));
        return result;
    }
    void finish() {
        if (!bytes.empty()) throw std::runtime_error("trailing save data");
    }
};
uint32_t checksum(std::string_view s) {
    uint32_t check = 2166136261u;
    for (unsigned char b : s) check = (check ^ b) * 16777619u;
    return check;
}
struct Generation {
    uint32_t number = 0;
    std::string body;
    bool present = false;
};
Generation loadGeneration(const std::string& file, const std::string& content) {
    std::ifstream in(file, std::ios::binary | std::ios::ate);
    if (!in.is_open()) return {};
    const auto size = in.tellg();
    if (size < 80 || size > 2 * 1024 * 1024) return {0, {}, true};
    std::string data(size, '\0');
    if (!in.seekg(0).read(data.data(), size) || data.substr(0, 4) != "RLS1" ||
        data.compare(4, 64, content) != 0) return {0, {}, true};
    Decoder fields{std::string_view(data).substr(68)};
    const auto n = fields.number();
    const auto length = fields.number();
    const auto check = fields.number();
    if (!n || length != fields.bytes.size() || (checksum(fields.bytes) ^ n) != check) return {0, {}, true};
    return {n, std::string(fields.bytes), true};
}
}

Saves::Saves(std::string dir, std::string contentId) : root(std::move(dir)), content(std::move(contentId)) {}
std::string Saves::read(const std::string& name, bool rejectInvalid) const {
    const auto a = loadGeneration(root + "/" + name + ".0", content);
    const auto b = loadGeneration(root + "/" + name + ".1", content);
    if (rejectInvalid && !a.number && !b.number && (a.present || b.present))
        throw std::runtime_error("no valid generation for " + name);
    return a.number > b.number ? a.body : b.body;
}
void Saves::write(const std::string& name, const std::string& body) const {
    const std::string base = root + "/" + name;
    if (::mkdir(root.c_str(), 0777) && errno != EEXIST) throw std::runtime_error("cannot create save directory");
    const auto a = loadGeneration(base + ".0", content);
    const auto b = loadGeneration(base + ".1", content);
    const auto n = std::max(a.number, b.number) + 1;
    if (!n) throw std::runtime_error("save generation overflow");
    const std::string generation = name + (a.number > b.number ? ".1" : ".0");
    const std::string target = root + "/" + generation;
    Encoder data{"RLS1" + content};
    data.number(n);
    data.number(body.size());
    data.number(checksum(body) ^ n);
    data.bytes += body;
    // Reuse only the older generation. A partial overwrite fails the checksum
    // or length check, while the latest complete generation stays available.
    const int file = ::open(target.c_str(), O_WRONLY | O_CREAT | O_TRUNC, 0666);
    if (file < 0) throw std::system_error(errno, std::generic_category(), "open " + generation);
    int failure = 0;
    size_t written = 0;
    while (written < data.bytes.size()) {
        const auto count = ::write(file, data.bytes.data() + written, data.bytes.size() - written);
        if (count < 0 && errno == EINTR) continue;
        if (count <= 0) {
            failure = count < 0 ? errno : EIO;
            break;
        }
        written += count;
    }
    if (!failure && ::fsync(file) != 0) failure = errno;
    if (::close(file) != 0 && !failure) failure = errno;
    if (failure) throw std::system_error(failure, std::generic_category(), "write " + generation);
}
std::optional<Progress> Saves::progress() const {
    const auto bytes = read("global");
    if (bytes.empty()) return {};
    Decoder d{bytes};
    Progress p;
    p.flags = d.set();
    p.trophies = d.set();
    const auto labels = d.number();
    for (uint32_t i = 0; i < labels; ++i) {
        auto label = d.string();
        p.labels.emplace(std::move(label), d.number());
    }
    const auto scripts = d.number();
    for (uint32_t i = 0; i < scripts; ++i) {
        auto script = d.string();
        p.read.emplace(std::move(script), d.set());
    }
    // Sample saves end after the read-line map.
    if (!d.bytes.empty()) {
        const auto bonuses = d.number();
        for (uint32_t i = 0; i < bonuses; ++i) p.bonuses.insert(d.string());
    }
    d.finish();
    return p;
}
void Saves::progress(const Progress& p) const {
    Encoder e;
    e.set(p.flags);
    e.set(p.trophies);
    e.number(p.labels.size());
    for (const auto& [label, level] : p.labels) { e.string(label); e.number(level); }
    e.number(p.read.size());
    for (const auto& [script, lines] : p.read) { e.string(script); e.set(lines); }
    if (!p.bonuses.empty()) {
        e.number(p.bonuses.size());
        for (const auto& bonus : p.bonuses) e.string(bonus);
    }
    write("global", e.bytes);
}
std::optional<Session> Saves::slot(int n, std::string* timestamp) const {
    if (timestamp) timestamp->clear();
    const auto bytes = read(slotName(n), true);
    if (bytes.empty()) return {};
    Decoder d{bytes};
    Session s;
    s.script = d.string();
    s.resume = d.number();
    s.pc = s.resume;
    s.chart = d.string();
    s.saveLabel = d.string();
    s.date = d.string();
    s.cmp = d.number();
    s.autosave = d.number() != 0;
    s.flags = d.set();
    s.stage.speaker = d.string();
    Stage::fields(s.stage, [&](auto&... ns) { ((ns = static_cast<int32_t>(d.number())), ...); });
    if (!d.bytes.empty()) {
        const auto modes = d.number();
        if (modes > 15) throw std::runtime_error("invalid save session modes");
        s.autoModeLocked = (modes & 1) != 0;
        s.fromBadEnd = (modes & 2) != 0;
        if (modes & 4) {
            const auto count = d.number();
            if (count > historyCapacity) throw std::runtime_error("invalid save history");
            for (uint32_t i = 0; i < count; ++i)
                s.history.push_back({d.string(), d.string(), d.string()});
        }
        if (modes & 8) {
            const auto stamp = d.string();
            if (stamp.size() != 19) throw std::runtime_error("invalid save timestamp");
            if (timestamp) *timestamp = stamp;
        }
    }
    d.finish();
    return s;
}
void Saves::slot(int n, const Session& s, const std::string& timestamp) const {
    const auto name = slotName(n);
    Encoder e;
    e.string(s.script);
    e.number(s.resume);
    e.string(s.chart);
    e.string(s.saveLabel);
    e.string(s.date);
    e.number(s.cmp);
    e.number(s.autosave);
    e.set(s.flags);
    e.string(s.stage.speaker);
    Stage::fields(s.stage, [&](const auto&... ns) { (e.number(ns), ...); });
    if (!timestamp.empty() && timestamp.size() != 19) throw std::runtime_error("invalid save timestamp");
    if (s.autoModeLocked || s.fromBadEnd || !s.history.empty() || !timestamp.empty()) {
        e.number(unsigned(s.autoModeLocked) | unsigned(s.fromBadEnd) << 1 |
            unsigned(!s.history.empty()) << 2 | unsigned(!timestamp.empty()) << 3);
        if (!s.history.empty()) {
            e.number(s.history.size());
            for (const auto& entry : s.history) {
                e.string(entry.speaker);
                e.string(entry.text);
                e.string(entry.voice);
            }
        }
        if (!timestamp.empty()) e.string(timestamp);
    }
    write(name, e.bytes);
}
}
