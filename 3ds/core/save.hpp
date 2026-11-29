#pragma once
#include "vm.hpp"
#include <optional>

namespace rl {
class Saves {
    std::string root, content;
    std::string read(const std::string& name, bool rejectInvalid = false) const;
    void write(const std::string& name, const std::string& body) const;
public:
    static constexpr int manualCount = 9;
    static constexpr int autoSlot = manualCount;
    Saves(std::string dir, std::string contentId);
    std::optional<Progress> progress() const;
    void progress(const Progress& value) const;
    std::optional<Session> slot(int n, std::string* timestamp = nullptr) const;
    void slot(int n, const Session& value, const std::string& timestamp = {}) const;
};
}
