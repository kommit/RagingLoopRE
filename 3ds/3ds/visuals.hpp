#pragma once
#include "text.hpp"
#include "vm.hpp"
#include <citro2d.h>
#include <algorithm>
#include <cmath>
#include <fstream>
#include <memory>
#include <stdexcept>

inline uint32_t rgba(int r, int g, int b, int a = 255) { return C2D_Color32(r, g, b, a); }

struct SheetDeleter {
    void operator()(C2D_SpriteSheet sheet) const { if (sheet) C2D_SpriteSheetFree(sheet); }
};
using Sheet = std::unique_ptr<C2D_SpriteSheet_s, SheetDeleter>;
inline Sheet loadSheet(const std::string& file) {
    Sheet sheet(C2D_SpriteSheetLoad(file.c_str()));
    if (!sheet) throw std::runtime_error("cannot load " + file);
    return sheet;
}

class Font {
    struct Glyph { Tex3DS_SubTexture sub; int advance; };
    Sheet sheet;
    C3D_Tex* texture;
    std::map<char32_t, Glyph> glyphs;
    const Glyph& glyph(char32_t c) const {
        const auto i = glyphs.find(c);
        return i == glyphs.end() ? glyphs.at(U'?') : i->second;
    }
public:
    explicit Font(const std::string& root) : sheet(loadSheet(root + "/font.t3x")) {
        texture = C2D_SpriteSheetGetImage(sheet.get(), 0).tex;
        C3D_TexSetFilter(texture, GPU_NEAREST, GPU_NEAREST);
        std::ifstream in(root + "/font.tsv");
        unsigned code;
        int x, y, w;
        while (in >> code >> x >> y >> w) {
            if (x < 0 || y < 0 || x + 20 > 1024 || y + 20 > 512 || w < 1 || w > 20)
                throw std::runtime_error("invalid glyph bounds");
            glyphs.emplace(code, Glyph{{20, 20, x / 1024.0f, 1 - y / 512.0f,
                (x + 20) / 1024.0f, 1 - (y + 20) / 512.0f}, w});
        }
        if (!glyphs.count(U'?')) throw std::runtime_error("missing font.tsv");
    }
    std::vector<rl::TextLine> wrap(std::string_view text, int width) const {
        return rl::wrap(text, width, [&](char32_t c) { return glyph(c).advance; });
    }
    void draw(const rl::TextLine& text, float x, float y, uint32_t color, float scale = 1) const {
        C2D_ImageTint tint;
        C2D_PlainImageTint(&tint, color, 1);
        for (const auto c : text) {
            const auto& g = glyph(c);
            C2D_DrawImageAt({texture, &g.sub}, x - scale, y, 0.5f, &tint, scale, scale);
            x += g.advance * scale;
        }
    }
    void draw(std::string_view text, float x, float y, uint32_t color, float scale = 1) const {
        draw(rl::utf8(text), x, y, color, scale);
    }
};

class StageView {
    struct Tile { std::string sheet; int index, x, y, w, h; };
    struct Layer { const Tile* open; const Tile* closed; float x, y, scale, alpha; int rotation, priority; };
    std::string root;
    std::map<std::string, Tile> tiles;
    std::map<std::string, std::vector<std::pair<std::string, std::string>>> layouts;
    std::map<std::string, Sheet> sheets;
    std::vector<Layer> layers;
    const Tile* background = nullptr;
    u64 cue = 0;
    uint32_t color = 0;
    int wipe = 0, wipeColor = 0, duration = 0, transition = 0;
    static constexpr float scale = 5.0f / 16;
    static constexpr float yOffset = 7.5f;

