#include "save.hpp"
#include "ima.hpp"
#include "text.hpp"
#include <filesystem>
#include <fstream>
#include <iostream>
#include <stdexcept>
#include <type_traits>
#include <unistd.h>

namespace {
std::string json(std::string_view s) {
    std::string out = "\"";
    for (unsigned char c : s) {
        if (c == '"' || c == '\\') { out += '\\'; out += c; }
        else if (c == '\n') out += "\\n";
        else if (c == '\r') out += "\\r";
        else if (c == '\t') out += "\\t";
        else if (c == '\b') out += "\\b";
        else if (c == '\f') out += "\\f";
        else if (c < 32) {
            constexpr char hex[] = "0123456789abcdef";
            out += "\\u00";
            out += hex[c >> 4];
            out += hex[c & 15];
        } else out += c;
    }
    return out + '"';
}
std::string encode(int n) { return std::to_string(n); }
std::string encode(const std::string& s) { return json(s); }
std::string encode(const char* s) { return json(s); }
std::string list(const std::vector<std::string>& items) {
    std::string out = "[";
    const char* sep = "";
    for (const auto& item : items) { out += sep; out += item; sep = ","; }
    return out + "]";
}
template<class... T> std::string array(const T&... items) { return list({encode(items)...}); }
template<class T> std::string numbers(const T& items) {
    std::vector<std::string> out;
    for (int n : items) out.push_back(encode(n));
    return list(out);
}
std::string snapshot(const rl::Vm& vm, bool fullLabels) {
    const auto& s = vm.session;
    const auto& p = vm.progress;
    const auto& e = vm.event;
    std::vector<std::string> detail, effects, labels, stage, slots, bonuses;
    std::string kind;
    switch (e.kind) {
    case rl::Event::Dialogue:
        kind = "dialogue";
        detail = {encode(e.speaker), encode(e.text), encode(e.voice), encode(e.channel),
            encode(e.read), encode(e.color), encode(e.voiceFx)};
        break;
    case rl::Event::ChoiceMenu: {
        kind = "choice";
        std::vector<std::string> choices;
        for (const auto& option : e.options) {
            std::vector<std::string> keys;
            for (const auto& key : option.keys) keys.push_back(numbers(key));
            choices.push_back(list({encode(option.text), encode(option.condition),
                encode(option.locked), encode(option.done), list(keys)}));
        }
        detail = {encode(e.limited), list(choices)};
        break;
    }
    case rl::Event::Wait:
        kind = "wait";
        detail = {encode(e.wait), encode(e.duration), encode(e.color)};
        break;
    case rl::Event::End:
        kind = "end";
        detail = {encode(e.destination)};
        break;
    case rl::Event::Movie:
        kind = "movie";
        detail = {encode(e.movie)};
        break;
    case rl::Event::Credits:
        kind = "credits";
        break;
    case rl::Event::Bonus:
        kind = "bonus";
        detail = {encode(e.bonusScript), encode(e.bonusSpeed), encode(e.voice), encode(e.channel)};
        break;
    case rl::Event::AutoMode:
        kind = "auto_mode";
        detail = {encode(e.autoModeEnabled)};
        break;
    }
    for (const auto& effect : e.effects) {
        std::vector<std::string> item{encode(effect.type)};
        if (!effect.target.empty()) item.push_back(encode(effect.target));
        for (int n : effect.args) item.push_back(encode(n));
        effects.push_back(list(item));
    }
    if (fullLabels || e.kind == rl::Event::ChoiceMenu || e.kind == rl::Event::End)
        for (const auto& [label, level] : p.labels) labels.push_back(array(label, level));
    for (const auto& bonus : p.bonuses) bonuses.push_back(encode(bonus));
    int count = 0;
    for (const auto& entry : p.read) count += entry.second.size();
    const auto& g = s.stage;
    for (int i = 0; i < static_cast<int>(g.slots.size()); ++i) {
        const auto& b = g.slots[i];
        if (!b.kind) continue;
        slots.push_back(list({encode(i), encode(b.kind == 1 ? "bust" : "spritestudio"),
            encode(b.character), encode(b.sprite), encode(b.x), encode(b.y), encode(b.yAuto),
            encode(b.rotation), encode(b.scale), encode(b.alpha), encode(b.layer),
            b.hasFace ? numbers(b.face) : "[]", encode(b.items), b.hasAnim ? numbers(b.anim) : "[]"}));
    }
    stage = {encode(g.bg), encode(g.red), encode(g.green), encode(g.blue), encode(g.wipe),
        encode(g.wipeColor), encode(g.wipeDuration), encode(g.bgm), encode(g.playing), encode(g.volume),
        encode(g.bgmFx), encode(g.seFx), encode(g.voiceFx), encode(g.quake), encode(g.window),
        encode(g.message), encode(g.baseColor), encode(g.secret), list(slots)};
    return list({encode(kind), encode(s.script), encode(s.pc + 1), encode(s.resume + 1),
        encode(s.chart), encode(s.saveLabel), encode(s.date), encode(s.cmp), encode(s.autosave),
        numbers(p.flags), numbers(s.flags), numbers(p.trophies), list(labels), encode(count),
        list(detail), list(effects), list(stage), list(bonuses), encode(s.autoModeLocked), encode(s.fromBadEnd)});
}
void testLayout() {
    const auto rows = rl::wrap("甲乙丙，丁戊。", 48, [](char32_t) { return 16; });
    if (rows != std::vector<rl::TextLine>{U"甲乙", U"丙，丁", U"戊。"})
        throw std::runtime_error("Chinese wrap stranded punctuation");
    const auto next = rl::wrap("甲乙「丙丁\n\n戊", 48, [](char32_t) { return 16; });
    if (next != std::vector<rl::TextLine>{U"甲乙", U"「丙丁", U"", U"戊"})
        throw std::runtime_error("Chinese wrap lost a forced break or opening quote");
}
int checkIma(const char* file, const char* channelCount, const char* expected) {
    try {
        const int channels = std::stoi(channelCount);
        if (channels != 1 && channels != 2) throw std::runtime_error("invalid channel count");
        std::array<uint8_t, rl::imaBlockBytes * 2> data{};
        std::ifstream coded(file, std::ios::binary), pcm(expected, std::ios::binary);
        if (!coded.read(reinterpret_cast<char*>(data.data()), rl::imaBlockBytes * channels))
            throw std::runtime_error("missing IMA block");
        std::array<int16_t, rl::imaBlockFrames * 2> decoded{};
        rl::decodeIma(data.data(), decoded.data(), rl::imaBlockFrames, channels);
        for (int i = 0; i < rl::imaBlockFrames * channels; ++i) {
            const int lo = pcm.get(), hi = pcm.get();
            if (lo == EOF || hi == EOF || static_cast<int16_t>(lo | hi << 8) != decoded[i])
                throw std::runtime_error("IMA decoder differs from FFmpeg at sample " + std::to_string(i));
        }
        return 0;
    } catch (const std::exception& e) {
        std::cerr << e.what() << '\n';
        return 1;
    }
}
void recover(const rl::Vm& vm, const std::string& dir) {
    const auto path = dir + "/recovery";
    std::filesystem::create_directories(path);
    const rl::Saves disk(path, vm.contentId);
    auto old = vm.progress;
    auto newer = old;
    newer.flags.insert(2001);
    disk.progress(old);
    disk.progress(newer);
    disk.slot(0, vm.capture());
    auto later = vm.capture();
    ++later.cmp;
    later.autoModeLocked = true;
    later.fromBadEnd = true;
    later.history = {{"speaker", "first line\nsecond line", "voice1"}, {"", "next line", ""}};
    const std::string stamp = "2026-11-29 08:09:10";
    disk.slot(0, later, stamp);
    std::string timestamp;
    const auto latest = disk.slot(0, &timestamp);
    if (!disk.progress()->flags.count(2001) || !latest || latest->cmp != later.cmp ||
        timestamp != stamp ||
        !latest->autoModeLocked || !latest->fromBadEnd || latest->history.size() != 2 ||
        latest->history[0].speaker != later.history[0].speaker ||
        latest->history[0].text != later.history[0].text ||
        latest->history[0].voice != later.history[0].voice ||
        latest->history[1].text != later.history[1].text)
        throw std::runtime_error("newest save was not selected");
    std::ofstream(path + "/global.tmp") << "interrupted before commit";
    std::ofstream(path + "/slot0.tmp") << "interrupted before commit";
    std::filesystem::resize_file(path + "/global.1", 88);
    std::filesystem::resize_file(path + "/slot0.1", 88);
    const auto restored = disk.progress();
    const auto slot = disk.slot(0, &timestamp);
    if (!restored || restored->flags != old.flags || restored->read != old.read ||
        restored->labels != old.labels || restored->bonuses != old.bonuses ||
        !slot || slot->cmp != vm.session.cmp || !timestamp.empty())
        throw std::runtime_error("previous complete save was not recovered");

    // Reuse both files after a failed save, including a write shorter than
    // the preceding generation in the same file.
    disk.progress(newer);
    disk.slot(0, later);
    auto shorter = old;
    shorter.read.clear();
    disk.progress(shorter);
    disk.slot(0, vm.capture());
    if (disk.progress()->read != shorter.read || disk.progress()->flags != shorter.flags ||
        disk.slot(0)->cmp != vm.session.cmp)
        throw std::runtime_error("reused save generation did not become current");
    std::filesystem::resize_file(path + "/global.0", 88);
    std::filesystem::resize_file(path + "/slot0.0", 88);
    if (disk.progress()->flags != newer.flags || disk.progress()->read != newer.read ||
        disk.slot(0)->cmp != later.cmp)
        throw std::runtime_error("reused save generation did not recover after interruption");

    for (int n = 1; n < rl::Saves::manualCount; ++n) {
        if (disk.slot(n)) throw std::runtime_error("unused manual slot is populated");
        auto manual = vm.capture();
        manual.cmp = n;
        disk.slot(n, manual);
    }
    if (disk.slot(rl::Saves::autoSlot)) throw std::runtime_error("manual save changed the automatic slot");
    disk.slot(rl::Saves::autoSlot, later, stamp);
    disk.slot(rl::Saves::autoSlot, vm.capture(), "2026-11-29 08:10:30");
    std::filesystem::resize_file(path + "/auto.1", 88);
    const auto automatic = disk.slot(rl::Saves::autoSlot, &timestamp);
    if (!automatic || automatic->cmp != later.cmp || timestamp != stamp)
        throw std::runtime_error("automatic save did not recover after interruption");
    for (int n = 1; n < rl::Saves::manualCount; ++n) {
        const auto manual = disk.slot(n);
        if (!manual || manual->cmp != n) throw std::runtime_error("manual slots were not independent");
    }
    std::filesystem::resize_file(path + "/slot8.0", 88);
    bool rejected = false;
    try { disk.slot(8); }
    catch (const std::runtime_error&) { rejected = true; }
    if (!rejected) throw std::runtime_error("unreadable slot was reported as empty");
}
}

