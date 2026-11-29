#include "audio.hpp"
#include "frontend.hpp"
#include "movie.hpp"
#include "save.hpp"
#include "visuals.hpp"
#include <3ds.h>
#include <citro2d.h>
#include <ctime>
#include <fstream>
#include <stdexcept>
#include <sys/stat.h>

namespace {
#ifdef RL_FULL_MEDIA
const std::string base = "sdmc:/3ds/RagingLoopFull";
constexpr bool fullMedia = true;
#else
const std::string base = "sdmc:/3ds/RagingLoopSample";
constexpr bool fullMedia = false;
#endif
constexpr int pageRows = 7;
constexpr int advanceY = 207;
constexpr int footerChartEnd = 104, footerActionEnd = 212;
constexpr int listRows = 5, listY = 38, listPitch = 33;
constexpr int historyBottom = listY + listRows * listPitch, historyHeight = historyBottom - listY;
constexpr int historyPadding = 6, historyLinePitch = 16, historyGap = 3;
constexpr float dialogueDepth = 0.98f;
constexpr int dialogueTop = 154, dialogueBottom = 232, portraitWidth = 70;
constexpr int dialogueX = portraitWidth + 8, dialogueWidth = 400 - dialogueX - 16;
constexpr int dialoguePitch = 16, upperPageRows = 4;
constexpr int saveTop = 34, saveBottom = 230, saveHeight = 54, savePitch = 60, saveRows = 5;
constexpr int mapLeft = 12, mapRight = 388, mapTop = 8, mapBottom = 196;
constexpr int nodeWidth = 106, nodeHeight = 44, nodePitchX = 120, nodePitchY = 56;

void box(int x, int y, int w, int h, uint32_t color) {
    C2D_DrawRectSolid(x, y, 0.1f, w, h, color);
}

class Player {
    static std::string resolveContent(bool romfs) {
        if (romfs && std::ifstream("romfs:/content.id")) return "romfs:";
        return base + "/data";
    }
    std::string content;
    rl::Vm vm;
    rl::Saves slots;
    rl::Saves checkpoint;
    Font font;
    StageView stage;
    Audio audio;
    Movie movie;
    FrontendData ui;
    std::set<std::pair<std::string, int>> included;
    std::vector<rl::TextLine> pages;
    struct HistoryLine { rl::TextLine speaker, text; };
    struct HistoryPreview {
        std::array<HistoryLine, 2> lines;
        bool voiced;
        int top = 0;
        int lineCount() const { return lines[1].speaker.empty() && lines[1].text.empty() ? 1 : 2; }
        int height() const { return 30 + (lineCount() - 1) * historyLinePitch; }
    };
    std::vector<HistoryPreview> historyPreviews;
    std::vector<int> historyStops{0};
    rl::HistoryEntry historyTail;
    std::vector<std::vector<rl::TextLine>> choices;
    struct Hit { int top, bottom, option; };
    std::vector<Hit> hits;
    u64 waitUntil = 0, previousFrame = 0, maxFrame = 0;
    uint32_t minLinearFree, initialLinearFree;
    uint32_t applicationPeak = 0;
    int page = 0, selected = 0, saveSlot = 0, chartFocus = 0;
    int historyOffset = 0, replayedHistory = -1, historyTouchY = -1, historyTouchIndex = -1;
    float historyScroll = 0, historyDragStart = 0;
    bool historyDragged = false;
    bool chartOpen = false, finished = false, paused = false, atTitle = false;
    enum class Speed { Normal, Auto, Read };
    enum class Menu {
        Title, Main, NewGame, Chapters, Chart, History, HistoryLine, Saves, SaveActions, Overwrite,
        ExtrasHub, Endings, Extras, Voices, Gallery, Image, Keys, Key, BonusFilm
    };
    struct Panel {
        Menu menu;
        int row = 0;
        std::string value;
        float scroll = 0, mapX = 0, mapY = 0;
    };
    struct Row { std::string name; std::string status; bool enabled = true; };
    std::vector<Panel> panels;
    std::vector<Row> rows;
    std::vector<const rl::ChartNode*> chapterNodes;
    int chartWidth = 0, chartHeight = 0;
    std::vector<rl::TextLine> panelText, cinema;
    struct SlotCard {
        rl::TextLine location;
        std::string timestamp;
        bool present = false, unreadable = false;
    };
    std::array<std::optional<SlotCard>, rl::Saves::manualCount + 1> slotCards;
    Speed speed = Speed::Normal;
    u64 nextAdvance = 0;
    float cinemaOffset = 0, cinemaSpeed = 0;
    bool exit = false, replaying = false;
    std::string notice;
    enum class SlotTone { Hint, Success, Error };
    struct SlotMessage { std::string text; SlotTone tone = SlotTone::Hint; };
    SlotMessage slotToast;
    SlotTone noticeTone = SlotTone::Hint;
    u64 slotToastUntil = 0;
    aptHookCookie hook{};

