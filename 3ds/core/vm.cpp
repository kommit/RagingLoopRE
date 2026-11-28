#include "vm.hpp"
#include <algorithm>
#include <fstream>
#include <stdexcept>

namespace rl {
namespace {
Choice choice(std::string text, std::string condition, const Progress& progress) {
    Choice result{std::move(text), std::move(condition), false, false, {}};
    if (result.condition.empty() || result.condition == "-1") return result;
    const auto tokens = split(result.condition, '&');
    for (const auto& token : tokens) {
        if (token.size() < 2 || (token[0] != 'd' && token[0] != 'f')) continue;
        const bool held = progress.flags.count(std::stoi(token.substr(1)));
        if (token[0] == 'd' && held) {
            result.done = true;
            return result;
        }
        if (token[0] == 'f' && !held) {
            result.locked = true;
            break;
        }
    }
    for (const auto& token : tokens) {
        if (token.size() < 2 || token[0] != 'f') continue;
        const int key = std::stoi(token.substr(1));
        if (key < 100) result.keys.push_back({key, int(progress.flags.count(key))});
    }
    return result;
}
}

Vm::Vm(const std::string& dir) : directory(dir) {
    std::ifstream manifest(dir + "/content.id");
    if (!(manifest >> contentId) || contentId.size() != 64 ||
        contentId.find_first_not_of("0123456789abcdef") != std::string::npos)
        throw std::runtime_error("invalid content.id");
    std::ifstream chart(dir + "/chart.tsv");
    std::string line;
    while (std::getline(chart, line)) {
        const auto cols = split(line, '\t');
        if (cols.size() < 5 || cols.size() % 2 == 0 || cols[3].empty())
            throw std::runtime_error("invalid chart.tsv");
        ChartNode node{cols[0], cols[3], cols[4], std::stoi(cols[1]), std::stoi(cols[2]), {}};
        for (size_t i = 5; i < cols.size(); i += 2) node.badges.emplace_back(cols[i], std::stoi(cols[i + 1]));
        nodes.push_back(std::move(node));
    }
    if (nodes.empty()) throw std::runtime_error("missing chart.tsv");
}

void Vm::open(const std::string& script) {
    if (chapter.name != script) {
        // Release the previous chapter before allocating the next one.
        chapter = {};
        chapter = Chapter(directory, script);
        chapterPeak = std::max(chapterPeak, chapter.residentBytes());
    }
    session.script = script;
}
bool Vm::clickable(const ChartNode& node) const {
    const auto found = progress.labels.find(node.label);
    return node.script != "-" && found != progress.labels.end() && found->second > 0;
}
std::string Vm::activate(const std::string& id, int row, int col) {
    for (const auto& node : nodes) {
        if (node.chart == id && node.row == row && node.col == col && clickable(node)) {
            if (node.script.front() == '@') return node.script.substr(1);
            start(node.script, node.label);
            return {};
        }
    }
    throw std::runtime_error("chart node is locked or missing");
}
int Vm::resolve(const std::string& label) const {
    const auto target = chapter.labels.find(label);
    if (target == chapter.labels.end()) throw std::runtime_error("missing label " + chapter.name + ":" + label);
    return target->second;
}
void Vm::visit(int pos) {
    const auto label = chapter.str(pos, 0);
    if (label.empty()) return;
    if (chapter.arg(pos, 1)) session.chart = label;
    if (chapter.arg(pos, 2)) session.saveLabel = label;
    auto& read = progress.labels[label];
    read = std::max(read, progress.flags.count(1025) ? 2 : 1);
}
void Vm::jump(int pos) {
    visit(pos);
    session.pc = pos - 1;
}
void Vm::start(const std::string& script, const std::string& label, bool fromBadEnd) {
    session = {};
    session.fromBadEnd = fromBadEnd;
    waiting = ended = wasRead = false;
    voice.clear();
    channel.clear();
    open(script);
    session.resume = label.empty() ? 0 : resolve(label);
    if (!label.empty()) jump(session.resume);
}
Session Vm::capture() const {
    Session saved = session;
    saved.pc = saved.resume;
    return saved;
}
void Vm::load(Session saved) {
    open(saved.script);
    if (saved.resume < 0 || saved.resume >= static_cast<int>(chapter.positions.size()))
        throw std::runtime_error("save position out of range");
    session = std::move(saved);
    waiting = ended = wasRead = false;
    voice.clear();
    channel.clear();
    const int at = session.resume;
    if (chapter.op(at) == Op::MesSta) {
        for (int i = at - 1; i >= std::max(0, at - 20); --i) {
            const auto op = chapter.op(i);
            if (op == Op::MesEnd || op == Op::L || op == Op::Select || op == Op::SelectLimited) break;
            if (op == Op::MesName) {
                session.stage.speaker = chapter.str(i, 0);
                session.stage.speakerColor = chapter.arg(i, 1);
                break;
            }
        }
    }
    session.pc = at - 1;
}
void Vm::choose(int index) {
    if (!waiting || index < 0 || index >= static_cast<int>(event.options.size()))
        throw std::runtime_error("no such pending choice");
    if (event.options[index].locked) throw std::runtime_error("choice is locked");
    session.cmp = index;
    waiting = false;
}
std::string Vm::nextVoice() const {
    if (waiting || ended) return {};
    for (int i = session.pc + 1; i < static_cast<int>(chapter.positions.size()) && i <= session.pc + 64; ++i) {
        switch (chapter.op(i)) {
        case Op::MesSta: return chapter.str(i, 0);
        case Op::Jump: case Op::JumpC: case Op::JumpF: case Op::If: case Op::Else:
        case Op::Select: case Op::SelectLimited: case Op::End: return {};
        default: break;
        }
    }
    return {};
}
const Event& Vm::step() {
    if (waiting) throw std::runtime_error("choose before stepping");
    if (ended) { event.effects.clear(); return event; }
    if (chapter.name.empty()) throw std::runtime_error("no chapter loaded");
    event = {};
    session.flags.erase(1026);
    auto& stage = session.stage;
    const auto effect = [&](const char* type, std::initializer_list<int> args = {}, std::string target = {}) {
        event.effects.push_back({type, args, std::move(target)});
    };
    const auto finish = [&]() -> const Event& {
        ended = true;
        stage.slots[0] = {};
        event.kind = Event::End;
        event.destination = session.fromBadEnd ? "endlist" : "title";
        return event;
    };
    for (int count = 0; count < 100'000; ++count) {
        const int line = ++session.pc;
        if (line == static_cast<int>(chapter.positions.size())) break;
        try {
            const auto op = chapter.op(line);
            const auto a = [&](int n) { return chapter.arg(line, n); };
            const auto str = [&](int n) { return chapter.str(line, n); };
            const auto bust = [&]() -> Bust& { return stage.slots.at(a(0)); };
            const auto activeBust = [&]() -> Bust* {
                const int slot = a(0);
                return slot >= 0 && static_cast<size_t>(slot) < stage.slots.size() && stage.slots[slot].kind
                    ? &stage.slots[slot] : nullptr;
            };
            switch (op) {
            case Op::Text: case Op::EndIf: case Op::Analytics: case Op::Ret:
            case Op::ImgFace: case Op::Flash: break;
            case Op::L: visit(line); session.autosave = true; break;
            case Op::data: session.date = str(0); break;
            case Op::Save: session.autosave = true; break;
            case Op::Jump: jump(a(0)); break;
            case Op::JumpC: if (session.cmp == a(0)) jump(a(1)); break;
            case Op::JumpF: {
                const auto script = str(0), label = str(1);
                open(script);
                jump(resolve(label));
                break;
            }
            case Op::If: {
                const int opId = a(0), rhs = a(1), cmp = session.cmp;
                if (opId < 0 || opId > 2) throw std::runtime_error("invalid compare operator");
                if (!(opId == 0 ? cmp == rhs : opId == 1 ? cmp >= rhs : cmp <= rhs)) session.pc = a(2);
                break;
            }
            case Op::Else: session.pc = a(0); break;
            case Op::FlagCON:
                progress.flags.insert(a(0));
                if (progress.flags.count(56) && [&] {
                    for (int f = 27; f < 56; ++f) if (!progress.flags.count(f)) return false;
                    return true;
                }()) progress.flags.insert(57);
                break;
            case Op::FlagCOFF: progress.flags.erase(a(0)); break;
            case Op::FlagSON: session.flags.insert(a(0)); break;
            case Op::FlagSOFF: session.flags.erase(a(0)); break;
            case Op::CmpC: session.cmp = progress.flags.count(a(0)); break;
            case Op::CmpS: session.cmp = session.flags.count(a(0)); break;
            case Op::CmpP: session.cmp = 100; break;
            case Op::MesName: stage.speaker = str(0); stage.speakerColor = a(1); break;
            case Op::MesColor: stage.baseColor = a(0); break;
            case Op::MesType: stage.message = a(0); break;
            case Op::MesWin:
                stage.window = a(0);
                if (stage.window >= 0 && stage.window <= 3) stage.secret = stage.window % 2;
                break;
            case Op::MesSta:
                session.resume = line;
                wasRead = !progress.read[session.script].insert(line).second;
                voice = str(0);
                channel = str(1);
                break;
            case Op::MesEnd:
                event.kind = Event::Dialogue;
                event.speaker = std::move(stage.speaker);
                stage.speaker.clear();
                event.color = stage.speakerColor;
                event.text = str(0);
                event.voice = std::move(voice);
                voice.clear();
                event.channel = std::move(channel);
                channel.clear();
                event.voiceFx = stage.voiceFx;
                event.read = wasRead;
                if (session.history.empty() || session.history.back().speaker != event.speaker ||
                    session.history.back().text != event.text || session.history.back().voice != event.voice) {
                    if (session.history.size() == historyCapacity) session.history.erase(session.history.begin());
                    session.history.push_back({event.speaker, event.text, event.voice});
                }
                if (session.autosave) effect("auto_save_requested");
                session.autosave = false;
                return event;
            case Op::Select: case Op::SelectLimited:
                session.resume = line;
                event.kind = Event::ChoiceMenu;
                event.limited = op == Op::SelectLimited;
                for (int i = 0; i < chapter.choices(line); ++i)
                    event.options.push_back(choice(str(2 * i), str(2 * i + 1), progress));
                waiting = true;
                return event;
            case Op::BgColor: stage.red = a(0); stage.green = a(1); stage.blue = a(2); break;
            case Op::ImgBack: stage.bg = a(0); break;
            case Op::ImgBackOff: stage.bg = -1; break;
            case Op::WipeOut: case Op::WipeIn: case Op::Wait:
                event.kind = Event::Wait;
                if (op == Op::Wait) {
                    stage.speaker.clear();
                    if (a(0) <= 0) break;
                    event.wait = "wait";
                    event.duration = a(0);
                    event.color = -1;
                } else {
                    stage.wipe = op == Op::WipeOut;
                    stage.wipeColor = a(0);
                    stage.wipeDuration = a(1);
                    if (a(1) <= 0) break;
                    event.wait = stage.wipe ? "wipe_out" : "wipe_in";
                    event.duration = a(1);
                    event.color = a(0);
                }
                return event;
            case Op::ImgBustAdv: case Op::ImgBustXY:
                bust() = {};
                bust().kind = 1;
                bust().character = a(1);
                bust().x = a(2);
                bust().y = a(3);
                if (op == Op::ImgBustAdv) effect("bust_enter", {a(0), a(1), a(4), a(5), a(6)});
                else bust().rotation = a(4);
                break;
            case Op::ImgBust:
                bust() = {};
                bust().kind = 1;
                bust().character = a(1);
                bust().x = a(2);
                bust().yAuto = 1;
                bust().rotation = a(3);
                break;
            case Op::ImgBustOff: bust() = {}; break;
            case Op::ImgBustOffAdv:
                bust() = {};
                effect("bust_exit", {a(0), a(1), a(2), a(3)});
                break;
            case Op::ImgScale: if (bust().kind) bust().scale = a(1); break;
            case Op::ImgAlpha: if (bust().kind) bust().alpha = a(1); break;
            case Op::ImgFaceAdv:
                if (bust().kind) {
                    bust().hasFace = 1;
                    bust().face = {a(1), a(2), a(3), a(4), a(5)};
                }
                break;
            case Op::ImgItem:
                if (bust().kind && a(1) >= 0 && a(1) <= 10) {
                    const int mask = 1 << a(1);
                    bust().items = (bust().items & ~mask) | (a(2) ? mask : 0);
                }
                break;
            case Op::ImgAnim:
                if (bust().kind) {
                    bust().hasAnim = 1;
                    bust().anim = {a(1), a(2), a(3), a(4)};
                }
                break;
            case Op::MoveTo:
                if (auto* b = activeBust()) { b->x = a(2); b->y = a(3); }
                effect("tween_move", {a(0), a(1), a(2), a(3)});
                break;
            case Op::FadeTo:
                if (auto* b = activeBust()) b->alpha = a(3) * 100;
                effect("tween_fade", {a(0), a(1), a(3)});
                break;
            case Op::RotateTo:
                if (auto* b = activeBust()) b->rotation = a(3);
                effect("tween_rotate", {a(0), a(1), a(3)});
                break;
            case Op::LayerTo:
                if (auto* b = activeBust()) b->layer = a(1);
                break;
            case Op::SpriteStudioOn: bust() = {}; bust().kind = 2; bust().sprite = a(1); break;
            case Op::SpriteStudioOff: if (bust().kind == 2) bust() = {}; break;
            case Op::Quake: effect("quake_once", {a(0)}); break;
            case Op::QuakeStart: stage.quake = a(0); effect("quake_start", {a(0)}); break;
            case Op::QuakeStop: stage.quake = 0; effect("quake_stop"); break;
            case Op::Bgm: {
                const int id = a(0) < 0 ? stage.bgm : a(0);
                if (id >= 0) {
                    stage.bgm = id;
                    stage.playing = stage.volume = 1;
                    effect("bgm_play", {id});
                }
                break;
            }
            case Op::BgmStop: stage.playing = 0; effect("bgm_stop"); break;
            case Op::BgmOut:
                stage.playing = stage.volume = 0;
                effect("bgm_fade_out", {a(0)});
                break;
            case Op::BgmIn:
                stage.playing = stage.bgm >= 0;
                stage.volume = 1;
                effect("bgm_fade_in", {a(0)});
                break;
            case Op::SoundEffect: {
                auto target = str(0);
                if (target == "Voice") stage.voiceFx = a(1);
                else if (target == "BGM") stage.bgmFx = a(1);
                else if (target == "SE") stage.seFx = a(1);
                effect("sound_effect", {a(1)}, std::move(target));
                break;
            }
            case Op::Se: effect("se_play", {a(0)}); break;
            case Op::Vib: effect("vibrate"); break;
            case Op::Trophy: progress.trophies.insert(a(0)); effect("trophy_unlock", {a(0)}); break;
            case Op::Movie:
                stage.playing = 0;
                event.kind = Event::Movie;
                event.movie = str(0);
                return event;
            case Op::Staff:
                event.kind = Event::Credits;
                return event;
            case Op::Bonus:
                event.kind = Event::Bonus;
                event.bonusScript = str(0);
                event.bonusSpeed = a(1);
                event.voice = str(2);
                event.channel = str(3);
                if (!event.bonusScript.empty()) progress.bonuses.insert(event.bonusScript);
                return event;
            case Op::FlagMesAuto:
                session.autoModeLocked = a(0) != 0;
                event.kind = Event::AutoMode;
                event.autoModeEnabled = session.autoModeLocked;
                return event;
            case Op::End: return finish();
            case Op::Unsupported: throw std::runtime_error("unsupported #" + str(0));
            case Op::Count: throw std::runtime_error("invalid opcode");
            }
        } catch (const std::exception& error) {
            throw std::runtime_error(chapter.name + ":" + std::to_string(line + 1) + ": " + error.what());
        }
    }
    if (session.pc != static_cast<int>(chapter.positions.size()))
        throw std::runtime_error(session.script + ":" + std::to_string(session.pc + 1) + " instruction limit exceeded");
    return finish();
}
}
