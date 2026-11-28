#include "audio.hpp"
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
    std::string notice;
    aptHookCookie hook{};

    const rl::Event& event() const { return vm.event; }
    bool pausable() const {
        return !finished && (event().kind == rl::Event::Dialogue || event().kind == rl::Event::ChoiceMenu);
    }
    void saveProgress() { slots.progress(vm.progress); }
    void mark(const std::string& message) { notice = message; }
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
        notice.clear();
        stage.set(vm.session.stage, e, now);
        audio.state(vm.session.stage, e, requested);
        audio.prefetch(vm.nextVoice());
        if (e.kind == rl::Event::Dialogue) pages = font.wrap(e.text, 288);
        if (e.kind == rl::Event::ChoiceMenu) {
            for (const auto& o : e.options) choices.push_back(font.wrap(o.text, 230));
        }
        if (e.kind == rl::Event::Wait)
            waitUntil = now + static_cast<u64>(e.duration) * (SYSCLOCK_ARM11 / 10);
        if (e.kind == rl::Event::End) finished = true;
        minLinearFree = std::min(minLinearFree, linearSpaceFree());
        applicationPeak = std::max(applicationPeak, osGetMemRegionUsed(MEMREGION_APPLICATION));
    }
    void step(u64 now) {
        audio.cancelVoice();
        const auto keys = vm.progress.flags;
        vm.step();
        if (vm.progress.flags != keys) saveProgress();
        show(now);
    }
    void proceed(u64 now) {
        if (finished) return;
        if (event().kind == rl::Event::Dialogue && (page + 1) * pageRows < static_cast<int>(pages.size())) {
            ++page;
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
        if (previousFrame) maxFrame = std::max(maxFrame, now - previousFrame);
        previousFrame = now;
        audio.tick(now);
        if (paused) return;
        touchPosition touch{};
        if (keys & KEY_TOUCH) hidTouchRead(&touch);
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
            if (!pausable()) mark("请在台词或选项处存档");
            else {
                slots.slot(saveSlot, vm.capture());
                saveProgress();
                mark("已保存");
            }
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
            if ((keys & KEY_B) && page > 0) --page;
            else if (((keys & KEY_A) || repeatAdvance) || ((keys & KEY_TOUCH) && touch.py >= 40 && touch.py < advanceY) ||
                     (waitUntil && now >= waitUntil)) proceed(now);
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
        stage.draw(now);
        C2D_TargetClear(lower, rgba(15, 21, 30));
        C2D_SceneBegin(lower);
        box(0, 0, 320, 34, panel);
        box(0, advanceY, 320, 33, panel);
        box(0, advanceY, 104, 33, focus);
        font.draw(chartOpen ? "B 返回" : "SELECT 流程图", 10, 215, white, 0.87f);
        font.draw("X 存  Y 读", 116, 215, muted, 0.87f);
        font.draw("L/R 槽 " + std::to_string(saveSlot + 1), 231, 215, muted, 0.87f);
        hits.clear();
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
            if (event().read) font.draw("已读", 273, 7, muted, 0.83f);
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
            font.draw(e.kind == rl::Event::Movie ? e.movie : e.kind == rl::Event::Bonus ? e.bonusScript : "",
                      14, 52, white);
            font.draw("按 A 继续", 14, 79, white);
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
                if (keys & KEY_START) break;
                const auto now = svcGetSystemTick();
                player.update(keys, hidKeysDownRepeat() & KEY_A, now);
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
