# H2｜六車停線放行為何每車相隔 51 tick

**結論。** 在 224b4eb 的合成直行路口，第二車已經起步，碰到出口接收空間檢查，又在綠燈下停到零。前車通過長 20 m 的連接段並騰出出口車長與間距之後，第二車才跨線。六輛車逐一重複從近乎相同的位置、以相同加速度放行，形成 51 tick 的週期。只切換已存在的同向跟進選項，五個跟車時距的平均就從 **5.105 s 降到 2.603 s**。這把本場景的首要限制定位在接收空間與起步加速的組合；剩餘 2.603 s 仍包含出口判斷與車列起動，不能全歸到跟車參數。

## 可重現的量測

來源為 224b4eb 的 research/corridor-rest-snap-scene.mjs:3–20、corridor-g27-rest-snap.test.mjs:136–150。六輛相同乘用車，一條直行道、一個綠相；step=0.1001001 s。Actions 46666286204 的量測彙整於 f56ec1b 的 census-task-5.md:483–484。本次從 Git 物件取同版程式到暫存目錄，JS、off、無起步延遲，兩個短執行各自用 thermal-run 12 82 與 .junction-env/node/bin/node。持續 600 tick，只收 signal_pass 與少數幀；兩次 exit 0，最高取樣溫度分別 40、41 °C。

|同一場景唯一變因|v1 至 v6 跨線 tick|五個間隔（tick）|平均|
|---|---|---|---|
|原設定|301、352、403、454、505、556|51、51、51、51、51|5.1051 s|
|through.allow_concurrent_followers=true|301、329、352、380、403、431|28、23、28、23、28|2.6026 s|

下表 x 是車身中心的世界橫軸座標（停止線為 0 m），速率為 m/s。第二車於原設定 tick 320 已動，340 再次停住；直到 351 還報 downstream_queue。兩組在 tick 320 的第二車均為 x=−5.92、v=3.33，分岔發生在靠近停止線時。開啟同向跟進後 v2 於 329 以 5.43 m/s 越線；v3 仍在 349–351 被出口擋住，故時距交替。

|原設定 tick|前車 x／速率|第二車 x／速率|第二車狀態|
|---|---|---|---|
|300|−2.32／0|−8.74／0|queue|
|320|2.74／4.80|−5.92／3.33|行進|
|340|17.40／9.61|−2.32／0|downstream_queue|
|351|29.57／12.25|−2.32／0|downstream_queue|
|352|30.82／12.49|−2.29／0.24|signal_pass|

重播方法：在 224b4eb 用 createRestSnapScene({behaviourLegacy:"off",duration:600})，另一組僅設定 scene.map.movements[0].allow_concurrent_followers=true。對各自的新 CorridorWorld reset 後逐步收 events 中的 signal_pass，逐車用 observation.agents 的 position_m[0] 和 velocity_mps 向量長度查核。同一 thermal-run 僅啟動一個短場景。

## 逐項歸因

|項目|程式與量測|解釋|
|---|---|---|
|出口空間|corridor-world.mjs:814–816、864–870、1077、1423–1432；roomAhead:657–679。20 m 連接段見 scene:6–9。|原設定從 entry 掃至 exit+本車長，roomAhead 再扣 standstill gap；前車即使駛離停線仍擋住下一輛。開關將起算點移到 exit，仍要求有出口空間。配對差 2.5025 s/輛，為此場景的總效果，包含解除限制後省下的二次起步。|
|加速度與幾何|world:1531–1532、1686–1687；原組 v1 由 tick 300 的 0 到 320 的 4.80，約 2.40 m/s²，tick 351 車心為 29.57 m。|[推導] 51 步的半隱式等加速位移 a·dt²·51·52/2 約 31.9 m；自 −2.32 m 起算到約 29.6 m，與實測相符。這是前車清空接收區的時間尺度。沒有獨立改加速度，不能再把 2.5025 s 分攤成可相加的秒數。|
|起步反應|queue-start:36–38、53–75；census-task-5:483。六組交叉（兩種 flag × none/head/queue）跟車平均皆 5.11；首車綠至過線為 0.1／0.9／1.5 s，依設定而異。|起步抽樣確實能移動首車，未改變這六組的平均跟車時距。|
|跟車、靜止間距|world:322–326、657–679；corridor-leader-braking.mjs:23；corridor-longitudinal.mjs:23–42。原場景 tick 300 前兩車中心距約 6.42 m，tick 320 後車已動。|off 的 1 s 基本時距及移動前車煞距影響起步軌跡。pre-g27 的靜止牆模型也量得 51 tick；單靠更換模型不能解釋這個週期。|
|低速時距、起步加速修正|world:323–326、corridor-leader-braking.mjs:36–37、50–51；scene:14–17 沒有選配。|兩種選配在原場景皆未啟用，沒有調參效果可分配。基本跟車時距仍適用於 off。|
|黃燈與需求|scene:12–20。15 tick 一輛，共六輛；tick 300 轉綠後全窗綠。rest-snap.test:93–102 證明綠前已排隊。|量測窗黃燈 0 tick；到達間隔不限制這次既有車列的放行。|

## 文獻比較及第 4 期選項

美國 FHWA 的號誌設計近似採 1,800 輛／每車道有效綠燈小時，即飽和放行約 2 s/輛。理想參考為約 3.6 m 寬的直行車道、無路側與行人等干擾；飽和量測通常自約第四車取樣。起步損失時間常取每綠相約 2 s，是綠初數車相對穩定放行所多用的時間；每車的飽和時距與每相的起步損失是兩個不同量。此處六車平均只有五個跟車間隔。沒有取得同車道的台灣實測值，不能把美國近似當作本場址的簽核門檻。[FHWA Traffic Signal Timing Manual, ch. 3](https://ops.fhwa.dot.gov/publications/fhwahop08024/chapter3.htm) · [FHWA Signalized Intersections: Informational Guide, ch. 7](https://www.fhwa.dot.gov/publications/research/safety/04091/07.cfm)

[建議，待簽核] 保留原案例作「接收空間必須清空」的回歸；為符合保護直行條件的案例另列「允許同向跟進」組。先比較逐車跨線速度、重新停住的次數與出口是否回堵，並以同一位置定義分別報首車、各車頭時距及第四車以後的樣本數。另一選項是更改普遍接收政策，但會波及衝突、平交道及有限出口，須先驗證路權、安全及確有可停空間。單調起步延遲、低速 headway 或加速度以追求 2 s 會把出口限制混進駕駛校準；本輪沒有擬合或採用新規則。
