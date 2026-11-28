#pragma once
#include "vm.hpp"
#include <fstream>
#include <sstream>
#include <stdexcept>

class FrontendData {
public:
    struct Chapter { std::string id, title, entry; };
    struct Item { std::string id, title, detail; };
    struct Edge { std::string label; int row, column, type, blank; };
    std::vector<Chapter> chapters;
    std::map<std::string, std::vector<Item>> library;
    std::map<std::string, std::vector<Edge>> edges;

    explicit FrontendData(const std::string& root) {
        std::ifstream input(root + "/frontend.tsv");
        std::string line;
        while (std::getline(input, line)) {
            auto row = rl::split(line, '\t');
            if (row.size() < 3 || row.size() > 4 || row[1].empty() || row[2].empty())
                throw std::runtime_error("invalid frontend.tsv");
            if (row[0] == "chart" && row.size() == 4) {
                chapters.push_back({row[1], row[2], row[3]});
            } else if (row[0] == "edge" && row.size() == 4) {
                Edge edge{row[2], 0, 0, 0, 0};
                std::istringstream fields(row[3]);
                if (!(fields >> edge.row >> edge.column >> edge.type >> edge.blank))
                    throw std::runtime_error("invalid chart connector");
                edges[row[1]].push_back(std::move(edge));
            } else {
                auto detail = row.size() == 4 ? row[3] : "";
                for (size_t i = 0; (i = detail.find("\\n", i)) != std::string::npos; ++i)
                    detail.replace(i, 2, 1, '\n');
                library[row[0]].push_back({row[1], row[2], std::move(detail)});
            }
        }
        if (input.is_open() && (!input.eof() || chapters.empty()))
            throw std::runtime_error("invalid frontend catalog");
    }
    const std::vector<Item>& items(const std::string& group) const {
        const auto found = library.find(group);
        static const std::vector<Item> empty;
        return found == library.end() ? empty : found->second;
    }
};