    const rl::Event& event() const { return vm.event; }
    bool fullUi() const { return fullMedia && !ui.chapters.empty(); }
    float dialogueScale() const { return font.hasNative14() ? 1.f : 14.f / 16.f; }
    int dialogueRows() const { return fullUi() ? upperPageRows : pageRows; }
    bool pausable() const {
        return !atTitle && !finished && (event().kind == rl::Event::Dialogue || event().kind == rl::Event::ChoiceMenu);
    }
    void saveProgress() { slots.progress(vm.progress); }
    void mark(const std::string& message, SlotTone tone = SlotTone::Hint) { notice = message; noticeTone = tone; }
    static std::string slotName(int slot) {
        return slot == rl::Saves::autoSlot ? "自动存档" : "栏位" + std::to_string(slot + 1);
    }
    static uint32_t slotColor(SlotTone tone, uint32_t accent) {
        if (tone == SlotTone::Success) return rgba(134, 227, 163);
        if (tone == SlotTone::Error) return rgba(255, 145, 145);
        return accent;
    }
    static std::string timestampNow() {
        const auto now = std::time(nullptr);
        const auto* local = now > 0 ? std::localtime(&now) : nullptr;
        char text[20]{};
        if (local && std::strftime(text, sizeof(text), "%Y-%m-%d %H:%M:%S", local) == 19) return text;
        return {};
    }
    static SlotCard describeSlot(const rl::Session& entry, const std::string& timestamp) {
        auto location = rl::utf8(!entry.saveLabel.empty() ? entry.saveLabel : !entry.chart.empty() ? entry.chart : entry.script);
        if (location.size() > 5) {
            location.resize(4);
            location += U'…';
        }
        return {std::move(location), timestamp, true, false};
    }
    SlotCard readSlotCard(int slot) const {
        try {
            std::string timestamp;
            if (const auto entry = slots.slot(slot, &timestamp)) return describeSlot(*entry, timestamp);
        } catch (const std::runtime_error&) {
            return {{}, {}, false, true};
        }
        return {};
    }
    const SlotCard& slotCard(int slot) {
        auto& card = slotCards[slot];
        if (!card) card = readSlotCard(slot);
        return *card;
    }
    void refreshSlotCards() {
        for (int slot = 0; slot < static_cast<int>(slotCards.size()); ++slot) slotCards[slot] = readSlotCard(slot);
    }
    std::optional<int> latestSaveSlot() {
        std::optional<int> bestTimestamped, bestLegacy;
        std::string bestTime;
        for (int index = 0; index < static_cast<int>(slotCards.size()); ++index) {
            const int slot = gridSlot(index);
            const auto& card = slotCard(slot);
            if (!card.present) continue;
            if (card.timestamp.size() == 19) {
                if (!bestTimestamped || card.timestamp > bestTime) {
                    bestTimestamped = slot;
                    bestTime = card.timestamp;
                }
            } else if (!bestLegacy) {
                bestLegacy = slot;
            }
        }
        return bestTimestamped ? bestTimestamped : bestLegacy;
    }
    void announceSlot(const std::string& message, u64 now, SlotTone tone = SlotTone::Hint) {
        slotToast = {message, tone};
        slotToastUntil = now + (SYSCLOCK_ARM11 / 2) * 3;
    }
    rl::TextLine ellipsize(rl::TextLine text, int pixels) const {
        int width = font.width(text);
        if (width <= pixels) return text;
        const rl::TextLine ending = U"…";
        const int remaining = pixels - font.width(ending);
        while (width > remaining && !text.empty()) {
            width -= font.width(rl::TextLine(1, text.back()));
            text.pop_back();
        }
        return text + ending;
    }
    void centered(std::string_view text, int x, int y, uint32_t color, float depth = 0.5f) const {
        const auto line = rl::utf8(text);
        font.draw(line, x - font.width(line) / 2, y, color, 1.f, depth);
    }
    void drawActionLabel(std::string_view label, int center, uint32_t white) const {
        constexpr int radius = 10, gap = 5;
        const auto text = rl::utf8(label);
        const int left = center - (2 * radius + gap + font.width(text)) / 2;
        C2D_DrawCircleSolid(left + radius, 223, 0.3f, radius, white);
        centered("A", left + radius, 215, rgba(15, 21, 30));
        font.draw(text, left + 2 * radius + gap, 215, white);
    }
    void drawPlaybackFooter(uint32_t white, uint32_t accent) const {
        constexpr int center = (footerChartEnd + footerActionEnd) / 2;
        if (event().kind == rl::Event::ChoiceMenu) {
            drawActionLabel("确认", center, white);
        } else if (speed == Speed::Read) {
            for (const int x : {center - 14, center + 2})
                C2D_DrawTriangle(x, 214, accent, x + 12, 223, accent, x, 232, accent, 0.5f);
        } else if (speed == Speed::Auto) {
            centered("AUTO", center, 215, accent);
        } else {
            drawActionLabel("继续", center, white);
        }
    }
    void drawBanner(const SlotMessage& message, uint32_t accent) const {
        const auto line = ellipsize(rl::utf8(message.text), 356);
        const int width = font.width(line);
        const int left = (400 - width) / 2;
        C2D_DrawRectSolid(left - 12, 7, 0.97f, width + 24, 26, rgba(12, 18, 28, 216));
        font.draw(line, left, 11, slotColor(message.tone, accent), 1.f, 0.99f);
    }
    void playMode(Speed next, u64 now) {
        if (vm.session.autoModeLocked) return;
        speed = next;
        if (speed == Speed::Read) audio.cancelVoice();
        schedule(now);
    }
    void schedule(u64 now) {
        if (speed == Speed::Auto && !audio.voiceIdle()) { nextAdvance = 0; return; }
        const size_t first = page * dialogueRows();
        const size_t last = std::min(first + dialogueRows(), pages.size());
        size_t letters = 0;
        for (size_t i = first; i < last; ++i) letters += pages[i].size();
        const int delay = speed == Speed::Auto ? 450 + 44 * std::min<size_t>(letters, 45) : 55;
        nextAdvance = now + static_cast<u64>(delay) * (SYSCLOCK_ARM11 / 1000);
    }
    void roll(const std::string& name, float rate) {
        std::ifstream text(content + "/cinema/" + name);
        if (!text) throw std::runtime_error("missing cinema text " + name);
        cinema.clear();
        std::string line;
        while (std::getline(text, line)) {
            const auto wrapped = font.wrap(line, 288);
            cinema.insert(cinema.end(), wrapped.begin(), wrapped.end());
        }
        cinemaOffset = 0;
        cinemaSpeed = rate;
    }
    void show(u64 requested) {
        const auto& e = event();
        if (!fullMedia && !included.count({vm.session.script, vm.session.pc + 1})) {
            finished = true;
            audio.cancelVoice();
            return;
        }
        const auto now = svcGetSystemTick();
        waitUntil = 0;
        page = selected = 0;
        choices.clear();
        pages.clear();
        cinema.clear();
        notice.clear();
        if (fullUi() && e.kind == rl::Event::Dialogue && speed == Speed::Read && !e.read) speed = Speed::Normal;
        stage.set(vm.session.stage, e, now);
        if (fullMedia && e.kind == rl::Event::Movie && movie.open(content, e.movie, audio.available)) {
            audio.reset();
        } else {
            audio.state(vm.session.stage, e, requested, speed != Speed::Read);
            audio.prefetch(vm.nextVoice());
        }
        if (e.kind == rl::Event::Dialogue)
            pages = font.wrap(e.text, fullUi() ? static_cast<int>(dialogueWidth / dialogueScale()) : 288);
        if (fullUi()) {
            historyTouchY = -1;
            replayedHistory = -1;
            refreshHistory();
        }
        if (e.kind == rl::Event::ChoiceMenu) {
            for (const auto& o : e.options) choices.push_back(font.wrap(o.text, 230));
        }
        if (e.kind == rl::Event::Wait)
            waitUntil = now + static_cast<u64>(e.duration) * (SYSCLOCK_ARM11 / 10);
        if (fullUi()) {
            if (e.kind == rl::Event::AutoMode) speed = e.autoModeEnabled ? Speed::Auto : Speed::Normal;
            if (e.kind == rl::Event::ChoiceMenu || e.kind == rl::Event::Movie ||
                e.kind == rl::Event::Credits || e.kind == rl::Event::Bonus)
                speed = vm.session.autoModeLocked ? Speed::Auto : Speed::Normal;
            if (e.kind == rl::Event::Credits) roll("credit", 27);
            if (e.kind == rl::Event::Bonus) roll(e.bonusScript, std::max(24, e.bonusSpeed * 2));
        }
        if (e.kind == rl::Event::End) {
            finished = true;
            if (fullUi()) {
                saveProgress();
                enterTitle(now, false);
                if (e.destination == "endlist") {
                    push(Menu::ExtrasHub);
                    push(Menu::Endings);
                }
            }
        }
        schedule(now);
        minLinearFree = std::min(minLinearFree, linearSpaceFree());
        applicationPeak = std::max(applicationPeak, osGetMemRegionUsed(MEMREGION_APPLICATION));
    }
    void step(u64 now, bool allowAutoSave = true) {
        audio.cancelVoice();
        const auto keys = vm.progress.flags;
        const auto bonuses = vm.progress.bonuses.size();
        const auto& e = vm.step();
        const bool changed = vm.progress.flags != keys || vm.progress.bonuses.size() != bonuses;
        const bool requested = fullUi() && allowAutoSave && e.kind == rl::Event::Dialogue &&
            std::any_of(e.effects.begin(), e.effects.end(), [](const rl::Effect& effect) {
                return effect.type == "auto_save_requested";
            });
        if (requested) {
            try {
                saveProgress();
                const auto entry = vm.capture();
                const auto timestamp = timestampNow();
                slots.slot(rl::Saves::autoSlot, entry, timestamp);
                slotCards[rl::Saves::autoSlot] = describeSlot(entry, timestamp);
            } catch (const std::runtime_error&) {
                announceSlot("自动存档失败", svcGetSystemTick(), SlotTone::Error);
            }
        } else if (changed) saveProgress();
        show(now);
    }
    void proceed(u64 now) {
        if (finished) return;
        if (event().kind == rl::Event::Dialogue && (page + 1) * dialogueRows() < static_cast<int>(pages.size())) {
            ++page;
            schedule(now);
        } else if (!fullMedia && vm.session.script == "scenario02_victim" && vm.session.pc + 1 == 14721) {
            finished = true;
            audio.cancelVoice();
            saveProgress();
        } else if (event().kind != rl::Event::ChoiceMenu) step(now);
    }
    void choose(int option, u64 now) {
        if (option < 0 || option >= static_cast<int>(event().options.size())) return;
        selected = option;
        if (event().options[option].locked) { mark("缺少所需钥匙"); return; }
        vm.choose(option);
        step(now);
    }
    void load(int slot, u64 now) {
        std::optional<rl::Session> saved;
        std::string timestamp;
        try {
            saved = slots.slot(slot, &timestamp);
        } catch (const std::runtime_error&) {
            if (!fullUi()) throw;
            slotCards[slot] = SlotCard{{}, {}, false, true};
            reportSlot("读取失败", now, SlotTone::Error);
            return;
        }
        if (!saved) {
            slotCards[slot] = SlotCard{};
            reportSlot("EMPTY", now, SlotTone::Error);
            return;
        }
        slotCards[slot] = describeSlot(*saved, timestamp);
        vm.load(*saved);
        audio.reset();
        if (fullUi()) {
            atTitle = false;
            panels.clear();
            resetHistory();
            speed = saved->autoModeLocked ? Speed::Auto : Speed::Normal;
            if (slot != rl::Saves::autoSlot) saveSlot = slot;
        }
        finished = false;
        step(now, false);
        reportSlot(fullUi() ? "读取自" + slotName(slot) : "已读取", svcGetSystemTick(), SlotTone::Success);
    }
    void openChart() {
        chartOpen = true;
        chartFocus = 0;
        for (size_t i = 0; i < vm.nodes.size(); ++i) {
            if (vm.nodes[i].label == "Ｑ．是否追寻惨叫声") chartFocus = i;
        }
        notice.clear();
    }
    void jump(int node, u64 now) {
        const auto& n = vm.nodes.at(node);
        if (!vm.clickable(n)) { mark("尚未到达这个节点"); return; }
        vm.activate(n.chart, n.row, n.col);
        audio.reset();
        finished = chartOpen = false;
        step(now);
        saveProgress();
    }
    void start(const std::string& script, const std::string& label, u64 now, bool ending = false) {
        atTitle = false;
        audio.reset();
        panels.clear();
        resetHistory();
        finished = false;
        speed = Speed::Normal;
        vm.start(script, label, ending);
        step(now);
    }
    void enterTitle(u64 now, bool playOp) {
        atTitle = true;
        finished = false;
        replaying = false;
        waitUntil = 0;
        nextAdvance = 0;
        speed = Speed::Normal;
        pages.clear();
        choices.clear();
        cinema.clear();
        panels.clear();
        notice.clear();
        resetHistory();
        refreshSlotCards();
        stage.setTitle(now);
        push(Menu::Title);
        audio.reset();
        if (!playOp || !movie.open(content, "OP", audio.available)) audio.playBgm(17);
    }
    void reportSlot(const std::string& message, u64 now, SlotTone tone) {
        if (fullUi() && panels.empty()) announceSlot(message, now, tone);
        else mark(message, tone);
    }
    void save(int slot, u64 now) {
        if (!pausable()) { reportSlot("请在台词或选项处存档", now, SlotTone::Error); return; }
        auto entry = vm.capture();
        if (!fullUi()) entry.history.clear();
        const auto timestamp = fullUi() ? timestampNow() : "";
        try {
            saveProgress();
            slots.slot(slot, entry, timestamp);
        } catch (const std::runtime_error&) {
            if (!fullUi()) throw;
            reportSlot("保存失败", svcGetSystemTick(), SlotTone::Error);
            return;
        }
        if (!panels.empty()) {
            panels.clear();
            schedule(svcGetSystemTick());
        }
        saveSlot = slot;
        slotCards[slot] = describeSlot(entry, timestamp);
        reportSlot(fullUi() ? "保存至" + slotName(slot) : "已保存", svcGetSystemTick(), SlotTone::Success);
    }
    std::string currentChapter() const {
        for (const auto& node : vm.nodes)
            if (node.script == vm.session.script && node.label == vm.session.chart) return node.chart;
        return {};
    }
    const char* group(Menu menu) const {
        switch (menu) {
        case Menu::Endings: return "ending";
        case Menu::Extras: return "extra";
        case Menu::Voices: return "bonus";
        case Menu::Gallery: return "gallery";
        default: return "key";
        }
    }
    bool unlocked(Menu menu, const FrontendData::Item& item) const {
        if (menu == Menu::Extras) return vm.progress.flags.count(71);
        if (menu == Menu::Voices)
            return vm.progress.flags.count(71) || vm.progress.flags.count(75) || vm.progress.bonuses.count(item.id);
        return vm.progress.flags.count(std::stoi(item.id));
    }
    const rl::HistoryEntry& history(int index) const {
        return vm.session.history.at(index);
    }
    int historyLimit() const { return static_cast<int>(historyStops.size()) - 1; }
    int historyTarget() const { return historyStops[historyLimit() - historyOffset]; }
    int historyMaxScroll() const { return historyStops.back(); }
    static void animateScroll(float& current, float target, u64 elapsed) {
        if (current == target) return;
        const float seconds = std::min(0.1, elapsed / double(SYSCLOCK_ARM11));
        current += (target - current) * (1.f - std::exp(-28.f * seconds));
        if (std::abs(target - current) < 0.3f) current = target;
    }
    static int scrollTarget(int index, int pitch, int item, int viewport, int total) {
        return std::clamp(index * pitch + (item - viewport) / 2, 0, std::max(0, total - viewport));
    }
    static int saveScroll(int row) {
        return scrollTarget(row / 2, savePitch, saveHeight, saveBottom - saveTop, (saveRows - 1) * savePitch + saveHeight);
    }
    void followChart(Panel& p, u64 elapsed, bool immediate = false) {
        if (chapterNodes.empty()) return;
        const auto& node = *chapterNodes[p.row];
        const int x = scrollTarget(node.col, nodePitchX, nodeWidth, mapRight - mapLeft, chartWidth);
        const int y = scrollTarget(node.row, nodePitchY, nodeHeight, mapBottom - mapTop, chartHeight);
        const int list = firstRow() * listPitch;
        if (immediate) {
            p.mapX = x;
            p.mapY = y;
            p.scroll = list;
        } else {
            animateScroll(p.mapX, x, elapsed);
            animateScroll(p.mapY, y, elapsed);
            animateScroll(p.scroll, list, elapsed);
        }
    }
    HistoryPreview previewHistory(int index) const {
        const auto& entry = history(index);
        HistoryPreview preview{{}, !entry.voice.empty()};
        size_t name = rl::utf8(entry.speaker).size();
        const auto label = entry.speaker.empty() ? entry.text : entry.speaker + "  " + entry.text;
        const int width = font.hasNative14() ? (preview.voiced ? 246 : 286) : (preview.voiced ? 262 : 300);
        const auto lines = font.wrap(label, width);
        for (size_t i = 0; i < std::min(lines.size(), preview.lines.size()); ++i) {
            const size_t split = std::min(name, lines[i].size());
            preview.lines[i] = {lines[i].substr(0, split), lines[i].substr(split)};
            name -= split;
        }
        return preview;
    }
    void resetHistory() {
        historyOffset = 0;
        historyScroll = 0;
        historyPreviews.clear();
        historyStops.assign(1, 0);
    }
    void refreshHistory() {
        const auto& entries = vm.session.history;
        if (entries.empty()) { resetHistory(); return; }
        const auto& tail = entries.back();
        if (historyPreviews.size() == entries.size()) {
            if (tail.speaker == historyTail.speaker && tail.text == historyTail.text && tail.voice == historyTail.voice)
                return;
            // At capacity, the VM replaces the oldest record with the new line.
            historyPreviews.erase(historyPreviews.begin());
        }
        for (size_t i = historyPreviews.size(); i < entries.size(); ++i) historyPreviews.push_back(previewHistory(i));
        historyTail = tail;
        int top = 0;
        for (auto& row : historyPreviews) {
            row.top = top;
            top += row.height() + historyGap;
        }
        const int maxScroll = std::max(0, top - historyGap - historyHeight);
        historyStops.clear();
        for (const auto& row : historyPreviews) {
            if (row.top >= maxScroll) break;
            historyStops.push_back(row.top);
        }
        historyStops.push_back(maxScroll);
        historyOffset = std::min(historyOffset, historyLimit());
        historyScroll = std::clamp(historyScroll, 0.f, static_cast<float>(maxScroll));
    }
    int historyHit(int y, float scroll) const {
        const int pixel = y - listY + std::lround(scroll);
        for (int i = 0; i < static_cast<int>(historyPreviews.size()); ++i) {
            const auto& row = historyPreviews[i];
            if (pixel >= row.top && pixel < row.top + row.height()) return i;
        }
        return -1;
    }
    void seekHistory(float pixels) {
        auto stop = std::lower_bound(historyStops.begin(), historyStops.end(), pixels);
        if (stop == historyStops.end() || (stop != historyStops.begin() && pixels - *(stop - 1) < *stop - pixels))
            --stop;
        historyOffset = historyLimit() - (stop - historyStops.begin());
    }
    bool updateHistory(u32 keys, u32 held, touchPosition touch, u64 now) {
        if (keys & (KEY_UP | KEY_DOWN)) {
            historyOffset = std::clamp(historyOffset + (keys & KEY_UP ? 1 : -1), 0, historyLimit());
            return true;
        }
        if (keys & (KEY_DLEFT | KEY_DRIGHT)) {
            seekHistory(historyTarget() + (keys & KEY_DLEFT ? -historyHeight : historyHeight));
            return true;
        }
        if (keys & KEY_TOUCH) {
            if (touch.px < 12 || touch.px >= 308 || touch.py < listY || touch.py >= historyBottom)
                return false;
            historyTouchY = touch.py;
            historyDragStart = historyScroll;
            historyTouchIndex = historyHit(touch.py, historyScroll);
            historyDragged = false;
            return true;
        }
        if (historyTouchY < 0) return false;
        if (held & KEY_TOUCH) {
            historyDragged |= std::abs(int(touch.py) - historyTouchY) >= 8;
            if (historyDragged) {
                historyScroll = std::clamp(historyDragStart + historyTouchY - touch.py, 0.f,
                    static_cast<float>(historyMaxScroll()));
                seekHistory(historyScroll);
            }
            return true;
        }
        historyTouchY = -1;
        if (!historyDragged && historyTouchIndex >= 0 && historyTouchIndex < static_cast<int>(historyPreviews.size()) &&
            !history(historyTouchIndex).voice.empty()) {
            replayedHistory = historyTouchIndex;
            audio.replayVoice(history(replayedHistory).voice, now);
            schedule(now);
        }
        return true;
    }
    void refresh() {
        rows.clear();
        chapterNodes.clear();
        chartWidth = chartHeight = 0;
        if (panels.empty()) return;
        const auto& p = panels.back();
        switch (p.menu) {
        case Menu::Title: {
            const auto latest = latestSaveSlot();
            rows = {{"继续游戏", latest ? slotName(*latest) : "无存档", bool(latest)},
                    {"新游戏", ""},
                    {"读取存档", ""},
                    {"流程图", ""},
                    {"附赠与鉴赏", ""},
                    {"退出程序", ""}};
            break;
        }
        case Menu::Main:
            rows = {{"返回剧情", "", !finished}, {"从头开始", ""}, {"流程图", ""}, {"日志", ""},
                    {"存档管理", ""}, {"自动播放", speed == Speed::Auto ? "开启" : "关闭", !vm.session.autoModeLocked},
                    {"钥匙", ""}, {"结局一览", ""}, {"番外", ""}, {"声优感言", ""}, {"画廊", ""},
                    {"暴露模式", !vm.progress.flags.count(71) ? "锁定" :
                        vm.progress.flags.count(1025) ? "开启" : "关闭", bool(vm.progress.flags.count(71))},
                    {"返回标题", ""}, {"退出程序", ""}};
            break;
        case Menu::NewGame:
            if (atTitle) rows = {{"从开端开始", ""}, {"从教程开始", ""}};
            else rows = {{"返回", ""}, {"从开端开始", ""}, {"从教程开始", ""}};
            break;
        case Menu::ExtrasHub: {
            int keyCount = 0, endingCount = 0;
            for (int k = 1; k <= 20; ++k) keyCount += vm.progress.flags.count(k);
            for (const auto& item : ui.items("ending")) endingCount += unlocked(Menu::Endings, item);
            rows = {{"播放 OP", ""},
                    {"钥匙", std::to_string(keyCount) + "/20"},
                    {"结局一览", std::to_string(endingCount) + "/" + std::to_string(ui.items("ending").size())},
                    {"番外", vm.progress.flags.count(71) ? "" : "锁定", bool(vm.progress.flags.count(71))},
                    {"声优感言", ""},
                    {"画廊", ""},
                    {"暴露模式", !vm.progress.flags.count(71) ? "锁定" :
                        vm.progress.flags.count(1025) ? "开启" : "关闭", bool(vm.progress.flags.count(71))}};
            break;
        }
        case Menu::Chapters:
            for (size_t i = 0; i < ui.chapters.size(); ++i) {
                const auto& c = ui.chapters[i];
                const bool enabled = i == 0 || vm.progress.labels.count(c.entry);
                rows.push_back({enabled ? c.title : c.id, enabled ? (c.id == currentChapter() ? "当前" : "") : "锁定", enabled});
            }
            break;
        case Menu::Chart:
            for (const auto& node : vm.nodes) {
                if (node.chart != p.value) continue;
                chapterNodes.push_back(&node);
                chartWidth = std::max(chartWidth, node.col * nodePitchX + nodeWidth);
                chartHeight = std::max(chartHeight, node.row * nodePitchY + nodeHeight);
                const auto id = std::to_string(node.row + 1) + "." + std::to_string(node.col + 1) + " ";
                const bool enabled = vm.clickable(node);
                std::string state = !enabled ? "锁定" : vm.session.chart == node.label ? "当前" :
                    node.script.front() == '@' ? "章节" : "";
                if (enabled && !node.badges.empty()) {
                    const auto& badge = node.badges.front();
                    state = (vm.progress.flags.count(badge.second) ? "+" : "-") + std::to_string(badge.second);
                }
                rows.push_back({id + (enabled ? node.label : "尚未到达"), state, enabled});
            }
            break;
        case Menu::History:
            rows.resize(vm.session.history.size());
            break;
        case Menu::SaveActions: {
            const int slot = selectedManagedSlot();
            const auto& card = slotCard(slot);
            rows = {{"保存", "", slot != rl::Saves::autoSlot && pausable()},
                    {"读取", "", card.present || card.unreadable}};
            break;
        }
        case Menu::Overwrite:
            rows = {{"覆盖", ""}, {"取消", ""}};
            break;
        case Menu::Endings: case Menu::Extras: case Menu::Voices: case Menu::Gallery: case Menu::Keys:
            for (const auto& item : ui.items(group(p.menu))) {
                const bool enabled = unlocked(p.menu, item);
                rows.push_back({p.menu == Menu::Keys && !enabled ? "KEY/" + item.id : item.title,
                    enabled ? "" : "锁定", enabled});
            }
            break;
        default: break;
        }
    }
    static int gridSlot(int index) { return index == 0 ? rl::Saves::autoSlot : index - 1; }
    const Panel& saveGrid() const {
        return *std::find_if(panels.rbegin(), panels.rend(), [](const Panel& p) { return p.menu == Menu::Saves; });
    }
    int selectedManagedSlot() const { return gridSlot(saveGrid().row); }
    static bool saveSubmenu(Menu menu) {
        return menu == Menu::SaveActions || menu == Menu::Overwrite;
    }
    void openSaves() {
        refreshSlotCards();
        push(Menu::Saves);
        int targetSlot = saveSlot;
        if (atTitle) {
            if (const auto latest = latestSaveSlot()) targetSlot = *latest;
        }
        const int row = targetSlot == rl::Saves::autoSlot ? 0 : targetSlot + 1;
        panels.back().row = row;
        panels.back().scroll = saveScroll(row);
    }
    void push(Menu menu, std::string value = {}) {
        historyTouchY = -1;
        if (speed == Speed::Read) speed = Speed::Normal;
        panels.push_back({menu, 0, std::move(value)});
        refresh();
        if (menu == Menu::Title && !rows.empty()) panels.back().row = rows[0].enabled ? 0 : 1;
        if (menu == Menu::SaveActions) {
            const auto first = std::find_if(rows.begin(), rows.end(), [](const Row& row) { return row.enabled; });
            if (first != rows.end()) panels.back().row = first - rows.begin();
        }
        if (menu == Menu::Chapters)
            for (int i = 0; i < static_cast<int>(ui.chapters.size()); ++i)
                if (ui.chapters[i].id == currentChapter()) panels.back().row = i;
        if (menu == Menu::Chart) {
            for (int i = 0; i < static_cast<int>(chapterNodes.size()); ++i)
                if (chapterNodes[i]->script == vm.session.script && chapterNodes[i]->label == vm.session.chart)
                    panels.back().row = i;
            followChart(panels.back(), 0, true);
        }
        if (menu == Menu::History && !rows.empty()) {
            auto& p = panels.back();
            p.scroll = historyTarget();
            const int bottom = p.scroll + historyHeight;
            for (int i = 0; i < static_cast<int>(historyPreviews.size()); ++i) {
                const auto& row = historyPreviews[i];
                if (row.top + row.height() > bottom) break;
                p.row = i;
            }
        }
        notice.clear();
    }
    void pop(u64 now) {
        if (panels.empty()) return;
        const auto menu = panels.back().menu;
        if (menu == Menu::Image) {
            if (atTitle) stage.setTitle(now);
            else stage.set(vm.session.stage, event(), now);
        }
        if (menu == Menu::BonusFilm) cinema.clear();
        if (replaying && (menu == Menu::HistoryLine || menu == Menu::BonusFilm)) {
            audio.cancelVoice();
            replaying = false;
            if (menu == Menu::BonusFilm && atTitle) audio.playBgm(17);
        }
        panels.pop_back();
        refresh();
        schedule(now);
        notice.clear();
    }
    void confirm(u64 now) {
        const auto p = panels.back();
        if (p.row < 0 || p.row >= static_cast<int>(rows.size())) return;
        if (p.menu == Menu::SaveActions) {
            const int slot = selectedManagedSlot();
            if (p.row == 1) {
                if (rows[1].enabled) load(slot, now);
                else reportSlot("EMPTY", now, SlotTone::Error);
            } else if (rows[0].enabled) {
                if (slotCard(slot).present || slotCard(slot).unreadable) push(Menu::Overwrite, "覆盖" + slotName(slot) + "？");
                else save(slot, now);
            }
            return;
        }
        if (p.menu == Menu::Overwrite) {
            if (p.row == 0) save(selectedManagedSlot(), now);
            else pop(now);
            return;
        }
        if (!rows[p.row].enabled) { mark(p.menu == Menu::Title ? "暂无存档记录" : "尚未解锁"); return; }
        if (p.menu == Menu::Title) {
            switch (p.row) {
            case 0:
                if (const auto slot = latestSaveSlot()) load(*slot, now);
                break;
            case 1: push(Menu::NewGame); break;
            case 2: openSaves(); break;
            case 3: push(Menu::Chapters); break;
            case 4: push(Menu::ExtrasHub); break;
            case 5: exit = true; break;
            }
            return;
        }
        if (p.menu == Menu::ExtrasHub) {
            switch (p.row) {
            case 0:
                if (movie.open(content, "OP", audio.available)) audio.reset();
                break;
            case 1: push(Menu::Keys); break;
            case 2: push(Menu::Endings); break;
            case 3: push(Menu::Extras); break;
            case 4: push(Menu::Voices); break;
            case 5: push(Menu::Gallery); break;
            case 6:
                if (!vm.progress.flags.erase(1025)) vm.progress.flags.insert(1025);
                saveProgress();
                refresh();
                break;
            }
            return;
        }
        if (p.menu == Menu::Main) {
            switch (p.row) {
            case 0: pop(now); break;
            case 1: push(Menu::NewGame); break;
            case 2: push(Menu::Chapters); break;
            case 3: push(Menu::History); break;
            case 4: openSaves(); break;
            case 5:
                playMode(speed == Speed::Auto ? Speed::Normal : Speed::Auto, now);
                refresh();
                break;
            case 6: push(Menu::Keys); break;
            case 7: push(Menu::Endings); break;
            case 8: push(Menu::Extras); break;
            case 9: push(Menu::Voices); break;
            case 10: push(Menu::Gallery); break;
            case 11:
                if (!vm.progress.flags.erase(1025)) vm.progress.flags.insert(1025);
                saveProgress();
                refresh();
                break;
            case 12:
                saveProgress();
                enterTitle(now, false);
                break;
            case 13: exit = true; break;
            }
            return;
        }
        if (p.menu == Menu::NewGame) {
            if (atTitle) start("scenario01_start", ui.chapters.at(p.row == 0 ? 1 : 0).entry, now);
            else if (!p.row) pop(now);
            else start("scenario01_start", ui.chapters.at(p.row == 1 ? 1 : 0).entry, now);
            return;
        }
        if (p.menu == Menu::Chapters) { push(Menu::Chart, ui.chapters.at(p.row).id); return; }
        if (p.menu == Menu::Chart) {
            const auto& node = *chapterNodes.at(p.row);
            const auto next = vm.activate(node.chart, node.row, node.col);
            if (!next.empty()) {
                panels.back() = {Menu::Chart, 0, next};
                refresh();
                return;
            }
            atTitle = false;
            audio.reset();
            panels.clear();
            resetHistory();
            speed = Speed::Normal;
            finished = false;
            step(now);
            saveProgress();
            return;
        }
        if (p.menu == Menu::History) {
            panelText = font.wrap(history(p.row).text, 285);
            push(Menu::HistoryLine, std::to_string(p.row));
            return;
        }
        const auto& item = ui.items(group(p.menu)).at(p.row);
        switch (p.menu) {
        case Menu::Endings: start("gameover", item.detail, now, true); break;
        case Menu::Extras: start(item.id, "", now); break;
        case Menu::Voices:
            if (atTitle) audio.reset();
            roll(item.id, 48);
            replaying = true;
            audio.replayVoice(item.id, now);
            push(Menu::BonusFilm, item.title);
            break;
        case Menu::Gallery: {
            rl::Stage picture;
            picture.bg = std::stoi(item.detail);
            stage.set(picture, {}, now);
            push(Menu::Image, item.title);
            break;
        }
        case Menu::Keys:
            panelText = font.wrap(item.detail, 285);
            push(Menu::Key, item.title);
            break;
        default: break;
        }
    }
    int firstRow() const {
        return std::clamp(panels.back().row - listRows / 2, 0,
            std::max(0, static_cast<int>(rows.size()) - listRows));
    }
    bool tickRoll(u64 elapsed) {
        cinemaOffset += cinemaSpeed * std::min(0.1, elapsed / double(SYSCLOCK_ARM11));
        return cinemaOffset >= cinema.size() * 22.f + 145.f && audio.voiceIdle();
    }
    void updatePanel(u32 keys, u32 repeat, touchPosition touch, u64 now, u64 elapsed) {
        const auto menu = panels.back().menu;
        if ((keys & (KEY_B | KEY_START)) || ((keys & KEY_TOUCH) && touch.py >= advanceY && touch.px < 104)) {
            if (menu != Menu::Title && (panels.size() != 1 || !finished || menu != Menu::Main)) pop(now);
            return;
        }
        if (menu == Menu::Title && (keys & KEY_L)) {
            openSaves();
            return;
        }
        if (menu == Menu::Saves) {
            auto& p = panels.back();
            const auto directions = keys | repeat;
            int x = p.row % 2, y = p.row / 2;
            if (directions & KEY_LEFT) --x;
            if (directions & KEY_RIGHT) ++x;
            if (directions & KEY_UP) --y;
            if (directions & KEY_DOWN) ++y;
            const int index = std::clamp(y, 0, 4) * 2 + std::clamp(x, 0, 1);
            if (index != p.row) { p.row = index; notice.clear(); }
            animateScroll(p.scroll, saveScroll(p.row), elapsed);
            if ((keys & KEY_A) || ((keys & KEY_TOUCH) && touch.py >= advanceY &&
                touch.px >= footerChartEnd && touch.px < footerActionEnd)) {
                if (atTitle) load(gridSlot(index), now);
                else push(Menu::SaveActions, slotName(gridSlot(index)));
            }
            return;
        }
        if (menu == Menu::BonusFilm) {
            if ((keys & KEY_A) || tickRoll(elapsed)) pop(now);
            return;
        }
        if (menu == Menu::Image) { if (keys & KEY_A) pop(now); return; }
        auto& p = panels.back();
        if (menu == Menu::History && !historyPreviews.empty() && !(keys & KEY_TOUCH)) {
            const auto& row = historyPreviews[p.row];
            const int low = std::max(0, row.top + row.height() - historyHeight);
            const int high = std::min(row.top, historyMaxScroll());
            animateScroll(p.scroll, std::clamp(p.scroll, float(low), float(high)), elapsed);
        }
        if (menu == Menu::HistoryLine || menu == Menu::Key) {
            const int maxPage = std::max(0, static_cast<int>(panelText.size()) - 1) / pageRows;
            if (keys & (KEY_DOWN | KEY_RIGHT)) p.row = std::min(maxPage, p.row + 1);
            if (keys & (KEY_UP | KEY_LEFT)) p.row = std::max(0, p.row - 1);
            if (menu == Menu::HistoryLine &&
                ((keys & KEY_A) || ((keys & KEY_TOUCH) && touch.py >= advanceY && touch.px >= 104))) {
                const auto& h = history(std::stoi(p.value));
                if (!h.voice.empty()) {
                    replaying = true;
                    audio.replayVoice(h.voice, now);
                }
            }
            return;
        }
        const int n = rows.size();
        if (!n) return;
        const auto directions = menu == Menu::Chart ? keys | repeat : keys;
        const int delta = (directions & KEY_UP) ? -1 : (directions & KEY_DOWN) ? 1 :
            (directions & KEY_LEFT) ? -listRows : (directions & KEY_RIGHT) ? listRows : 0;
        if (delta) { p.row = std::clamp(p.row + delta, 0, n - 1); notice.clear(); }
        const int chartOffset = std::lround(p.scroll);
        if (menu == Menu::Chart) followChart(p, elapsed);
        if ((keys & KEY_A) || ((saveSubmenu(menu) || menu == Menu::Title) && (keys & KEY_TOUCH) && touch.py >= advanceY &&
            touch.px >= footerChartEnd && touch.px < footerActionEnd)) confirm(now);
        else if ((keys & KEY_TOUCH) && touch.px >= 12 && touch.px < 308 &&
                 touch.py >= listY && touch.py < listY + listRows * listPitch) {
            const int index = menu == Menu::History ? historyHit(touch.py, p.scroll) :
                menu == Menu::Chart ? (touch.py - listY + chartOffset) / listPitch : firstRow() + (touch.py - listY) / listPitch;
            if (index >= 0 && index < n) { p.row = index; confirm(now); }
        }
    }
    std::string panelTitle() const {
        const auto& p = panels.back();
        switch (p.menu) {
        case Menu::Title: return "人狼村之谜";
        case Menu::Main: return "菜单";
        case Menu::NewGame: return atTitle ? "新游戏" : "从头开始";
        case Menu::ExtrasHub: return "附赠与鉴赏";
        case Menu::Chapters: return "流程图";
        case Menu::Chart:
            for (const auto& chapter : ui.chapters) if (chapter.id == p.value) return chapter.title;
            return "流程图";
        case Menu::History: return "日志";
        case Menu::HistoryLine: return history(std::stoi(p.value)).speaker;
        case Menu::Endings: return "结局一览";
        case Menu::Extras: return "番外";
        case Menu::Voices: return "声优感言";
        case Menu::Gallery: return "画廊";
        case Menu::Keys: return "钥匙";
        default: return p.value;
        }
    }
    void drawRoll(uint32_t white) const {
        for (size_t i = 0; i < cinema.size(); ++i) {
            const float y = 183 + i * 22.f - cinemaOffset;
            if (y >= 35 && y < 187) font.draw(cinema[i], 15, y, white);
        }
    }
    bool showingSaves() const {
        return !panels.empty() && (panels.back().menu == Menu::Saves || saveSubmenu(panels.back().menu));
    }
    void drawSaveGrid(uint32_t white, uint32_t muted, uint32_t accent, uint32_t panel, uint32_t focus) const {
        const auto& grid = saveGrid();
        const int scroll = std::lround(grid.scroll);
        for (int i = 0; i < static_cast<int>(slotCards.size()); ++i) {
            const auto& card = *slotCards[gridSlot(i)];
            const int x = 10 + (i % 2) * 190, y = saveTop + (i / 2) * savePitch - scroll;
            if (y >= saveBottom || y + saveHeight <= saveTop) continue;
            const bool selected = i == grid.row;
            box(x, y, 184, saveHeight, selected ? focus : panel);
            if (selected) box(x, y, 3, saveHeight, accent);
            font.draw(slotName(gridSlot(i)), x + 9, y + 4, selected ? accent : white);
            const bool timestamped = card.timestamp.size() == 19;
            if (timestamped) {
                const auto date = rl::utf8(card.timestamp.substr(0, 10));
                const auto time = rl::utf8(card.timestamp.substr(11));
                font.draw(date, x + 175 - font.width(date), y + 4, muted);
                font.draw(time, x + 175 - font.width(time), y + 23, muted);
            }
            const auto detail = card.present ? card.location : card.unreadable ? U"读取失败" : U"EMPTY";
            const auto color = card.present ? white : card.unreadable ? slotColor(SlotTone::Error, accent) : muted;
            font.draw(detail, x + 9, y + 23, color);
        }
        const auto black = rgba(0, 0, 0);
        C2D_DrawRectSolid(0, 0, 0.7f, 400, saveTop, black);
        C2D_DrawRectSolid(0, saveBottom, 0.7f, 400, 240 - saveBottom, black);
        font.draw(atTitle ? "读取存档" : "存档管理", 14, 9, white, 1.f, 0.8f);
        constexpr int viewport = saveBottom - saveTop;
        constexpr int height = (saveRows - 1) * savePitch + saveHeight;
        box(391, saveTop, 2, viewport, panel);
        box(391, saveTop + scroll * viewport / height, 2, viewport * viewport / height, muted);
    }
    void drawSaveControls(uint32_t white, uint32_t muted) const {
        font.draw(atTitle ? "读取存档" : "存档管理", 14, 7, white);
        font.draw("B 返回", 10, 215, white);
        font.draw(atTitle ? "A 读取" : "A 选择", 116, 215, white);
        font.draw(atTitle ? "方向键 / 摇杆选择要读取的存档" : "方向键 / 摇杆选择栏位", 15, 48, white);
        if (!atTitle && selectedManagedSlot() == rl::Saves::autoSlot)
            font.draw("自动存档仅可读取", 15, 84, muted);
    }
    void drawDialogue(u64 now, uint32_t white, uint32_t muted) {
        constexpr float panelDepth = 0.93f;
        constexpr int nameX = 8, nameY = 132, nameWidth = 148, nameHeight = 20;
        C2D_DrawRectSolid(0, dialogueTop, panelDepth, 400, dialogueBottom - dialogueTop, rgba(12, 18, 28, 202));
        if (!event().speaker.empty()) {
            C2D_DrawRectSolid(nameX, nameY, panelDepth, nameWidth, nameHeight, rgba(21, 31, 47, 232));
            const auto name = font.wrap(event().speaker, static_cast<int>((nameWidth - 12) / dialogueScale())).front();
            const auto x = nameX + (nameWidth - font.width(name) * dialogueScale()) / 2;
            font.draw(name, x, nameY + 2, white, dialogueScale(), dialogueDepth);
        }
        stage.drawPortrait(now, portraitWidth, dialogueTop - 5, dialogueBottom);
        const int first = page * upperPageRows;
        const int last = std::min(first + upperPageRows, static_cast<int>(pages.size()));
        const int count = (pages.size() + upperPageRows - 1) / upperPageRows;
        if (count > 1) {
            C2D_DrawRectSolid(350, nameY, panelDepth, 42, nameHeight, rgba(21, 31, 47, 232));
            font.draw(std::to_string(page + 1) + "/" + std::to_string(count), 359, nameY + 2,
                muted, 1.f, dialogueDepth);
        }
        for (int i = first; i < last; ++i)
            font.draw(pages[i], dialogueX, dialogueTop + 6 + (i - first) * dialoguePitch,
                white, dialogueScale(), dialogueDepth);
    }
    void drawHistoryRow(const HistoryPreview& row, int y, uint32_t background, uint32_t white,
                        uint32_t voiceColor) const {
        constexpr int left = 12, right = 308, radius = 4;
        constexpr float rowDepth = 0.04f, textDepth = 0.07f;
        const int height = row.height();
        C2D_DrawRectSolid(left + radius, y, rowDepth, right - left - 2 * radius, height, background);
        C2D_DrawRectSolid(left, y + radius, rowDepth, right - left, height - 2 * radius, background);
        for (const int x : {left + radius, right - radius}) {
            C2D_DrawCircleSolid(x, y + radius, rowDepth, radius, background);
            C2D_DrawCircleSolid(x, y + height - radius, rowDepth, radius, background);
        }
        for (int i = 0; i < row.lineCount(); ++i) {
            const auto& line = row.lines[i];
            const float scale = font.hasNative14() ? 1.f : 0.85f;
            const int baseline = y + historyPadding + i * historyLinePitch;
            font.draw(line.speaker, 19, baseline, rgba(143, 206, 241), scale, textDepth);
            font.draw(line.text, 19 + font.width(line.speaker) * scale, baseline, white, scale, textDepth);
        }
        if (row.voiced) {
            constexpr std::array<int, 7> halfHeights{2, 4, 3, 6, 3, 4, 2};
            const float center = y + height / 2.f;
            for (size_t i = 0; i < halfHeights.size(); ++i) {
                const float x = 271.f + i * 3.f;
                C2D_DrawLine(x, center - halfHeights[i], voiceColor, x, center + halfHeights[i],
                    voiceColor, 1.8f, textDepth);
            }
        }
    }
    void drawHistoryList(float scroll, int selection, uint32_t white, uint32_t muted, uint32_t accent,
                         uint32_t panel, uint32_t focus) {
        // Keep the scrolling rows behind the header, footer and the two viewport margins.
        const auto mask = rgba(15, 21, 30);
        box(0, 34, 320, listY - 34, mask);
        box(0, historyBottom, 320, advanceY - historyBottom, mask);
        const int pixels = std::lround(scroll);
        for (int i = 0; i < static_cast<int>(historyPreviews.size()); ++i) {
            const auto& row = historyPreviews[i];
            const int y = listY + row.top - pixels;
            if (y >= historyBottom) break;
            if (y + row.height() <= listY) continue;
            const bool active = i == selection;
            drawHistoryRow(row, y, active ? focus : panel, white, active ? accent : muted);
        }
    }
    void drawHistory(uint32_t white, uint32_t muted, uint32_t accent, uint32_t panel, uint32_t focus) {
        font.draw("日志", 14, 7, white);
        if (historyPreviews.empty()) {
            font.draw("暂无记录", 18, 48, muted);
            return;
        }
        if (historyMaxScroll() > 0) {
            const int top = std::lround(historyScroll), bottom = top + historyHeight;
            int first = 0, last = 0;
            for (const auto& row : historyPreviews) {
                if (row.top + row.height() <= top) ++first;
                if (row.top < bottom) ++last;
            }
            font.draw(std::to_string(first + 1) + "-" + std::to_string(last) + "/" +
                std::to_string(historyPreviews.size()), 232, 9, muted);
        }
        drawHistoryList(historyScroll, audio.voiceIdle() ? -1 : replayedHistory, white, muted, accent, panel, focus);
    }
    void drawChartMap(uint32_t white, uint32_t muted, uint32_t accent) const {
        if (chapterNodes.empty()) return;
        const auto& p = panels.back();
        const auto* selected = chapterNodes[p.row];
        const int offsetX = std::lround(p.mapX), offsetY = std::lround(p.mapY);
        const auto x = [&](int col) { return mapLeft + nodeWidth / 2 + col * nodePitchX - offsetX; };
        const auto y = [&](int row) { return mapTop + nodeHeight / 2 + row * nodePitchY - offsetY; };
        const auto line = [](float ax, float ay, float bx, float by) {
            const auto color = rgba(122, 150, 181);
            C2D_DrawLine(ax, ay, color, bx, by, color, 2, 0.08f);
        };
        if (const auto found = ui.edges.find(p.value); found != ui.edges.end()) {
            for (const auto& edge : found->second) {
                const int px = x(edge.column), py = y(edge.row);
                if (px >= mapRight || px + nodePitchX < mapLeft || py >= mapBottom ||
                    py + nodePitchY < mapTop || !vm.progress.labels.count(edge.label)) continue;
                constexpr int start = nodeHeight / 2, middle = nodePitchY / 2, end = nodePitchY - start;
                if (edge.type == 1 || edge.type == 4 || edge.type == 5) line(px, py + start, px, py + end);
                if (edge.type == 2 || edge.type == 4 || edge.type == 5) {
                    if (!edge.blank) line(px, py + start, px, py + middle);
                    line(px, py + middle, px + nodePitchX, py + middle);
                }
                if (edge.type == 3) line(px, py + middle, px, py + end);
            }
        }
        for (const auto* node : chapterNodes) {
            const int left = x(node->col) - nodeWidth / 2, top = y(node->row) - nodeHeight / 2;
            if (left >= mapRight || left + nodeWidth <= mapLeft ||
                top >= mapBottom || top + nodeHeight <= mapTop) continue;
            const bool highlight = node == selected;
            const bool enabled = vm.clickable(*node);
            box(left, top, nodeWidth, nodeHeight, highlight ? rgba(95, 68, 32) : rgba(33, 52, 73));
            if (highlight) box(left, top, 3, nodeHeight, accent);
            if (!enabled) {
                centered("锁定", x(node->col), top + 13, muted);
                continue;
            }
            const auto title = font.wrap(node->label, nodeWidth - 12);
            font.draw(title.front(), left + 6, top + (title.size() > 1 ? 4 : 13), white);
            if (title.size() > 1)
                font.draw(ellipsize(title[1] + (title.size() > 2 ? U"…" : U""), nodeWidth - 12), left + 6, top + 21, white);
        }
        const auto black = rgba(0, 0, 0);
        C2D_DrawRectSolid(0, 0, 0.7f, 400, mapTop, black);
        C2D_DrawRectSolid(0, mapTop, 0.7f, mapLeft, mapBottom - mapTop, black);
        C2D_DrawRectSolid(mapRight, mapTop, 0.7f, 400 - mapRight, mapBottom - mapTop, black);
        C2D_DrawRectSolid(0, mapBottom, 0.7f, 400, 240 - mapBottom, black);
        const bool enabled = vm.clickable(*selected);
        const auto detail = ellipsize(rl::utf8(enabled ? selected->label : "尚未到达"), mapRight - mapLeft);
        font.draw(detail, mapLeft, 201, enabled ? white : muted, 1.f, 0.8f);
        if (enabled) {
            int left = mapLeft;
            for (const auto& [kind, key] : selected->badges) {
                const bool held = vm.progress.flags.count(key);
                const auto number = (key < 10 ? "0" : "") + std::to_string(key);
                const auto label = rl::utf8((kind == "lock" ? "L" : "K") + number + (held ? "+" : "-"));
                if (left + font.width(label) > mapRight) break;
                font.draw(label, left, 219, held ? accent : muted, 1.f, 0.8f);
                left += font.width(label) + 10;
            }
        }
    }
    static uint32_t statusColor(const std::string& status, uint32_t muted, uint32_t accent) {
        if (status == "当前" || status == "章节") return rgba(153, 212, 251);
        if (status == "开启" || status.front() == '+') return rgba(134, 227, 163);
        if (status == "锁定" || status.front() == '-') return rgba(255, 167, 154);
        return status == "关闭" ? muted : accent;
    }
    void drawPanel(uint32_t white, uint32_t muted, uint32_t accent, uint32_t panel, uint32_t focus) {
        const auto& p = panels.back();
        if (p.menu != Menu::Chart) {
            font.draw(font.wrap(panelTitle(), 285).front(), 14, 7,
                p.menu == Menu::HistoryLine ? rgba(143, 206, 241) : p.menu == Menu::Title ? accent : white);
            if (p.menu == Menu::Title) {
                drawActionLabel("选择", (footerChartEnd + footerActionEnd) / 2, white);
            } else {
                font.draw(saveSubmenu(p.menu) ? "B 取消" : "B 返回", 10, 215, white);
                if (saveSubmenu(p.menu)) font.draw("A 确认", 116, 215, white);
            }
        }
        if (p.menu == Menu::BonusFilm) {
            drawRoll(white);
            font.draw("A 结束", 112, 215, muted);
            return;
        }
        if (p.menu == Menu::Image) {
            font.draw("上屏显示图片", 15, 46, white);
            return;
        }
        if (p.menu == Menu::HistoryLine || p.menu == Menu::Key) {
            const int start = p.row * pageRows, end = std::min(start + pageRows, static_cast<int>(panelText.size()));
            for (int i = start; i < end; ++i) font.draw(panelText[i], 15, 41 + (i - start) * 20, white);
            if (p.menu == Menu::HistoryLine && !history(std::stoi(p.value)).voice.empty())
                font.draw("A 重播语音", 112, 215, muted);
            font.draw(std::to_string(p.row + 1) + "/" + std::to_string((panelText.size() + pageRows - 1) / pageRows),
                265, 215, muted);
            return;
        }
        if (rows.empty()) {
            font.draw("暂无记录", 15, 46, muted);
            return;
        }
        if (p.menu != Menu::Main && p.menu != Menu::Chart && !saveSubmenu(p.menu))
            font.draw(std::to_string(p.row + 1) + "/" + std::to_string(rows.size()), 248, 215, muted);
        if (p.menu == Menu::History) {
            drawHistoryList(p.scroll, p.row, white, muted, accent, panel, focus);
            return;
        }
        const bool chart = p.menu == Menu::Chart;
        const int offset = chart ? std::lround(p.scroll) : firstRow() * listPitch;
        const int first = offset / listPitch;
        const int last = std::min(first + listRows + (offset % listPitch != 0), static_cast<int>(rows.size()));
        for (int i = first; i < last; ++i) {
            const auto& row = rows[i];
            const int y = listY + i * listPitch - offset;
            box(12, y, 296, listPitch - 3, p.row == i ? focus : panel);
            if (p.row == i) box(12, y, 3, listPitch - 3, accent);
            const int indent = chart ? 6 * std::min(chapterNodes[i]->col, 7) : 0;
            const auto status = rl::utf8(row.status);
            const int statusWidth = font.width(status);
            const int width = 278 - indent - (status.empty() ? 0 : statusWidth + 10);
            const auto text = font.wrap(row.name, width);
            const auto color = row.enabled ? white : muted;
            font.draw(text.front(), 20 + indent, y + (text.size() > 1 ? 0 : 5), color);
            if (text.size() > 1)
                font.draw(ellipsize(text[1] + (text.size() > 2 ? U"…" : U""), width), 20 + indent, y + 14, color);
            if (!status.empty()) font.draw(status, 298 - statusWidth, y + 6, statusColor(row.status, muted, accent));
        }
        if (chart) {
            const auto background = rgba(15, 21, 30);
            C2D_DrawRectSolid(0, 0, 0.7f, 320, 34, panel);
            C2D_DrawRectSolid(0, 34, 0.7f, 320, listY - 34, background);
            C2D_DrawRectSolid(0, historyBottom, 0.7f, 320, advanceY - historyBottom, background);
            C2D_DrawRectSolid(0, advanceY, 0.7f, 320, 33, panel);
            C2D_DrawRectSolid(0, advanceY, 0.8f, footerChartEnd, 33, focus);
            font.draw(font.wrap(panelTitle(), 285).front(), 14, 7, white, 1.f, 0.85f);
            font.draw("B 返回", 10, 215, white, 1.f, 0.85f);
            font.draw(std::to_string(p.row + 1) + "/" + std::to_string(rows.size()), 248, 215, muted, 1.f, 0.85f);
        }
    }
    static void lifecycle(APT_HookType hook, void* context) {
        auto& p = *static_cast<Player*>(context);
        if (hook == APTHOOK_ONSUSPEND || hook == APTHOOK_ONSLEEP) {
            p.paused = true;
            p.audio.pause(true);
            p.movie.pause(true);
        } else if (hook == APTHOOK_ONRESTORE || hook == APTHOOK_ONWAKEUP) {
            p.paused = false;
            p.previousFrame = 0;
            p.audio.pause(false);
            p.movie.pause(false);
        }
    }
public:
    explicit Player(uint32_t baseline, bool romfs)
        : content(resolveContent(romfs)), vm(content), slots(base + "/saves", vm.contentId),
          checkpoint(content + "/checkpoint", vm.contentId), font(content), stage(content),
          audio(content), ui(content), minLinearFree(linearSpaceFree()), initialLinearFree(baseline) {
        const auto existing = slots.progress();
        if (!fullMedia) {
            std::ifstream file(content + "/stops.tsv");
            std::string script;
            int line;
            while (file >> script >> line) included.emplace(script, line);
            if (included.empty()) throw std::runtime_error("missing stops.tsv");
            vm.progress = existing ? *existing : checkpoint.progress().value();
            vm.load(checkpoint.slot(0).value());
            step(svcGetSystemTick(), false);
        } else if (std::ifstream(base + "/boot-checkpoint")) {
            vm.progress = existing ? *existing : checkpoint.progress().value();
            vm.load(checkpoint.slot(0).value());
            step(svcGetSystemTick(), false);
        } else {
            if (existing) vm.progress = *existing;
            enterTitle(svcGetSystemTick(), true);
        }
        aptHook(&hook, lifecycle, this);
    }
    ~Player() { aptUnhook(&hook); }
    bool exiting() const { return exit; }
    void finalize() {
        saveProgress();
        std::ofstream out(base + "/metrics.tsv");
        audio.metrics(out);
        movie.metrics(out);
        out << "max_frame_ms\t" << maxFrame * 1000.0 / SYSCLOCK_ARM11
            << "\nchapter_buffers_peak_bytes\t" << vm.chapterPeak
            << "\nlinear_growth_bytes\t" << initialLinearFree - minLinearFree
            << "\nlinear_min_free_bytes\t" << minLinearFree
            << "\napp_region_used_peak_bytes\t" << applicationPeak << '\n';
    }
    void update(u32 keys, u32 held, u32 repeat, u64 now) {
        const auto elapsed = previousFrame ? now - previousFrame : 0;
        maxFrame = std::max(maxFrame, elapsed);
        previousFrame = now;
        audio.tick(now);
        if (paused) return;
        touchPosition touch{};
        if (held & KEY_TOUCH) hidTouchRead(&touch);
        const bool footer = (keys & KEY_TOUCH) && touch.py >= advanceY;
        const bool touchAction = footer && touch.px >= footerChartEnd && touch.px < footerActionEnd;
        if (movie.active()) {
            const bool skip = (keys & (KEY_A | KEY_START)) || ((keys & KEY_TOUCH) && touch.py >= advanceY);
            const auto playback = skip ? Movie::Update::End : movie.tick(now);
            if (playback != Movie::Update::Playing) {
                movie.finish(skip ? "skip" : playback == Movie::Update::End ? "end" : "error");
                if (atTitle) audio.playBgm(17);
                else proceed(now);
            }
            return;
        }
        if (fullUi()) {
            if (speed == Speed::Read && !(held & KEY_Y)) playMode(Speed::Normal, now);
            if (!panels.empty()) { updatePanel(keys, repeat, touch, now, elapsed); return; }
            if (!cinema.empty()) {
                if ((keys & (KEY_A | KEY_START)) || touchAction || tickRoll(elapsed))
                    proceed(now);
                return;
            }
            if ((keys & KEY_START) || (footer && touch.px >= footerActionEnd)) { push(Menu::Main); return; }
            if ((keys & KEY_SELECT) || (footer && touch.px < footerChartEnd)) { push(Menu::Chapters); return; }
            if (keys & KEY_L) { openSaves(); return; }
            if (event().kind == rl::Event::AutoMode) { proceed(now); return; }
            if ((keys & KEY_R) && (pausable() || event().kind == rl::Event::Wait)) {
                playMode(speed == Speed::Auto ? Speed::Normal : Speed::Auto, now);
                return;
            }
            if ((keys & KEY_Y) && event().kind == rl::Event::Dialogue && event().read) playMode(Speed::Read, now);
            if (event().kind == rl::Event::Dialogue || event().kind == rl::Event::Wait) {
                if (historyTouchY < 0 && !(keys & KEY_TOUCH))
                    animateScroll(historyScroll, historyTarget(), elapsed);
                if (updateHistory(keys | (repeat & (KEY_UP | KEY_DOWN | KEY_DLEFT | KEY_DRIGHT)), held, touch, now)) return;
            }
        } else if (keys & KEY_START) { exit = true; return; }
        const bool chartButton = !fullUi() && ((keys & KEY_SELECT) || (footer && touch.px < 108));
        if (chartButton) {
            if (chartOpen) chartOpen = false;
            else openChart();
            return;
        }
        if (chartOpen) {
            const int n = vm.nodes.size();
            if (keys & KEY_B) { chartOpen = false; return; }
            if (keys & KEY_UP) chartFocus = (chartFocus + n - 1) % n;
            if (keys & KEY_DOWN) chartFocus = (chartFocus + 1) % n;
            if (keys & KEY_A) jump(chartFocus, now);
            if ((keys & KEY_TOUCH) && touch.px >= 12 && touch.px < 308 && touch.py >= 40) {
                const int index = (touch.py - 40) / 48;
                if (index < n && (touch.py - 40) % 48 < 42) {
                    chartFocus = index;
                    jump(index, now);
                }
            }
            return;
        }
        if (!fullUi()) {
            if (keys & KEY_L) saveSlot = 0;
            if (keys & KEY_R) saveSlot = 1;
            if (keys & KEY_X) { save(saveSlot, now); return; }
            if (keys & KEY_Y) { load(saveSlot, now); return; }
        }
        if (finished) return;
        if (event().kind == rl::Event::ChoiceMenu) {
            const int n = choices.size();
            if (keys & KEY_UP) selected = (selected + n - 1) % n;
            if (keys & KEY_DOWN) selected = (selected + 1) % n;
            if ((keys & KEY_A) || (fullUi() && touchAction))
                choose(selected, now);
            else if ((keys & KEY_TOUCH) && touch.px >= 12 && touch.px < 308) {
                for (const auto& hit : hits) {
                    if (touch.py >= hit.top && touch.py < hit.bottom) {
                        choose(hit.option, now);
                        break;
                    }
                }
            }
        } else {
            if ((keys & KEY_B) && fullUi() && speed != Speed::Normal && !vm.session.autoModeLocked) {
                playMode(Speed::Normal, now);
            } else if ((keys & KEY_B) && page > 0) {
                --page;
                schedule(now);
            } else {
                if (speed == Speed::Auto && !nextAdvance && audio.voiceIdle()) schedule(now);
                const bool automatic = fullUi() && event().kind == rl::Event::Dialogue && nextAdvance && now >= nextAdvance &&
                    ((speed == Speed::Auto && audio.voiceIdle()) || (speed == Speed::Read && event().read));
                const bool repeatAdvance = (repeat & KEY_A) &&
                    (!fullUi() || (event().kind == rl::Event::Dialogue && event().read));
                const bool touchAdvance = fullUi() ? touchAction :
                    (keys & KEY_TOUCH) && touch.py >= 40 && touch.py < advanceY;
                if ((keys & KEY_A) || repeatAdvance || touchAdvance ||
                    (waitUntil && (now >= waitUntil || speed == Speed::Read)) || automatic) proceed(now);
            }
        }
    }

