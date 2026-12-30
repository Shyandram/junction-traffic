// stdin: u32 vertices, u32 indices, u32 target indices, float xyz[vertices], u32 index[indices]; stdout: u32 count, u32 index[count].
// Edge-collapse simplification (meshoptimizer), falling back to the sloppy one where thin twigs stop the collapse.
#include <cstdio>
#include <vector>
#include "meshoptimizer.h"
int main() {
  unsigned head[3];
  if (fread(head, 4, 3, stdin) != 3) return 1;
  std::vector<float> xyz(head[0] * 3u);
  std::vector<unsigned> in(head[1]), out(head[1]);
  if (fread(xyz.data(), 4, xyz.size(), stdin) != xyz.size() || fread(in.data(), 4, in.size(), stdin) != in.size()) return 1;
  size_t n = meshopt_simplify(out.data(), in.data(), in.size(), xyz.data(), head[0], 12, head[2], 0.05f);
  if (n > head[2] * 3 / 2) n = meshopt_simplifySloppy(out.data(), in.data(), in.size(), xyz.data(), head[0], 12, head[2], 1.0f);
  unsigned count = unsigned(n);
  fwrite(&count, 4, 1, stdout);
  fwrite(out.data(), 4, n, stdout);
  return 0;
}
