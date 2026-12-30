#!/bin/bash
# setup.sh start|graphics|stop: CARLA 1.0 on a Colab T4 session (run there, as root). The server refuses root, so it runs as user carla.
# The T4's Vulkan driver loads through libEGL_nvidia; through libGLX_nvidia it fails with ERROR_INCOMPATIBLE_DRIVER.
set -eu; D=/content/carla10 S=$D/Carla-1.0-Linux-Shipping
gone() { pkill -9 -u carla || true; for _ in $(seq 30); do ss -ltn | grep -qE ':(2000|8000) ' || return 0; sleep 1; done; }
[ "$1" = stop ] && { gone; exit; }
if [ ! -d "$S" ]; then # 14.1 GB, sha256 01581e8c6ef48b10094ed564129c74028ba65c10f7cd048da78d8e022881be0c
  mkdir -p $D; curl -sSfL https://downloads.carlasim.com/Linux/CARLA_1.0.tar.gz | tar xz -C $D
  id carla > /dev/null 2>&1 || useradd -m carla; chown -R carla $D; apt-get -qq update; apt-get -qq install -y libvulkan1 libomp5 xdg-user-dirs
  mkdir -p /etc/vulkan/icd.d; echo '{"file_format_version":"1.0.0","ICD":{"library_path":"/usr/lib64-nvidia/libEGL_nvidia.so.0","api_version":"1.4.312"}}' > /etc/vulkan/icd.d/nvidia_icd.json
  pip install -q uv; uv venv -q /content/v2; uv pip install -q --python /content/v2/bin/python "$(find $S -name "carla-*cp313*.whl")"
fi
gone; [ "$1" = graphics ] && M=-RenderOffScreen || M=-nullrhi
su carla -c "cd $S; LD_LIBRARY_PATH=/usr/lib64-nvidia nohup setsid ./CarlaUnreal.sh $M -nosound -quality-level=Low -carla-rpc-port=2000 > /tmp/carla.log 2>&1 &"
for _ in $(seq 60); do sleep 5; ss -ltn | grep -q ":2000 " && exit 0; done; tail -20 /tmp/carla.log; exit 1