    void draw(C3D_RenderTarget* upper, C3D_RenderTarget* lower, u64 now) {
        const auto white = rgba(242, 242, 248);
        const auto muted = rgba(174, 188, 204);
        const auto accent = rgba(252, 212, 128);
        const auto panel = rgba(28, 37, 51);
        const auto focus = rgba(53, 73, 95);
        C2D_TargetClear(upper, rgba(0, 0, 0));
        C2D_SceneBegin(upper);
        if (movie.active()) movie.draw();
        else if (showingSaves()) drawSaveGrid(white, muted, accent, panel, focus);
        else if (!panels.empty() && panels.back().menu == Menu::Chart) drawChartMap(white, muted, accent);
        else {
            const bool dialogue = fullUi() && panels.empty() && !finished && event().kind == rl::Event::Dialogue;
            stage.draw(now, dialogue);
            if (dialogue) drawDialogue(now, white, muted);
            else if (atTitle && (panels.empty() || panels.back().menu != Menu::Image)) {
                int keyCount = 0, endingCount = 0;
                for (int k = 1; k <= 20; ++k) keyCount += vm.progress.flags.count(k);
                for (const auto& item : ui.items("ending")) endingCount += unlocked(Menu::Endings, item);
                const std::string summary = "钥匙 " + std::to_string(keyCount) + "/20   结局 " +
                    std::to_string(endingCount) + "/" + std::to_string(ui.items("ending").size());
                font.draw(summary, 12, 220, muted, 1.f, 0.85f);
                if (vm.progress.flags.count(71) && vm.progress.flags.count(1025)) {
                    const auto mode = rl::utf8("暴露模式");
                    font.draw(mode, 388 - font.width(mode), 220, accent, 1.f, 0.85f);
                }
            }
        }
        if (fullUi() && !movie.active()) {
            SlotMessage message;
            if ((panels.empty() || atTitle) && now < slotToastUntil) message = slotToast;
            if (message.text.empty() && !notice.empty()) message = {notice, noticeTone};
            if (!message.text.empty()) drawBanner(message, accent);
            else if ((panels.empty() || atTitle) && !audio.available) drawBanner({"DSP 未就绪"}, accent);
        }
        C2D_TargetClear(lower, rgba(15, 21, 30));
        C2D_SceneBegin(lower);
        if (movie.active()) {
            box(0, 0, 320, 34, panel);
            box(0, advanceY, 320, 33, focus);
            font.draw("影片  " + (atTitle ? std::string("OP") : event().movie), 14, 7, white);
            drawActionLabel("跳过", 160, white);
            return;
        }
        box(0, 0, 320, 34, panel);
        box(0, advanceY, 320, 33, panel);
        if (!fullUi() || (!panels.empty() && panels.back().menu != Menu::Title)) box(0, advanceY, footerChartEnd, 33, focus);
        else if (!panels.empty() && panels.back().menu == Menu::Title)
            box(footerChartEnd, advanceY, footerActionEnd - footerChartEnd, 33, focus);
        hits.clear();
        if (!panels.empty() && panels.back().menu == Menu::Saves) { drawSaveControls(white, muted); return; }
        if (!panels.empty()) { drawPanel(white, muted, accent, panel, focus); return; }
        if (fullUi()) {
            box(footerChartEnd, advanceY, footerActionEnd - footerChartEnd, 33, focus);
            centered("流程图", footerChartEnd / 2, 215, white);
            drawPlaybackFooter(white, accent);
            centered("菜单", (footerActionEnd + 320) / 2, 215, white);
        } else {
            font.draw(chartOpen ? "B 返回" : "SELECT 流程图", 10, 215, white, font.smallScale(0.87f));
            font.draw("X 存  Y 读", 116, 215, muted, font.smallScale(0.87f));
            font.draw("L/R 槽 " + std::to_string(saveSlot + 1), 231, 215, muted, font.smallScale(0.87f));
        }
        if (chartOpen) {
            font.draw("流程图  C02_01", 14, 7, white);
            for (int i = 0; i < static_cast<int>(vm.nodes.size()); ++i) {
                const auto& node = vm.nodes[i];
                const int y = 40 + i * 48;
                const bool unlocked = vm.clickable(node);
                if (i > 0) box(22, y - 6, 2, 6, muted);
                box(12, y, 296, 42, chartFocus == i ? focus : panel);
                font.draw(unlocked ? node.label : "尚未到达", 20, y + 2, unlocked ? white : muted);
                for (const auto& badge : node.badges) {
                    const bool held = vm.progress.flags.count(badge.second);
                    font.draw("KEY/0" + std::to_string(badge.second) + (held ? " 已取得" : " 未取得"),
                              20, y + 22, held ? accent : muted, font.smallScale(0.80f));
                }
            }
        } else if (finished) {
            font.draw("样段结束", 14, 7, accent);
            font.draw("可打开流程图回看，或读取存档。", 14, 52, white);
        } else if (fullUi() && (event().kind == rl::Event::Dialogue || event().kind == rl::Event::Wait)) {
            drawHistory(white, muted, accent, panel, focus);
        } else if (event().kind == rl::Event::Dialogue) {
            font.draw(event().speaker.empty() ? "剧情" : event().speaker, 14, 7, white);
            if (speed != Speed::Normal) font.draw(speed == Speed::Auto ? "自动" : "快进", 273, 7, accent, font.smallScale(0.83f));
            else if (event().read) font.draw("已读", 273, 7, muted, font.smallScale(0.83f));
            const int start = page * pageRows, end = std::min(start + pageRows, static_cast<int>(pages.size()));
            for (int i = start; i < end; ++i) font.draw(pages[i], 15, 43 + (i - start) * 21, white);
            if (pages.size() > pageRows) {
                font.draw(std::to_string(page + 1) + "/" + std::to_string((pages.size() + pageRows - 1) / pageRows),
                          270, 185, muted, font.smallScale(0.85f));
            }
        } else if (event().kind == rl::Event::ChoiceMenu) {
            font.draw("请选择  " + std::to_string(selected + 1) + "/" + std::to_string(choices.size()), 14, 7, white);
            int first = selected;
            int used = 0;
            // Keep the focused option fully visible, scrolling earlier rows out when needed.
            for (int i = selected; i >= 0; --i) {
                const int h = std::min<int>(7, choices[i].size()) * 19 + 10;
                if (used + h > 160) break;
                used += h;
                first = i;
            }
            int y = 39;
            for (int i = first; i < static_cast<int>(choices.size()); ++i) {
                const auto& opt = event().options[i];
                const int lines = std::min<int>(7, choices[i].size()), h = lines * 19 + 7;
                if (y + h > advanceY - 3) break;
                box(12, y, 296, h, selected == i ? focus : panel);
                if (i == selected) box(12, y, 3, h, accent);
                for (int k = 0; k < lines; ++k)
                    font.draw(choices[i][k], 22, y + 2 + k * 19, opt.locked ? muted : white);
                if (opt.locked) font.draw("锁定", 267, y + 2, statusColor("锁定", muted, accent));
                else if (opt.done) font.draw("已选", 267, y + 2, muted);
                hits.push_back({y, y + h, i});
                y += h + 3;
            }
        } else if (event().kind == rl::Event::Movie || event().kind == rl::Event::Credits ||
                   event().kind == rl::Event::Bonus) {
            const auto& e = event();
            font.draw(e.kind == rl::Event::Movie ? "影片" : e.kind == rl::Event::Credits ? "制作人员" : "声优感言",
                      14, 7, muted);
            if (!cinema.empty()) {
                drawRoll(white);
                box(0, advanceY, 320, 33, panel);
                box(footerChartEnd, advanceY, footerActionEnd - footerChartEnd, 33, focus);
                drawActionLabel("跳过", (footerChartEnd + footerActionEnd) / 2, white);
            } else {
                font.draw(e.kind == rl::Event::Movie ? e.movie : e.kind == rl::Event::Bonus ? e.bonusScript : "",
                          14, 52, white);
                font.draw("按 A 继续", 14, 79, white);
            }
        } else {
            font.draw("演出中", 14, 7, muted);
        }
        if (!fullUi()) {
            if (!notice.empty()) {
                box(12, 187, 296, 19, panel);
                font.draw(notice, 16, 187, slotColor(noticeTone, accent), 0.81f);
            } else if (!audio.available) {
                font.draw("DSP 未就绪", 15, 187, muted, 0.80f);
            }
        }
    }
};
}

