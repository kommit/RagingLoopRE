#include "audio.hpp"
#include "frontend.hpp"
#include "save.hpp"
#include "visuals.hpp"
#include <3ds.h>
#include <citro2d.h>
#include <fstream>
#include <stdexcept>

namespace {
#ifdef RL_FULL_MEDIA
const std::string base = "sdmc:/3ds/RagingLoopFull";
constexpr bool fullMedia = true;
#else
const std::string base = "sdmc:/3ds/RagingLoopSample";
constexpr bool fullMedia = false;
#endif
const std::string content = base + "/data";
constexpr int pageRows = 7;
constexpr int advanceY = 207;
constexpr int listRows = 5, listY = 38, listPitch = 33;

void box(int x, int y, int w, int h, uint32_t color) {
    C2D_DrawRectSolid(x, y, 0.1f, w, h, color);
}

class Player {
    rl::Vm vm{content};
    rl::Saves slots{base + "/saves", vm.contentId};
    rl::Saves checkpoint{content + "/checkpoint", vm.contentId};
    Font font{content};
    StageView stage{content};
    Audio audio{content};
    FrontendData ui{content};
    std::set<std::pair<std::string, int>> included;
    std::vector<rl::TextLine> pages;
    std::vector<std::vector<rl::TextLine>> choices;
    struct Hit { int top, bottom, option; };
    std::vector<Hit> hits;
    u64 waitUntil = 0, previousFrame = 0, maxFrame = 0;
    uint32_t minLinearFree, initialLinearFree;
    uint32_t applicationPeak = 0;
    int page = 0, selected = 0, saveSlot = 0, chartFocus = 0;
    bool chartOpen = false, finished = false, paused = false;
    enum class Speed { Normal, Auto, Read };
    enum class Menu { Main, NewGame, Chapters, Chart, History, HistoryLine, Endings, Extras, Voices, Gallery, Image, Keys, Key, BonusFilm };
    struct Panel { Menu menu; int row = 0; std::string value; };
    struct Row { std::string name; std::string status; bool enabled = true; };
    std::vector<Panel> panels;
    std::vector<Row> rows;
    std::vector<const rl::ChartNode*> chapterNodes;
    std::vector<rl::TextLine> panelText, cinema;
    Speed speed = Speed::Normal;
    u64 nextAdvance = 0;
    float cinemaOffset = 0, cinemaSpeed = 0;
    bool exit = false, replaying = false;
    std::string notice;
    aptHookCookie hook{};

