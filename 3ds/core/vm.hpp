#pragma once
#include <array>
#include <cstdint>
#include <map>
#include <set>
#include <string>
#include <string_view>
#include <vector>

namespace rl {
enum class Op : uint8_t {
#define OP(name, schema) name,
#include "ops.def"
#undef OP
    Count
};

struct Chapter {
    std::string name;
    std::vector<uint8_t> bytes;
    std::vector<uint32_t> strings, positions;
    std::map<std::string, int> labels;
    uint32_t stringBase = 0;

    Chapter() = default;
    Chapter(const std::string& dir, const std::string& name);
    Op op(int line) const;
    int arg(int line, int index) const;
    int choices(int line) const;
    std::string str(int line, int index) const;
    std::string_view string(uint32_t index) const;
    size_t residentBytes() const;
};

struct Bust {
    int kind = 0, character = -1, sprite = -1, x = 0, y = 0, yAuto = 0, rotation = 0;
    int scale = 100, alpha = 100, layer = -1, hasFace = 0, items = 0, hasAnim = 0;
    std::array<int, 5> face{};
    std::array<int, 4> anim{};
    template<class Self, class F> static void fields(Self& s, F f) {
        f(s.kind, s.character, s.sprite, s.x, s.y, s.yAuto, s.rotation, s.scale,
          s.alpha, s.layer, s.hasFace, s.items, s.hasAnim);
        for (auto& n : s.face) f(n);
        for (auto& n : s.anim) f(n);
    }
};
struct Stage {
    int bg = -1, red = 0, green = 0, blue = 0, wipe = 0, wipeColor = 0, wipeDuration = 0;
    int bgm = -1, playing = 0, volume = 1, bgmFx = -1, seFx = -1, voiceFx = -1, quake = 0;
    int window = 0, message = 0, baseColor = 0, secret = 0, speakerColor = 0;
    std::string speaker;
    std::array<Bust, 10> slots{};
    template<class Self, class F> static void fields(Self& s, F f) {
        f(s.bg, s.red, s.green, s.blue, s.wipe, s.wipeColor, s.wipeDuration, s.bgm,
          s.playing, s.volume, s.bgmFx, s.seFx, s.voiceFx, s.quake, s.window,
          s.message, s.baseColor, s.secret, s.speakerColor);
        for (auto& bust : s.slots) Bust::fields(bust, f);
    }
};
struct HistoryEntry {
    std::string speaker, text, voice;
};
constexpr size_t historyCapacity = 50;
struct Session {
    std::string script, chart, saveLabel, date = "none";
    int pc = -1, resume = 0, cmp = 0;
    bool autosave = false, autoModeLocked = false, fromBadEnd = false;
    std::set<int> flags;
    Stage stage;
    std::vector<HistoryEntry> history;
};
struct Progress {
    std::set<int> flags, trophies;
    std::set<std::string> bonuses;
    std::map<std::string, int> labels;
    std::map<std::string, std::set<int>> read;
};
struct Effect {
    std::string type;
    std::vector<int> args;
    std::string target;
};
struct Choice {
    std::string text, condition;
    bool locked = false, done = false;
    std::vector<std::array<int, 2>> keys;
};
struct Event {
    enum Kind { Dialogue, ChoiceMenu, Wait, End, Movie, Credits, Bonus, AutoMode } kind = End;
    std::string speaker, text, voice, channel, wait;
    std::string movie, bonusScript, destination;
    int bonusSpeed = 0;
    int color = 0, duration = 0, voiceFx = -1;
    bool read = false, limited = false, autoModeEnabled = false;
    std::vector<Choice> options;
    std::vector<Effect> effects;
};
struct ChartNode {
    std::string chart, script, label;
    int row = 0, col = 0;
    std::vector<std::pair<std::string, int>> badges;
};
class Vm {
    std::string directory;
    Chapter chapter;
    bool waiting = false, ended = false, wasRead = false;
    std::string voice, channel;
    void open(const std::string& script);
    void visit(int pos);
    void jump(int pos);
    int resolve(const std::string& label) const;
public:
    explicit Vm(const std::string& dir);
    Progress progress;
    Session session;
    Event event;
    std::vector<ChartNode> nodes;
    std::string contentId;
    size_t chapterPeak = 0;
    bool clickable(const ChartNode& node) const;
    std::string activate(const std::string& id, int row, int col);
    void start(const std::string& script, const std::string& label, bool fromBadEnd = false);
    void load(Session saved);
    Session capture() const;
    void choose(int index);
    const Event& step();
    std::string nextVoice() const;
};
std::vector<std::string> split(std::string_view line, char delimiter);
}
