# Junction Phase 0 授權與驗收

專案按 1 到 2 人全職、總工期約 12 到 15 個月規劃。Phase 0 依既有公開條款規劃資料使用，以合成場景定義介面。Junction 規劃公開原始碼，供非商業學術研究、教學及相關用途。正式程式碼授權待定。 [OSI 開源定義](https://opensource.org/osd)

## 授權查核

外部模擬器、程式庫、範例資產、圖資和其他資料的查核見 [外部研究、比較基準與授權紀錄](external-research-and-reuse.md)。

| 成果或資料 | 目前可確認的條件 | 使用方式 |
| --- | --- | --- |
| HetroD | 官方轉換工具庫將資料列為 CC BY-NC-SA 4.0。leveLXData 樣本申請表另要求樣本只供申請用途，且不得轉交。 | 有可用資料時，按實際取得版本與附帶條款做本地研究。公開範例使用合成資料。 |
| HetroD 衍生成果 | 申請表與工具庫描述的範圍不同，亦未逐項說明重播片段及模型權重的公開條件。 | 公開實際條款已涵蓋的成果。權限未明的轉換地圖、重播片段和模型權重留在本地。 |
| WOMD | Waymo 有非商業資料授權，另對訓練模型的分發與署名訂有條件。 | 以所用版本的條款支援短時方法對齊。若模型同時使用 WOMD 與 HetroD，公開前依兩套條款檢視權重的分發條件。 |
| AMIT-SI | 陽明交大 Dataverse 4.3 版以 CC BY-NC 4.0 公開。資料頁要求引用資料記錄及其描述，並致謝原始拍攝來源交通部運輸研究所。 | 由原始發布處取得檔案供非商用實測重播。以版本及附件雜湊固定來源，公開工具與彙總結果。 [AMIT-SI 資料記錄](https://dataverse.lib.nycu.edu.tw/dataset.xhtml?persistentId=doi%3A10.57770%2F2SFJ2G) |

[HetroD 專案](https://hetroddata.github.io/HetroD/) · [HCIS-Lab 轉換工具與授權說明](https://github.com/HCIS-Lab/DroneTrafficTools#license) · [leveLXData 樣本申請](https://levelxdata.com/hetrod-dataset/) · [Waymo 資料授權與競賽條款](https://waymo.com/open/terms/)

首個可公開執行的範例採合成路口。研究者已有可用的外部資料時，可在本地以匯入器重播。台灣機車行為與長時閉環的實證驗證需要含本地交通行為的連續資料。WOSAC 2025 的參賽規則限制訓練與驗證資料來源，使用 HetroD 微調的結果先以本地比較呈現，正式提交資格以適用規則確認。 [Waymo 競賽條款](https://waymo.com/open/terms/)

## 完成條件

- [x] 確認專案預定的用途與公開方式，記錄公開可查的資料條款。
- [x] 寫出 [統一場景格式與 `step()` 介面 v0 草案](scenario-step-v0.md)。
- [x] 用 20 分鐘合成場景核對 v0 重播欄位、ENU 座標、時間、號誌與停止線的對應。