int main(int argc, char** argv) {
    if (argc == 5 && std::string_view(argv[1]) == "--check-ima") return checkIma(argv[2], argv[3], argv[4]);
    if (argc != 5) {
        std::cerr << "usage: replay CHAPTERS TRACE CHECKPOINT|--full SCRATCH\n";
        return 2;
    }
    int action = 0;
    try {
        const std::string scratchParent = argv[4];
        std::filesystem::create_directories(scratchParent);
        std::string scratch = scratchParent + "/run-XXXXXX";
        if (!mkdtemp(scratch.data())) throw std::runtime_error("cannot create replay scratch directory");
        rl::Vm vm(argv[1]);
        const bool full = std::string_view(argv[3]) == "--full";
        size_t peak = 0;
        rl::Saves saves(scratch, vm.contentId), checkpoint(scratch + "/checkpoint", vm.contentId);
        std::map<std::string, rl::Session> choiceCheckpoints;
        std::ifstream trace(argv[2]);
        if (!trace) throw std::runtime_error("missing trace");
        std::string row;
        int steps = 0;
        bool allKeys = false, trueEnding = false;
        std::set<std::string> extrasCompleted;
        while (std::getline(trace, row)) {
            ++action;
            const auto fields = rl::split(row, '\t');
            const auto& cmd = fields[0];
            const auto number = [&](int i) { return std::stoi(fields.at(i)); };
            if (cmd == "start") vm.start(fields.at(1), fields.at(2), fields.size() == 4 && number(3) != 0);
            else if (cmd == "choose") vm.choose(number(1));
            else if (cmd == "locked") {
                bool refused = false;
                try { vm.choose(number(1)); }
                catch (const std::runtime_error& e) { refused = std::string(e.what()) == "choice is locked"; }
                if (!refused) throw std::runtime_error("expected a locked choice");
            } else if (cmd == "save-choice") {
                if (vm.event.kind != rl::Event::ChoiceMenu ||
                    !choiceCheckpoints.emplace(fields.at(1), vm.capture()).second)
                    throw std::runtime_error("invalid choice checkpoint");
            } else if (cmd == "load-choice") {
                vm.load(choiceCheckpoints.at(fields.at(1)));
            } else if (cmd == "assert-keys") {
                int keys = 0;
                for (int key = 1; key <= 20; ++key) keys += vm.progress.flags.count(key);
                if (keys != number(1)) throw std::runtime_error("wrong number of keys");
                allKeys = keys == 20;
            } else if (cmd == "assert-end") {
                if (vm.event.kind != rl::Event::End || vm.session.script != fields.at(1) ||
                    vm.event.destination != fields.at(2) ||
                    (vm.session.script == "scenario07_last" && !vm.progress.flags.count(71)))
                    throw std::runtime_error("unexpected ending state");
                if (vm.event.destination == "title") {
                    if (vm.session.script == "scenario07_last") trueEnding = true;
                    if (vm.session.script.rfind("extra", 0) == 0) extrasCompleted.insert(vm.session.script);
                }
            } else if (cmd == "secret-mode") {
                if (number(1)) vm.progress.flags.insert(1025);
                else vm.progress.flags.erase(1025);
            } else if (cmd == "assert-label") {
                if (vm.progress.labels.at(fields.at(1)) != number(2))
                    throw std::runtime_error("unexpected label read state");
            } else if (cmd == "save") {
                saves.slot(number(1), vm.capture());
                saves.progress(vm.progress);
            } else if (cmd == "load") vm.load(saves.slot(number(1)).value());
            else if (cmd == "restart") {
                peak = std::max(peak, vm.chapterPeak);
                saves.progress(vm.progress);
                vm = rl::Vm(argv[1]);
                vm.progress = saves.progress().value();
            } else if (cmd == "chart") {
                const auto& id = fields.at(1);
                const int chartRow = number(2), chartCol = number(3);
                // Exercise a nonempty S state separately from the organic recording.
                rl::Vm probe(argv[1]);
                probe.progress = vm.progress;
                auto session = vm.capture();
                session.flags.insert(777);
                probe.load(std::move(session));
                probe.activate(id, chartRow, chartCol);
                if (!probe.session.flags.empty() || !probe.session.history.empty() || probe.progress.flags != vm.progress.flags ||
                    probe.progress.read != vm.progress.read || probe.progress.labels != vm.progress.labels)
                    throw std::runtime_error("chart jump did not preserve C and reset S");
                vm.activate(id, chartRow, chartCol);
            } else if (cmd == "checkpoint") {
                checkpoint.progress(vm.progress);
                auto entry = vm.capture();
                entry.history.clear();
                checkpoint.slot(0, entry);
            } else if (cmd == "step" || cmd == "step-full") {
                vm.step();
                ++steps;
                if (vm.session.history.size() > rl::historyCapacity ||
                    (vm.event.kind == rl::Event::Dialogue && (vm.session.history.empty() ||
                        vm.session.history.back().text != vm.event.text ||
                        vm.session.history.back().voice != vm.event.voice)))
                    throw std::runtime_error("dialogue history did not follow the replay");
                const auto actual = snapshot(vm, cmd == "step");
                const auto& expected = fields.at(1);
                if (actual != expected) {
                    const auto mismatch = std::mismatch(actual.begin(), actual.end(), expected.begin(), expected.end());
                    std::cerr << "First divergence at " << vm.session.script << ':' << vm.session.pc + 1
                              << ", step " << steps << ", JSON byte " << mismatch.first - actual.begin()
                              << "\nexpected " << expected << "\nactual   " << actual << '\n';
                    return 1;
                }
            } else throw std::runtime_error("unknown action: " + cmd);
        }
        if (!trace.eof() || !steps || (full && (!allKeys || !trueEnding || extrasCompleted.size() != 5)))
            throw std::runtime_error("incomplete replay");
        if (full) {
            rl::Vm chart(argv[1]);
            chart.start("scenario01_start", "教程");
            chart.session.flags.insert(777);
            const auto before = chart.session.pc;
            const auto link = chart.nodes.at(1);
            if (chart.clickable(link)) throw std::runtime_error("unvisited chart link was enabled");
            chart.progress.labels[link.label] = 1;
            if (chart.activate(link.chart, link.row, link.col) != "C01_01" ||
                chart.session.pc != before || !chart.session.flags.count(777))
                throw std::runtime_error("chart navigation unexpectedly restarted the story");
        }
        recover(vm, scratch);
        testLayout();
        if (!full) {
            std::filesystem::create_directories(argv[3]);
            for (const std::string name : {"global", "slot0"}) {
                std::filesystem::copy_file(scratch + "/checkpoint/" + name + ".0",
                    std::string(argv[3]) + "/" + name + ".0", std::filesystem::copy_options::overwrite_existing);
            }
        }
        std::filesystem::remove_all(scratch);
        std::cout << steps << " TS/C++ stops matched, "
                  << (full ? "20 keys, true ending and 5 extras, " : "chart C/S reset, ")
                  << "slot/global recovery and Chinese wrapping passed, chapter buffer peak "
                  << std::max(peak, vm.chapterPeak) << " bytes\n";
    } catch (const std::exception& error) {
        std::cerr << "Replay action " << action << ": " << error.what() << '\n';
        return 1;
    }
}
