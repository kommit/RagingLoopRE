#pragma once
#include "vm.hpp"
#include <optional>

namespace rl {
class Saves {
    std::string root, content;
    std::string read(const std::string& name) const;
    void write(const std::string& name, const std::string& body) const;
public:
    Saves(std::string dir, std::string contentId);
    std::optional<Progress> progress() const;
    void progress(const Progress& value) const;
    std::optional<Session> slot(int n) const;
    void slot(int n, const Session& value) const;
};
}