    const rl::Event& event() const { return vm.event; }
    bool fullUi() const { return fullMedia && !ui.chapters.empty(); }
    bool pausable() const {
        return !finished && (event().kind == rl::Event::Dialogue || event().kind == rl::Event::ChoiceMenu);
    }
    void saveProgress() { slots.progress(vm.progress); }
    void mark(const std::string& message) { notice = message; }
    void playMode(Speed next, u64 now) {
        if (next == Speed::Read && event().kind == rl::Event::Dialogue && !event().read)
            next = Speed::Normal;
        if (!vm.session.autoModeLocked) {
            speed = next;
            if (speed == Speed::Read) audio.cancelVoice();
        }
        schedule(now);
    }
    void schedule(u64 now) {
        if (speed == Speed::Auto && !audio.voiceIdle()) { nextAdvance = 0; return; }
        const size_t remaining = pages.size() > size_t(page * pageRows) ?
            std::min<size_t>(pageRows, pages.size() - page * pageRows) : 0;
        size_t letters = 0;
        for (size_t i = 0; i < remaining; ++i) letters += pages[page * pageRows + i].size();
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
        audio.state(vm.session.stage, e, requested, speed != Speed::Read);
        audio.prefetch(vm.nextVoice());
        if (e.kind == rl::Event::Dialogue) pages = font.wrap(e.text, 288);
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
            if (e.kind == rl::Event::Wait && speed == Speed::Read) waitUntil = now + SYSCLOCK_ARM11 / 60;
            if (e.kind == rl::Event::Credits) roll("credit", 27);
            if (e.kind == rl::Event::Bonus) roll(e.bonusScript, std::max(24, e.bonusSpeed * 2));
        }
        if (e.kind == rl::Event::End) {
            finished = true;
            if (fullUi()) {
                speed = Speed::Normal;
                audio.reset();
                saveProgress();
                push(Menu::Main);
                if (e.destination == "endlist") push(Menu::Endings);
            }
        }
        schedule(now);
        minLinearFree = std::min(minLinearFree, linearSpaceFree());
        applicationPeak = std::max(applicationPeak, osGetMemRegionUsed(MEMREGION_APPLICATION));
    }
    void step(u64 now) {
        audio.cancelVoice();
        const auto keys = vm.progress.flags;
        const auto bonuses = vm.progress.bonuses.size();
        vm.step();
        if (vm.progress.flags != keys || vm.progress.bonuses.size() != bonuses) saveProgress();
        show(now);
    }
    void proceed(u64 now) {
        if (finished) return;
        if (event().kind == rl::Event::Dialogue && (page + 1) * pageRows < static_cast<int>(pages.size())) {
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
        const auto saved = slots.slot(slot);
        if (!saved) { mark("此槽没有存档"); return; }
        audio.reset();
        if (fullUi()) {
            panels.clear();
            speed = saved->autoModeLocked ? Speed::Auto : Speed::Normal;
        }
        vm.load(*saved);
        finished = false;
        step(now);
        mark("已读取");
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
        audio.reset();
        panels.clear();
        finished = false;
        speed = Speed::Normal;
        vm.start(script, label, ending);
        step(now);
    }
    void save() {
        if (!pausable()) { mark("请在台词或选项处存档"); return; }
        auto entry = vm.capture();
        if (!fullUi()) entry.history.clear();
        slots.slot(saveSlot, entry);
        saveProgress();
        mark("已保存");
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
        return vm.session.history.at(vm.session.history.size() - 1 - index);
    }
    void refresh() {
        rows.clear();
        chapterNodes.clear();
        if (panels.empty()) return;
        const auto& p = panels.back();
        switch (p.menu) {
        case Menu::Main:
            rows = {{"返回剧情", "", !finished}, {"从头开始", ""}, {"流程图", ""}, {"回看", ""},
                    {"存档", "", pausable()}, {"读档", ""}, {"自动播放", speed == Speed::Auto ? "开启" : "关闭", !vm.session.autoModeLocked},
                    {"已读快进", speed == Speed::Read ? "开启" : "关闭", !vm.session.autoModeLocked},
                    {"钥匙", ""}, {"结局一览", ""}, {"番外", ""}, {"声优感言", ""}, {"画廊", ""},
                    {"暴露模式", vm.progress.flags.count(1025) ? "开启" : "关闭", bool(vm.progress.flags.count(71))},
                    {"退出程序", ""}};
            break;
        case Menu::NewGame:
            rows = {{"返回", ""}, {"从开端开始", ""}, {"从教程开始", ""}};
            break;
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
            for (int i = 0; i < static_cast<int>(vm.session.history.size()); ++i) {
                const auto& h = history(i);
                rows.push_back({(h.speaker.empty() ? "" : h.speaker + "  ") + h.text.substr(0, h.text.find('\n')),
                    h.voice.empty() ? "" : "语音"});
            }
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
    void push(Menu menu, std::string value = {}) {
        panels.push_back({menu, 0, std::move(value)});
        refresh();
        if (menu == Menu::Chapters)
            for (int i = 0; i < static_cast<int>(ui.chapters.size()); ++i)
                if (ui.chapters[i].id == currentChapter()) panels.back().row = i;
        if (menu == Menu::Chart)
            for (int i = 0; i < static_cast<int>(chapterNodes.size()); ++i)
                if (chapterNodes[i]->script == vm.session.script && chapterNodes[i]->label == vm.session.chart)
                    panels.back().row = i;
        notice.clear();
    }
    void pop(u64 now) {
        if (panels.empty()) return;
        const auto menu = panels.back().menu;
        if (menu == Menu::Image) stage.set(vm.session.stage, event(), now);
        if (menu == Menu::BonusFilm) cinema.clear();
        if (replaying && (menu == Menu::HistoryLine || menu == Menu::BonusFilm)) {
            audio.cancelVoice();
            replaying = false;
        }
        panels.pop_back();
        refresh();
        schedule(now);
        notice.clear();
    }
    void confirm(u64 now) {
        const auto p = panels.back();
        if (p.row < 0 || p.row >= static_cast<int>(rows.size())) return;
        if (!rows[p.row].enabled) { mark("尚未解锁"); return; }
        if (p.menu == Menu::Main) {
            switch (p.row) {
            case 0: pop(now); break;
            case 1: push(Menu::NewGame); break;
            case 2: push(Menu::Chapters); break;
            case 3: push(Menu::History); break;
            case 4: save(); break;
            case 5: load(saveSlot, now); break;
            case 6:
                playMode(speed == Speed::Auto ? Speed::Normal : Speed::Auto, now);
                refresh();
                break;
            case 7:
                playMode(speed == Speed::Read ? Speed::Normal : Speed::Read, now);
                refresh();
                break;
            case 8: push(Menu::Keys); break;
            case 9: push(Menu::Endings); break;
            case 10: push(Menu::Extras); break;
            case 11: push(Menu::Voices); break;
            case 12: push(Menu::Gallery); break;
            case 13:
                if (!vm.progress.flags.erase(1025)) vm.progress.flags.insert(1025);
                saveProgress();
                refresh();
                break;
            case 14: exit = true; break;
            }
            return;
        }
        if (p.menu == Menu::NewGame) {
            if (!p.row) pop(now);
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
            audio.reset();
            panels.clear();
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
    void updatePanel(u32 keys, touchPosition touch, u64 now, u64 elapsed) {
        const auto menu = panels.back().menu;
        if ((keys & (KEY_B | KEY_START)) || ((keys & KEY_TOUCH) && touch.py >= advanceY && touch.px < 104)) {
            if (panels.size() != 1 || !finished || menu != Menu::Main) pop(now);
            return;
        }
        if (menu == Menu::Main) {
            if (keys & KEY_L) saveSlot = 0;
            if (keys & KEY_R) saveSlot = 1;
            if (keys & KEY_X) { save(); return; }
            if (keys & KEY_Y) { load(saveSlot, now); return; }
        }
        if (menu == Menu::BonusFilm) {
            if ((keys & KEY_A) || tickRoll(elapsed)) pop(now);
            return;
        }
        if (menu == Menu::Image) { if (keys & KEY_A) pop(now); return; }
        auto& p = panels.back();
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
        const int delta = (keys & KEY_UP) ? -1 : (keys & KEY_DOWN) ? 1 :
            (keys & KEY_LEFT) ? -listRows : (keys & KEY_RIGHT) ? listRows : 0;
        if (delta) { p.row = std::clamp(p.row + delta, 0, n - 1); notice.clear(); }
        if (keys & KEY_A) confirm(now);
        else if ((keys & KEY_TOUCH) && touch.px >= 12 && touch.px < 308 &&
                 touch.py >= listY && touch.py < listY + listRows * listPitch) {
            const int index = firstRow() + (touch.py - listY) / listPitch;
            if (index < n) { p.row = index; confirm(now); }
        }
    }
    std::string panelTitle() const {
        const auto& p = panels.back();
        switch (p.menu) {
        case Menu::Main: return "菜单";
        case Menu::NewGame: return "从头开始";
        case Menu::Chapters: return "流程图";
        case Menu::Chart:
            for (const auto& chapter : ui.chapters) if (chapter.id == p.value) return chapter.title;
            return "流程图";
        case Menu::History: return "回看";
        case Menu::HistoryLine: {
            const auto& name = history(std::stoi(p.value)).speaker;
            return name.empty() ? "剧情" : name;
        }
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
    void drawChartMap() const {
        if (chapterNodes.empty()) return;
        const auto& p = panels.back();
        const auto& selected = *chapterNodes[p.row];
        const int first = std::max(0, selected.row - 2);
        const auto x = [&](int column) { return 59 + (column - std::max(0, selected.col - 1)) * 92; };
        const auto y = [&](int row) { return 34 + (row - first) * 32; };
        const auto line = [](float ax, float ay, float bx, float by) {
            const auto color = rgba(122, 150, 181);
            C2D_DrawLine(ax, ay, color, bx, by, color, 2, 0.15f);
        };
        const auto found = ui.edges.find(p.value);
        if (found != ui.edges.end()) for (const auto& edge : found->second) {
            if (edge.row < first || edge.row >= first + 5 || !vm.progress.labels.count(edge.label)) continue;
            const int px = x(edge.column), py = y(edge.row);
            if (edge.type == 1 || edge.type == 4 || edge.type == 5) line(px, py + 11, px, py + 21);
            if (edge.type == 2 || edge.type == 4 || edge.type == 5) {
                if (!edge.blank) line(px, py + 11, px, py + 16);
                line(px, py + 16, px + 92, py + 16);
            }
            if (edge.type == 3) line(px, py + 16, px, py + 21);
        }
        for (const auto* node : chapterNodes) {
            if (node->row < first || node->row >= first + 6) continue;
            const int px = x(node->col), py = y(node->row);
            if (px < 0 || px >= 400) continue;
            const bool highlight = node == &selected;
            const bool enabled = vm.clickable(*node);
            box(px - 39, py - 11, 78, 22, highlight ? rgba(140, 103, 45) : rgba(33, 52, 73));
            if (enabled) {
                const auto title = font.wrap(node->label, 102);
                font.draw(title.front(), px - 35, py - 7, rgba(242, 242, 248), 0.66f);
            } else font.draw("?", px - 4, py - 8, rgba(164, 181, 197), 0.78f);
        }
        if (vm.clickable(selected) && !selected.badges.empty()) {
            float left = 12;
            for (const auto& [kind, key] : selected.badges) {
                const bool held = vm.progress.flags.count(key);
                const auto number = (key < 10 ? "0" : "") + std::to_string(key);
                const auto label = (kind == "lock" ? "L" : "K") + number + (held ? "+" : "-");
                font.draw(label, left, 216, held ? rgba(240, 196, 114) : rgba(164, 181, 197), 0.86f);
                left += 44;
            }
        }
    }
    void drawPanel(uint32_t white, uint32_t muted, uint32_t accent, uint32_t panel, uint32_t focus) const {
        const auto& p = panels.back();
        font.draw(font.wrap(panelTitle(), 285).front(), 14, 7, white);
        font.draw("B 返回", 10, 215, white, 0.87f);
        if (p.menu == Menu::BonusFilm) {
            drawRoll(white);
            font.draw("A 结束", 112, 215, muted, 0.87f);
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
                font.draw("A 重播语音", 112, 215, muted, 0.87f);
            font.draw(std::to_string(p.row + 1) + "/" + std::to_string((panelText.size() + pageRows - 1) / pageRows),
                265, 215, muted, 0.87f);
            return;
        }
        if (rows.empty()) {
            font.draw("暂无记录", 15, 46, muted);
            return;
        }
        if (p.menu == Menu::Main) font.draw("槽 " + std::to_string(saveSlot + 1), 240, 215, muted, 0.87f);
        else font.draw(std::to_string(p.row + 1) + "/" + std::to_string(rows.size()), 248, 215, muted, 0.87f);
        const int first = firstRow(), last = std::min(first + listRows, static_cast<int>(rows.size()));
        for (int i = first; i < last; ++i) {
            const auto& row = rows[i];
            const int y = listY + (i - first) * listPitch;
            box(12, y, 296, listPitch - 3, p.row == i ? focus : panel);
            if (p.row == i) box(12, y, 3, listPitch - 3, accent);
            const float indent = p.menu == Menu::Chart ? 6 * std::min(chapterNodes[i]->col, 7) : 0;
            const int width = (row.status.empty() ? 277 : 230) - indent;
            const auto text = font.wrap(row.name, width);
            font.draw(text.front(), 20 + indent, y + (text.size() > 1 ? 0 : 5), row.enabled ? white : muted);
            if (text.size() > 1) font.draw(text[1], 20 + indent, y + 15, row.enabled ? white : muted, 0.78f);
            if (!row.status.empty()) font.draw(row.status, 263, y + 6, row.enabled ? accent : muted, 0.82f);
        }
    }
    static void lifecycle(APT_HookType hook, void* context) {
        auto& p = *static_cast<Player*>(context);
        if (hook == APTHOOK_ONSUSPEND || hook == APTHOOK_ONSLEEP) {
            p.paused = true;
            p.audio.pause(true);
        } else if (hook == APTHOOK_ONRESTORE || hook == APTHOOK_ONWAKEUP) {
            p.paused = false;
            p.previousFrame = 0;
            p.audio.pause(false);
        }
    }
public:
    explicit Player(uint32_t baseline) : minLinearFree(linearSpaceFree()), initialLinearFree(baseline) {
        if (!fullMedia) {
            std::ifstream file(content + "/stops.tsv");
            std::string script;
            int line;
            while (file >> script >> line) included.emplace(script, line);
            if (included.empty()) throw std::runtime_error("missing stops.tsv");
        }
        const auto existing = slots.progress();
        vm.progress = existing ? *existing : checkpoint.progress().value();
        vm.load(checkpoint.slot(0).value());
        step(svcGetSystemTick());
        aptHook(&hook, lifecycle, this);
    }
    ~Player() { aptUnhook(&hook); }
    bool exiting() const { return exit; }
    void finalize() {
        saveProgress();
        std::ofstream out(base + "/metrics.tsv");
        audio.metrics(out);
        out << "max_frame_ms\t" << maxFrame * 1000.0 / SYSCLOCK_ARM11
            << "\nchapter_buffers_peak_bytes\t" << vm.chapterPeak
            << "\nlinear_growth_bytes\t" << initialLinearFree - minLinearFree
            << "\nlinear_min_free_bytes\t" << minLinearFree
            << "\napp_region_used_peak_bytes\t" << applicationPeak << '\n';
    }
    void update(u32 keys, bool repeatAdvance, u64 now) {
        const auto elapsed = previousFrame ? now - previousFrame : 0;
        maxFrame = std::max(maxFrame, elapsed);
        previousFrame = now;
        audio.tick(now);
        if (paused) return;
        touchPosition touch{};
        if (keys & KEY_TOUCH) hidTouchRead(&touch);
        if (fullUi()) {
            const bool footer = (keys & KEY_TOUCH) && touch.py >= advanceY;
            if (!panels.empty()) { updatePanel(keys, touch, now, elapsed); return; }
            if (!cinema.empty()) {
                if ((keys & (KEY_A | KEY_START)) || (footer && touch.px < 104) || tickRoll(elapsed))
                    proceed(now);
                return;
            }
            if ((keys & KEY_START) || (footer && touch.px >= 104 && touch.px < 212)) { push(Menu::Main); return; }
            if ((keys & KEY_SELECT) || (footer && touch.px < 104)) { push(Menu::Chapters); return; }
            if ((keys & KEY_LEFT) || (footer && touch.px >= 212)) { push(Menu::History); return; }
            if ((keys & KEY_RIGHT) && event().kind == rl::Event::Dialogue) {
                playMode(speed == Speed::Auto ? Speed::Normal : Speed::Auto, now);
                return;
            }
            if (event().kind == rl::Event::AutoMode) { proceed(now); return; }
        } else if (keys & KEY_START) { exit = true; return; }
        const bool chartButton = (keys & KEY_SELECT) ||
            ((keys & KEY_TOUCH) && touch.py >= advanceY && touch.px < 108);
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
        if (keys & KEY_L) saveSlot = 0;
        if (keys & KEY_R) saveSlot = 1;
        if (keys & KEY_X) {
            save();
            return;
        }
        if (keys & KEY_Y) { load(saveSlot, now); return; }
        if (finished) return;
        if (event().kind == rl::Event::ChoiceMenu) {
            const int n = choices.size();
            if (keys & KEY_UP) selected = (selected + n - 1) % n;
            if (keys & KEY_DOWN) selected = (selected + 1) % n;
            if (keys & KEY_A) choose(selected, now);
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
                const bool repeat = repeatAdvance && (!fullUi() || (event().kind == rl::Event::Dialogue && event().read));
                if ((keys & KEY_A) || repeat || ((keys & KEY_TOUCH) && touch.py >= 40 && touch.py < advanceY) ||
                    (waitUntil && now >= waitUntil) || automatic) proceed(now);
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
        if (!panels.empty() && panels.back().menu == Menu::Chart) drawChartMap();
        else stage.draw(now);
        C2D_TargetClear(lower, rgba(15, 21, 30));
        C2D_SceneBegin(lower);
        box(0, 0, 320, 34, panel);
        box(0, advanceY, 320, 33, panel);
        box(0, advanceY, 104, 33, focus);
        hits.clear();
        if (!panels.empty()) {
            drawPanel(white, muted, accent, panel, focus);
            if (!notice.empty()) {
                box(95, 5, 140, 23, panel);
                font.draw(notice, 100, 7, accent, 0.79f);
            }
            return;
        }
        if (fullUi()) {
            font.draw("流程图", 10, 215, white, 0.87f);
            font.draw("START 菜单", 116, 215, white, 0.87f);
            font.draw("回看", 233, 215, white, 0.87f);
        } else {
            font.draw(chartOpen ? "B 返回" : "SELECT 流程图", 10, 215, white, 0.87f);
            font.draw("X 存  Y 读", 116, 215, muted, 0.87f);
            font.draw("L/R 槽 " + std::to_string(saveSlot + 1), 231, 215, muted, 0.87f);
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
                              20, y + 22, held ? accent : muted, 0.80f);
                }
            }
        } else if (finished) {
            font.draw("样段结束", 14, 7, accent);
            font.draw("可打开流程图回看，或读取存档。", 14, 52, white);
        } else if (event().kind == rl::Event::Dialogue) {
            font.draw(event().speaker.empty() ? "剧情" : event().speaker, 14, 7, white);
            if (speed != Speed::Normal) font.draw(speed == Speed::Auto ? "自动" : "快进", 273, 7, accent, 0.83f);
            else if (event().read) font.draw("已读", 273, 7, muted, 0.83f);
            const int start = page * pageRows, end = std::min(start + pageRows, static_cast<int>(pages.size()));
            for (int i = start; i < end; ++i) font.draw(pages[i], 15, 43 + (i - start) * 21, white);
            if (pages.size() > pageRows) {
                font.draw(std::to_string(page + 1) + "/" + std::to_string((pages.size() + pageRows - 1) / pageRows),
                          270, 185, muted, 0.85f);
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
                if (opt.locked) font.draw("锁定", 267, y + 2, accent, 0.83f);
                else if (opt.done) font.draw("已选", 267, y + 2, muted, 0.83f);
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
                font.draw("A 跳过", 10, 215, white, 0.87f);
            } else {
                font.draw(e.kind == rl::Event::Movie ? e.movie : e.kind == rl::Event::Bonus ? e.bonusScript : "",
                          14, 52, white);
                font.draw("按 A 继续", 14, 79, white);
            }
        } else {
            font.draw("演出中", 14, 7, muted);
        }
        if (!notice.empty()) {
            box(12, 187, 296, 19, panel);
            font.draw(notice, 16, 187, accent, 0.81f);
        } else if (!audio.available) {
            font.draw("DSP 未就绪", 15, 187, muted, 0.80f);
        }
    }
};
}

int main() {
    gfxInitDefault();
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
            Player player(linearSpaceFree());
            while (aptMainLoop()) {
                hidScanInput();
                const auto keys = hidKeysDown();
                const auto now = svcGetSystemTick();
                player.update(keys, hidKeysDownRepeat() & KEY_A, now);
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
    gfxExit();
}
