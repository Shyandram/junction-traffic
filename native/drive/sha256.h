// SHA-256 (FIPS 180-4) of text given piece by piece.
#pragma once

#include <array>
#include <cstdint>
#include <string>

namespace junction::drive {

class Sha256 {
public:
    void update(const std::string& bytes);
    std::string hex() const;  // of what was given so far

private:
    void compress(const unsigned char* block);
    std::array<uint32_t, 8> state_{0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19};
    std::string rest_;  // less than a block
    uint64_t size_ = 0;
};

}  // namespace junction::drive
