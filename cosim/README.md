# SUMO 跨區橋接 · SUMO co-simulation

[橋接程式](bridge.mjs)負責交換車輛。[邊界連線](boundary-transport.mjs)處理每步訊息，[TraCI 用戶端](traci.mjs)負責和 SUMO 通訊。比較方式見 [C++ 核心與 SUMO](../docs/sumo-cosim-and-native-core.md)。

從專案根目錄使用 Node.js 24 執行以下測試。測試在本機建立模擬端點，檢查訊息的先後順序與錯誤處理。這一步無需另外啟動 SUMO。

Run this check from the project root with Node.js 24. It uses a local test server to exercise the transport protocol and error handling. Live co-simulation requires a separate SUMO installation.

```sh
node --test cosim/boundary-transport.test.mjs
```

使用實際連線前，先核對兩側車道的方向與長度、每步時間和每個出口的接收容量。[車道對應](lane-map.mjs)和[號誌處理](signals.mjs)分別處理車道和燈號。此處提供的通訊測試無法驗證實際路口的交通量。
