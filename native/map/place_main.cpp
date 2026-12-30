// junction_place FILE PLACE DIRECTORY [--root ROOT]: a drive at a real place made ready without Node, from the stored place FILE (port/place-kit.mjs)
// and the `place` of a reset as JSON; the directory is what `node port/drive-package.mjs PLACE DIRECTORY` writes. With a list of seeds,
// one directory each: DIRECTORY/<id>/seed-<seed>. Prints the scenario's hash. ROOT is the project whose files the stored place must be of.
#include <filesystem>
#include <fstream>
#include <iostream>
#include <optional>
#include <sstream>

#include "place_open.h"
#include "place_sources.h"

namespace fs = std::filesystem;
using namespace junction::map;

namespace {

void write(const fs::path& directory, const std::vector<std::pair<std::string, std::string>>& files) {
    fs::create_directories(directory);
    fs::remove(directory / "drive.json"); // of an earlier writing: a directory is whole when it has its drive.json, the last file written
    for (std::size_t i = 1; i < files.size(); ++i) {
        fs::remove(directory / files[i].first); // ext4 waits for the disk where a file is written over (0.2 s)
        std::ofstream file(directory / files[i].first, std::ios::binary | std::ios::trunc);
        file.write(files[i].second.data(), static_cast<std::streamsize>(files[i].second.size()));
        file.close();
        if (!file) throw std::runtime_error("cannot write " + (directory / files[i].first).string());
    }
}

} // namespace

int main(int argc, char** argv) {
    std::vector<std::string> given(argv + 1, argv + argc);
    std::string root = JUNCTION_ROOT;
    if (given.size() == 5 && given[3] == "--root") { root = given[4]; given.resize(3); }
    if (given.size() != 3) {
        std::cerr << "usage: junction_place STORED_PLACE PLACE_JSON DIRECTORY [--root PROJECT]\n";
        return 2;
    }
    js::Value spec;
    try {
        spec = js::parse(given[1]);
    } catch (const js::SyntaxError& error) {
        std::cerr << "PLACE is not JSON: " << error.what() << "\n";
        return 2;
    }
    // Named also where there is nothing to read; quotes of a shell around the place, without what a stored place leaves open.
    const std::string make = place::make_command(given[0], spec);
    try {
        std::ifstream file(given[0], std::ios::binary);
        if (!file) {
            std::cerr << "there is no stored place " << given[0] << "; make it (this needs Node) with\n  " << make << "\n";
            return 1;
        }
        std::ostringstream bytes;
        bytes << file.rdbuf();
        std::optional<place::Kit> kit;
        try {
            kit.emplace(bytes.str());
            kit->require_current(root);
            if (kit->native_sources() != JUNCTION_PLACE_SOURCES) {
                std::cerr << "cannot use the stored place " << given[0] << ": it is of another version of native/map than this junction_place; build native/map again (cmake --build)\n";
                return 1;
            }
            kit->require_place(spec);
        } catch (const std::exception& error) {
            std::cerr << "cannot use the stored place " << given[0] << ": " << error.what() << "; make it again (this needs Node) with\n  " << make << "\n";
            return 1;
        }
        const js::Value* seeds = spec.object.find("seed");
        if (!seeds || seeds->kind != js::Value::Kind::Array) {
            const auto files = kit->open(spec);
            write(given[2], files);
            std::cout << files[0].second << "\n";
            return 0;
        }
        const js::Value list = *seeds;
        const js::Value* id = spec.object.find("id");
        for (const js::Value& seed : list.array) {
            js::Value one = spec;
            one.object.set("seed", seed);
            const auto files = kit->open(one);
            const fs::path to = fs::path(given[2]) / (id ? id->string : "area") / ("seed-" + js::stringify(seed));
            write(to, files);
            std::cout << files[0].second << " " << to.string() << "\n";
        }
        return 0;
    } catch (const std::exception& error) {
        std::cerr << error.what() << "\n";
        return 1;
    }
}