    C2D_Image image(const Tile& tile) {
        return C2D_SpriteSheetGetImage(sheets.at(tile.sheet).get(), tile.index);
    }
    static std::string key(const rl::Bust& b) {
        std::string value = std::to_string(b.character);
        if (b.hasFace) for (int n : b.face) value += ":" + std::to_string(n);
        return value + ":" + std::to_string(b.items);
    }
public:
    explicit StageView(std::string dir) : root(std::move(dir)) {
        std::ifstream images(root + "/images.tsv");
        std::string id;
        Tile tile;
        while (images >> id >> tile.sheet >> tile.index >> tile.x >> tile.y >> tile.w >> tile.h)
            tiles.emplace(id, tile);
        std::ifstream busts(root + "/busts.tsv");
        std::string row;
        while (std::getline(busts, row)) {
            const auto cols = rl::split(row, '\t');
            if (cols.size() % 2 == 0) throw std::runtime_error("invalid busts.tsv");
            auto& parts = layouts[cols[0]];
            for (size_t n = 1; n < cols.size(); n += 2) parts.emplace_back(cols[n], cols[n + 1]);
        }
        if (tiles.empty() || layouts.empty()) throw std::runtime_error("missing texture index");
    }
    void set(const rl::Stage& stage, const rl::Event& event, u64 now) {
        // Prior frame may still be reading an atlas we are about to release.
        C3D_FrameSync();
        layers.clear();
        std::set<std::string> used;
        background = nullptr;
        if (stage.bg >= 0) {
            const auto found = tiles.find("b" + std::to_string(stage.bg));
            if (found != tiles.end()) {
                background = &found->second;
                used.insert(background->sheet);
            }
        }
        for (int slot = 0; slot < static_cast<int>(stage.slots.size()); ++slot) {
            const auto& b = stage.slots[slot];
            if (b.kind != 1) continue;
            const auto found = layouts.find(key(b));
            if (found == layouts.end()) continue;
            const int z = b.layer >= 0 ? b.layer : slot == 9 ? 499 : 20 + slot * 20;
            for (const auto& [open, closed] : found->second) {
                const auto& tile = tiles.at(open);
                const auto* other = closed == "-" ? nullptr : &tiles.at(closed);
                layers.push_back({&tile, other, b.x * scale, yOffset + b.y * scale,
                    b.scale / 100.f, b.alpha / 100.f, b.rotation, z});
                used.insert(tile.sheet);
                if (other) used.insert(other->sheet);
            }
        }
        std::stable_sort(layers.begin(), layers.end(), [](const Layer& a, const Layer& b) {
            return a.priority < b.priority;
        });
        for (auto it = sheets.begin(); it != sheets.end();) {
            if (!used.count(it->first)) it = sheets.erase(it);
            else ++it;
        }
        for (const auto& name : used) {
            if (!sheets.count(name)) {
                auto sheet = loadSheet(root + "/" + name + ".t3x");
                auto texture = C2D_SpriteSheetGetImage(sheet.get(), 0).tex;
                C3D_TexSetFilter(texture, GPU_LINEAR, GPU_LINEAR);
                sheets.emplace(name, std::move(sheet));
            }
        }
        for (const auto& layer : layers) {
            if (image(*layer.open).subtex->width != layer.open->w || image(*layer.open).subtex->height != layer.open->h)
                throw std::runtime_error("texture atlas index does not match crop");
        }
        color = rgba(stage.red, stage.green, stage.blue);
        wipe = stage.wipe;
        wipeColor = stage.wipeColor;
        transition = event.kind == rl::Event::Wait && event.wait != "wait" ? 1 : 0;
        duration = event.duration;
        cue = now;
    }
    void draw(u64 now) {
        const double elapsed = (now - cue) / double(SYSCLOCK_ARM11);
        C2D_DrawRectSolid(0, yOffset, 0, 400, 225, color);
        if (background) C2D_DrawImageAt(image(*background), 0, yOffset, 0.1f);
        const int cycle = (now / (SYSCLOCK_ARM11 / 30)) % 183;
        const bool blink = (cycle >= 80 && cycle < 84) || (cycle >= 164 && cycle < 168) || cycle >= 179;
        for (const auto& layer : layers) {
            const auto& tile = *(blink && layer.closed ? layer.closed : layer.open);
            C2D_ImageTint tint;
            C2D_AlphaImageTint(&tint, layer.alpha);
            const float horizontal = std::cos(layer.rotation * 0.01745329252f);
            C2D_DrawImageAt(image(tile), layer.x + tile.x * layer.scale * horizontal,
                layer.y + tile.y * layer.scale, 0.2f, &tint, layer.scale * horizontal, layer.scale);
        }
        float opacity = wipe;
        if (transition && duration > 0) {
            const float part = std::clamp<float>(elapsed * 10 / duration, 0.f, 1.f);
            opacity = wipe ? part : 1 - part;
        }
        constexpr int rgb[5][3] = {{0,0,0}, {255,255,255}, {255,0,0}, {0,255,0}, {0,0,255}};
        const auto& c = rgb[std::clamp(wipeColor, 0, 4)];
        if (opacity > 0)
            C2D_DrawRectSolid(0, yOffset, 0.8f, 400, 225, rgba(c[0], c[1], c[2], int(255 * opacity)));
        C2D_DrawRectSolid(0, 0, 0.9f, 400, yOffset, rgba(0, 0, 0));
        C2D_DrawRectSolid(0, 232.5f, 0.9f, 400, yOffset, rgba(0, 0, 0));
    }
};
