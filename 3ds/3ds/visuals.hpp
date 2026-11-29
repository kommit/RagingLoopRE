#pragma once
#include "text.hpp"
#include "vm.hpp"
#include <citro2d.h>
#include <algorithm>
#include <cmath>
#include <fstream>
#include <memory>
#include <stdexcept>
#include <tuple>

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
    struct Glyph { Tex3DS_SubTexture sub; size_t page; int advance; };
    std::vector<Sheet> sheets;
    std::vector<C3D_Tex*> textures;
    std::map<char32_t, Glyph> glyphs;
    bool native14 = false;
    const Glyph& glyph(char32_t c) const {
        const auto i = glyphs.find(c);
        return i == glyphs.end() ? glyphs.at(U'?') : i->second;
    }
public:
    explicit Font(const std::string& root) {
        std::ifstream index(root + "/font14-pages.tsv");
        native14 = bool(index);
        if (!native14) index.open(root + "/font-pages.tsv");
        const bool paged = bool(index);
        if (!paged) index.open(root + "/font.tsv");
        for (unsigned code; index >> code;) {
            size_t page = 0;
            int x, y, w;
            if ((paged && !(index >> page)) || !(index >> x >> y >> w) || page > sheets.size())
                throw std::runtime_error("invalid font index");
            if (x < 0 || y < 0 || x + 20 > 1024 || y + 20 > 512 || w < 1 || w > 20)
                throw std::runtime_error("invalid glyph bounds");
            if (page == sheets.size()) {
                const auto file = paged ? (native14 ? "/font14-" : "/font-") + std::to_string(page) + ".t3x" : "/font.t3x";
                sheets.push_back(loadSheet(root + file));
                auto* texture = C2D_SpriteSheetGetImage(sheets.back().get(), 0).tex;
                if (!texture || texture->width != 1024 || texture->height != 512)
                    throw std::runtime_error("invalid font texture");
                C3D_TexSetFilter(texture, GPU_NEAREST, GPU_NEAREST);
                textures.push_back(texture);
            }
            if (!glyphs.emplace(code, Glyph{{20, 20, x / 1024.0f, 1 - y / 512.0f,
                (x + 20) / 1024.0f, 1 - (y + 20) / 512.0f}, page, w}).second)
                throw std::runtime_error("duplicate font glyph");
        }
        if (!index.eof() || !glyphs.count(U'?')) throw std::runtime_error("missing or invalid font index");
    }
    bool hasNative14() const { return native14; }
    float smallScale(float legacyScale) const { return native14 ? 12.f / 14.f : legacyScale; }
    std::vector<rl::TextLine> wrap(std::string_view text, int width) const {
        return rl::wrap(text, width, [&](char32_t c) { return glyph(c).advance; });
    }
    int width(const rl::TextLine& text) const {
        int pixels = 0;
        for (const auto c : text) pixels += glyph(c).advance;
        return pixels;
    }
    void draw(const rl::TextLine& text, float x, float y, uint32_t color, float scale = 1, float depth = 0.5f) const {
        C2D_ImageTint tint;
        C2D_PlainImageTint(&tint, color, 1);
        if (native14) y = std::round(y);
        for (const auto c : text) {
            const auto& g = glyph(c);
            const auto left = native14 ? std::round(x - scale) : x - scale;
            C2D_DrawImageAt({textures[g.page], &g.sub}, left, y, depth, &tint, scale, scale);
            x += g.advance * scale;
        }
    }
    void draw(std::string_view text, float x, float y, uint32_t color, float scale = 1, float depth = 0.5f) const {
        draw(rl::utf8(text), x, y, color, scale, depth);
    }
};

class StageView {
    struct Tile { std::string sheet; int index, x, y, w, h; };
    struct Layer {
        const Tile* open;
        const Tile* closed;
        float x, y, scale, alpha;
        int rotation, priority;
        bool portrait;
    };
    struct SpriteEffect { std::string kind, variant; const Tile* tile = nullptr; };
    struct ActiveEffect { int id = -1; u64 start = 0; };
    std::string root;
    std::map<std::string, Tile> tiles;
    std::map<std::tuple<int, std::string, int>, const Tile*> parts;
    std::map<std::string, std::vector<std::pair<std::string, std::string>>> layouts;
    std::map<std::string, Sheet> sheets;
    std::map<int, SpriteEffect> effects;
    std::array<ActiveEffect, 10> activeEffects{};
    std::vector<Layer> layers;
    const Tile* background = nullptr;
    const Tile* titleTile = nullptr;
    bool titleMode = false;
    u64 cue = 0;
    uint32_t color = 0;
    int wipe = 0, wipeColor = 0, duration = 0, transition = 0;
    static constexpr float scale = 5.0f / 16;
    static constexpr float yOffset = 7.5f;

