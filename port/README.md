# 自駕程式介面 · Driving with Python

[English overview](../README.md) · [繁體中文](../README.zh-TW.md) · [Build instructions](../BUILDING.en.md)

## 試跑九個合成情境 · Run the nine synthetic scenarios

在專案根目錄執行下列指令。需要 Python 3.10 以上和 Node.js 24。這個範例只用 Python 標準函式庫。若找不到 `node`，將 `JUNCTION_NODE` 設為執行檔的完整路徑。

Run these commands from the project root with Python 3.10 or newer and Node.js 24. The example uses only the Python standard library. Set `JUNCTION_NODE` to the Node executable if it is outside your search path.

```sh
python3 port/python/examples/public_exam.py --list
python3 port/python/examples/public_exam.py --scenario weather/crosswalk-fog --seed 1
python3 port/python/examples/public_exam.py --seed 1
```

| 情境代號 | 內容 | Scenario |
| --- | --- | --- |
| `arterial-filtering/mixed-queued` | 機車在排隊車陣中穿行 | Scooters filtering through a queue |
| `arterial-filtering/straight-street` | 機車在直路上從旁通過 | Scooters passing on a straight street |
| `two-stage-left/cross-traffic` | 待轉區的橫向車流 | Cross traffic at a two-stage left turn |
| `unsignalized/taiwan-outage` | 支道遇到號誌停電 | Entering from a side street during a signal outage |
| `unsignalized/all-way-stop` | 各方向停車再開 | Staggered arrivals at an all-way stop |
| `narrow-road/meeting` | 窄路會車 | Meeting on a narrow road |
| `pedestrian/early-red` | 行人號誌提早轉紅 | An early red pedestrian signal |
| `weather/crosswalk-fog` | 霧中接近行穿線 | Approaching a crosswalk in fog |
| `incident/bridge-staged` | 封橋後分階段恢復通行 | Staged reopening of a bridge |

省略 `--scenario` 會依表列順序跑完九題。開發用種子範圍為 1 到 1000，預設 1。範例將車速上限設為每秒 10 公尺。模擬器仍會處理跟車、讓行和煞車，這些結果無法評估自駕安全性。

Omit `--scenario` to run all nine in order. The development seed defaults to 1 and must be between 1 and 1000. The example caps speed at 10 m/s. The simulator handles following, yielding and braking. These runs cannot establish driving safety.

每行 JSON 記錄一趟結果。先看 `end_reason` 是否為 `goal_reached`，再看 `truncated` 是否為 `false`。`sha256` 代表情境輸入。後端不同時，即使情境雜湊相同，完成步數 `steps` 仍可能不同。比較時請一起記下版本、後端、情境代號和種子。

Each JSON line describes one run. Check for `end_reason` equal to `goal_reached` and `truncated` equal to `false`. The `sha256` field identifies the input scenario. Different backends can take different numbers of `steps` with identical inputs. Record the release, backend, scenario ID and seed together.

## 切換後端 · Select a backend

預設使用 JavaScript。要改用 C++ 命令列後端，先依首頁指示在 `build/` 編譯，再執行下列指令。只設定 `JUNCTION_CORE_CLI` 會指定執行檔位置，仍需設定 `JUNCTION_PORT_BACKEND=cpp` 才會切換。

JavaScript is the default. To run the C++ command-line backend, build in `build/` as shown in the project README, then run the following shell command. Set both variables. The CLI path alone leaves the default backend selected.

```sh
JUNCTION_PORT_BACKEND=cpp JUNCTION_CORE_CLI="$PWD/build/junction_core_cli" \
  python3 port/python/examples/public_exam.py --seed 1
```

在這九題中，JavaScript 預設用車頭通過出口線判定離場，C++ 命令列預設等車身中心抵達路線終點。種子為 1 時，兩者都到達目標，C++ 多走 2 至 13 步。指定相同出口容量後可作另一組比較，但這會改變情境輸入，請分開記錄。

For these nine scenarios the JavaScript default checks the front of the vehicle at the exit. The C++ CLI default waits for its centre. With seed 1, both reached the goal and the C++ CLI took 2 to 13 additional steps. Specifying the same exit capacity in both schedules creates a separate experiment with different inputs.

## 自訂動作 · Send your own actions

[範例程式](python/examples/public_exam.py)透過 [Client](python/junction_gym/client.py) 啟動 [Node 伺服器](server.mjs)。使用 `junction-av-v1` 協定，標準輸入和輸出每行一則 JSON。以下指令依序完成握手、開場、前進一步和關閉。每次 `step` 的 `tick` 要比前一次回覆多 1。

The [example](python/examples/public_exam.py) starts the [server](server.mjs) through the Python [Client](python/junction_gym/client.py). The `junction-av-v1` protocol uses one JSON request and one reply per line over standard input and output. This shell example opens a session, resets the scenario, advances one step and closes. Each step must use the previous reply's tick plus one.

```sh
node port/server.mjs <<'REQUESTS'
{"type":"hello","id":1,"protocol_version":"1.0"}
{"type":"reset","id":2,"scenario_id":"narrow-road/meeting","seed":1}
{"type":"step","id":3,"tick":1,"action":{"max_speed_mps":10}}
{"type":"close","id":4}
REQUESTS
```

## 選用 Gymnasium · Optional Gymnasium interface

需要陣列觀測時，可在虛擬環境中執行 `python3 -m pip install -e port/python`，安裝 Gymnasium 與 NumPy。詳見 [Python 環境](python/junction_gym/env.py)和[地點駕駛指南](../docs/driving-guide.md)。

For array observations, run `python3 -m pip install -e port/python` in a virtual environment to install Gymnasium and NumPy. See the [environment implementation](python/junction_gym/env.py) and the [driving guide in Chinese](../docs/driving-guide.md).

```python
import junction_gym

env = junction_gym.make("narrow-road/meeting")
try:
    observation, info = env.reset(seed=1)
    observation, reward, terminated, truncated, info = env.step(0)
finally:
    env.close()
```
