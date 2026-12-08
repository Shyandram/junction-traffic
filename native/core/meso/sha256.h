// SHA-256 (FIPS 180-4) of a byte string, as lowercase hex. Used for fd_sha256 and the run digest of the meso CLI.
#pragma once

#include <string>

namespace junction::meso {

std::string sha256_hex(const std::string& bytes);

} // namespace junction::meso