    C2D_Image image(const Tile& tile) {
        const auto result = C2D_SpriteSheetGetImage(sheets.at(tile.sheet).get(), tile.index);
        if (!result.subtex || result.subtex->width != tile.w || result.subtex->height != tile.h)
            throw std::runtime_error("texture atlas index does not match crop");
        return result;
    }
    static bool blinkAt(u64 now) {
        const int cycle = (now / (SYSCLOCK_ARM11 / 30)) % 183;
        return (cycle >= 80 && cycle < 84) || (cycle >= 164 && cycle < 168) || cycle >= 179;
    }
    const Tile* part(int character, const char* role, int index = 0) const {
        const auto found = parts.find({character, role, index});
        return found == parts.end() ? nullptr : found->second;
    }
    static std::string key(const rl::Bust& b) {
        std::string value = std::to_string(b.character);
        if (b.hasFace) for (int n : b.face) value += ":" + std::to_string(n);
        return value + ":" + std::to_string(b.items);
    }
    void drawEffects(u64 now) {
        for (const auto& active : activeEffects) {
            if (active.id < 0) continue;
            const auto& effect = effects.at(active.id);
            const float t = (now - active.start) / double(SYSCLOCK_ARM11);
            if (effect.tile) {
                const auto& tile = *effect.tile;
                C2D_ImageTint tint;
                const float stretch = 0.97f + 0.03f * std::min(1.f, t * 3);
                C2D_AlphaImageTint(&tint, std::min(1.f, t * 4));
                C2D_DrawImageAt(image(tile), 200 - tile.w * stretch / 2, 120 - tile.h * stretch / 2,
                    0.55f, &tint, stretch, stretch);
            } else if (effect.kind == "mist_overlay") {
                const auto tint = effect.variant == "night" ? rgba(59, 77, 122, 31) :
                    effect.variant == "evening" ? rgba(217, 107, 67, 34) : rgba(221, 229, 238, 32);
                for (int band = 0; band < 3; ++band) {
                    const float drift = std::sin(t * (0.23f + 0.09f * band)) * 34;
                    for (int puff = 0; puff < 4; ++puff) {
                        const float x = puff * 118.f - 65 + (band % 2 ? drift : -drift);
                        C2D_DrawEllipseSolid(x, 18 + band * 65 + (puff % 2) * 18, 0.58f, 175, 78, tint);
                    }
                }
            } else if (effect.kind == "key_effect") {
                const bool burst = effect.variant == "key_burst";
                const float pulse = 1 + std::sin(t * 3.2f) * 0.07f;
                const auto color = burst ? rgba(255, 77, 77, 188) : rgba(234, 179, 8, 188);
                for (int ring = 0; ring < 2; ++ring) {
                    const float radius = (burst ? 66.f : 49.f) * pulse - ring * 12;
                    for (int i = 0; i < 24; ++i) {
                        const float a = t * 0.65f + i * 0.26179939f, b = a + 0.195f;
                        C2D_DrawLine(200 + radius * std::cos(a), 120 + radius * std::sin(a), color,
                            200 + radius * std::cos(b), 120 + radius * std::sin(b), color, 1.5f, 0.57f);
                    }
                }
            }
        }
    }
public:
    explicit StageView(std::string dir) : root(std::move(dir)) {
        std::ifstream images(root + "/images.tsv");
        std::string id;
        Tile tile;
        while (images >> id >> tile.sheet >> tile.index >> tile.x >> tile.y >> tile.w >> tile.h)
            tiles.emplace(id, tile);
        std::ifstream registry(root + "/parts.tsv");
        if (registry) {
            int character, index;
            std::string role;
            while (registry >> character >> role >> index >> id) {
                if (!parts.emplace(std::make_tuple(character, role, index), &tiles.at(id)).second)
                    throw std::runtime_error("duplicate character part");
            }
            if (!registry.eof() || parts.empty()) throw std::runtime_error("invalid parts.tsv");
        }
        std::ifstream busts(root + "/busts.tsv");
        std::string row;
        while (std::getline(busts, row)) {
            const auto cols = rl::split(row, '\t');
            if (cols.size() % 2 == 0) throw std::runtime_error("invalid busts.tsv");
            auto& parts = layouts[cols[0]];
            for (size_t n = 1; n < cols.size(); n += 2) parts.emplace_back(cols[n], cols[n + 1]);
        }
        if (tiles.empty() || (layouts.empty() && parts.empty())) throw std::runtime_error("missing texture index");
        std::ifstream effectIndex(root + "/effects.tsv");
        int effectId;
        SpriteEffect effect;
        while (effectIndex >> effectId >> effect.kind >> effect.variant >> id) {
            effect.tile = id == "-" ? nullptr : &tiles.at(id);
            if (!effects.emplace(effectId, effect).second) throw std::runtime_error("duplicate stage effect");
        }
        if (effectIndex.is_open() && !effectIndex.eof()) throw std::runtime_error("invalid effects.tsv");
        std::ifstream sources(root + "/image-sources.tsv");
        for (std::string sourcePath; sources >> id >> sourcePath;) {
            if (sourcePath == "ui/n_back02.png") {
                const auto found = tiles.find(id);
                if (found != tiles.end()) titleTile = &found->second;
            }
        }
    }
    void setTitle(u64 now) {
        C3D_FrameSync();
        layers.clear();
        background = nullptr;
        activeEffects = {};
        titleMode = true;
        transition = 0;
        wipe = 0;
        cue = now;
        for (auto it = sheets.begin(); it != sheets.end();) {
            if (!titleTile || it->first != titleTile->sheet) it = sheets.erase(it);
            else ++it;
        }
        if (titleTile && !sheets.count(titleTile->sheet)) {
            auto sheet = loadSheet(root + "/" + titleTile->sheet + ".t3x");
            auto texture = C2D_SpriteSheetGetImage(sheet.get(), 0).tex;
            C3D_TexSetFilter(texture, GPU_LINEAR, GPU_LINEAR);
            sheets.emplace(titleTile->sheet, std::move(sheet));
        }
    }
    void set(const rl::Stage& stage, const rl::Event& event, u64 now) {
        // Prior frame may still be reading an atlas we are about to release.
        C3D_FrameSync();
        titleMode = false;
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
            const auto visual = b.kind == 2 ? effects.find(b.sprite) : effects.end();
            auto& active = activeEffects[slot];
            if (visual == effects.end()) active = {};
            else {
                if (active.id != b.sprite) active = {b.sprite, now};
                if (visual->second.tile) used.insert(visual->second.tile->sheet);
            }
            if (b.kind != 1) continue;
            const int z = b.layer >= 0 ? b.layer : slot == 9 ? 499 : 20 + slot * 20;
            const auto push = [&](const Tile* tile, const Tile* other = nullptr) {
                if (!tile) return;
                layers.push_back({tile, other, b.x * scale, yOffset + b.y * scale,
                    b.scale / 100.f, b.alpha / 100.f, b.rotation, z, slot == 9});
                used.insert(tile->sheet);
                if (other) used.insert(other->sheet);
            };
            if (!parts.empty()) {
                push(part(b.character, "body"));
                if (b.hasFace) {
                    push(part(b.character, "brow", b.face[0]));
                    push(part(b.character, "eye", b.face[1]), part(b.character, "eye", b.face[4]));
                    push(part(b.character, "mouth", b.face[2]));
                    push(part(b.character, "color", b.face[3]));
                }
                for (int item = 1; item <= 10; ++item)
                    if (b.items & (1 << item)) push(part(b.character, "item", item - 1));
            } else {
                const auto found = layouts.find(key(b));
                if (found == layouts.end()) continue;
                for (const auto& [open, closed] : found->second)
                    push(&tiles.at(open), closed == "-" ? nullptr : &tiles.at(closed));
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
        color = rgba(stage.red, stage.green, stage.blue);
        wipe = stage.wipe;
        wipeColor = stage.wipeColor;
        transition = event.kind == rl::Event::Wait && event.wait != "wait" ? 1 : 0;
        duration = event.duration;
        cue = now;
    }
    void drawPortrait(u64 now, float right, float top, float bottom) {
        const bool blink = blinkAt(now);
        for (const auto& layer : layers) {
            if (!layer.portrait) continue;
            const auto& tile = *(blink && layer.closed ? layer.closed : layer.open);
            const float sx = layer.scale * std::cos(layer.rotation * 0.01745329252f);
            const float sy = layer.scale;
            const float x = layer.x + tile.x * sx, y = layer.y + tile.y * sy;
            const float w = tile.w * sx, h = tile.h * sy;
            const float x0 = std::max(0.f, std::min(x, x + w)), x1 = std::min(right, std::max(x, x + w));
            const float y0 = std::max(top, y), y1 = std::min(bottom, y + h);
            if (x0 >= x1 || y0 >= y1) continue;

            // Clip the atlas quad in screen space while keeping its original UV orientation.
            auto sprite = image(tile);
            auto crop = *sprite.subtex;
            const float u0 = ((w > 0 ? x0 : x1) - x) / w, u1 = ((w > 0 ? x1 : x0) - x) / w;
            const float v0 = (y0 - y) / h, v1 = (y1 - y) / h;
            const auto trim = [](float& first, float& last, float begin, float end) {
                const float delta = last - first;
                last = first + delta * end;
                first += delta * begin;
            };
            if (Tex3DS_SubTextureRotated(&crop)) {
                trim(crop.left, crop.right, v0, v1);
                trim(crop.top, crop.bottom, u0, u1);
            } else {
                trim(crop.left, crop.right, u0, u1);
                trim(crop.top, crop.bottom, v0, v1);
            }
            sprite.subtex = &crop;
            C2D_ImageTint tint;
            C2D_AlphaImageTint(&tint, layer.alpha);
            const C2D_DrawParams params{{w > 0 ? x0 : x1, y0, w > 0 ? x1 - x0 : x0 - x1, y1 - y0},
                {0.f, 0.f}, 0.96f, 0.f};
            C2D_DrawImage(sprite, &params, &tint);
        }
    }
    void drawRegion(const Tile& tile, float sx, float sy, float sw, float sh,
                    float dx, float dy, float dw, float dh, float depth, float alpha = 1.f) {
        auto sprite = image(tile);
        auto crop = *sprite.subtex;
        const float u0 = sx / tile.w, u1 = (sx + sw) / tile.w;
        const float v0 = sy / tile.h, v1 = (sy + sh) / tile.h;
        const auto trim = [](float& first, float& last, float begin, float end) {
            const float delta = last - first;
            last = first + delta * end;
            first += delta * begin;
        };
        trim(crop.left, crop.right, u0, u1);
        trim(crop.top, crop.bottom, v0, v1);
        sprite.subtex = &crop;
        C2D_ImageTint tint;
        C2D_AlphaImageTint(&tint, alpha);
        const C2D_DrawParams params{{dx, dy, dw, dh}, {0.f, 0.f}, depth, 0.f};
        C2D_DrawImage(sprite, &params, &tint);
    }
    void draw(u64 now, bool separatePortrait = false) {
        const double elapsed = (now - cue) / double(SYSCLOCK_ARM11);
        if (titleMode) {
            C2D_DrawRectSolid(0, 0, 0, 400, 240, rgba(242, 240, 244));
            if (titleTile) {
                const float drift = static_cast<float>(std::sin(elapsed * 0.35) * 16.0);
                drawRegion(*titleTile, 0, 0, 560, 52, -24 + drift, 2, 448, 44, 0.12f, 0.92f);
                drawRegion(*titleTile, 0, 0, 560, 52, -24 - drift * 0.6f, 14, 448, 36, 0.14f, 0.55f);
                drawRegion(*titleTile, 0, 96, 386, 234, -10, 26, 386 * 0.82f, 234 * 0.82f, 0.25f);
                drawRegion(*titleTile, 406, 194, 162, 62, 245, 118, 162 * 0.90f, 62 * 0.90f, 0.35f);
            }
            C2D_DrawRectSolid(0, 218, 0.72f, 400, 22, rgba(15, 21, 30, 236));
            return;
        }
        C2D_DrawRectSolid(0, yOffset, 0, 400, 225, color);
        if (background) C2D_DrawImageAt(image(*background), 0, yOffset, 0.1f);
        const bool blink = blinkAt(now);
        for (const auto& layer : layers) {
            if (separatePortrait && layer.portrait) continue;
            const auto& tile = *(blink && layer.closed ? layer.closed : layer.open);
            C2D_ImageTint tint;
            C2D_AlphaImageTint(&tint, layer.alpha);
            const float horizontal = std::cos(layer.rotation * 0.01745329252f);
            C2D_DrawImageAt(image(tile), layer.x + tile.x * layer.scale * horizontal,
                layer.y + tile.y * layer.scale, 0.2f, &tint, layer.scale * horizontal, layer.scale);
        }
        drawEffects(now);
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