int main() {
    gfxInitDefault();
    const bool romfs = R_SUCCEEDED(romfsInit());
    ::mkdir("sdmc:/3ds", 0777);
    ::mkdir(base.c_str(), 0777);
    std::string failure;
    const bool gpu = C3D_Init(C3D_DEFAULT_CMDBUF_SIZE);
    const bool graphics = gpu && C2D_Init(C2D_DEFAULT_MAX_OBJECTS);
    if (graphics) {
        C2D_Prepare();
        auto* upper = C2D_CreateScreenTarget(GFX_TOP, GFX_LEFT);
        auto* lower = C2D_CreateScreenTarget(GFX_BOTTOM, GFX_LEFT);
        try {
            if (!upper || !lower) throw std::runtime_error("cannot create render targets");
            hidSetRepeatParameters(22, 7);
            Player player(linearSpaceFree(), romfs);
            while (aptMainLoop()) {
                hidScanInput();
                const auto keys = hidKeysDown();
                const auto now = svcGetSystemTick();
                player.update(keys, hidKeysHeld(), hidKeysDownRepeat(), now);
                if (player.exiting()) break;
                if (C3D_FrameBegin(C3D_FRAME_SYNCDRAW)) {
                    player.draw(upper, lower, now);
                    C3D_FrameEnd(0);
                }
            }
            C3D_FrameSync();
            player.finalize();
        } catch (const std::exception& e) {
            failure = e.what();
            std::ofstream(base + "/error.log") << failure << '\n';
        }
        C2D_Fini();
    } else failure = "GPU initialization failed";
    if (gpu) C3D_Fini();
    if (!failure.empty()) {
        consoleInit(GFX_BOTTOM, nullptr);
        printf("Raging Loop Sample\n%s\n\nSTART: exit\n", failure.c_str());
        while (aptMainLoop()) {
            hidScanInput();
            if (hidKeysDown() & KEY_START) break;
            gspWaitForVBlank();
        }
    }
    if (romfs) romfsExit();
    gfxExit();
}
