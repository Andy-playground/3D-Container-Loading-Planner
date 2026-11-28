# 3D Container Loading Planner

3D 貨櫃裝載規劃器 — 純前端、無需 build、瀏覽器即開即用、完全離線可用。

> 📐 完整設計規格請見 [SDD.md](./SDD.md)

## 功能

### 核心
- ✅ 10 款內建貨櫃（Ocean / Truck / Rail）+ **自訂貨櫃尺寸**（v3.0）
- ✅ **自動選櫃 AUTO**：演算法評比所有櫃型，自動挑最佳方案（v3.0）
- ✅ 多貨物類型混裝、Extreme-Point 3D bin-packing 演算法
- ✅ **策略組合搜尋**：同一份貨試多種排序 × 擺放順序 × 方向，取最好的方案；不論 1 種或上百種 SKU 都維持穩定品質，且保證不劣於單次排法（v3.3）
- ✅ **兩階段搜尋**：先探索多種排法組合，再從最佳方案重新排列、精煉；達到理論下界即提早結束並標示「已證明為最少櫃數」（v3.4）
- ✅ **背景計算 + loading 畫面**：計算在 Web Worker 中進行，顯示進度與目前最佳，完成後才呈現結果；可隨時「停止並採用目前最佳」（v3.4）
- ✅ 多貨櫃自動展開
- ✅ 約束：重量、堆疊層數、支撐比例、頂壓承重、面朝上
- ✅ 旋轉軸向（yaw / pitch / roll）+ This-Side-Up
- ✅ 裝載優先權（normal / urgent / lifo）+ **同 SKU 空間聚集**（v3.0）
- ✅ **LIFO 保證通道淨空**：後裝先卸的貨物與櫃門之間不會被其他貨物擋住（v3.2）
- ✅ 修改貨物或貨櫃後**自動重新裝載**，畫面、統計與匯出永遠一致（v3.2）

### 貨物管理
- ✅ **貨物編輯／複製／顯示隱藏**（v3.0）
- ✅ **CSV 貨物清單匯入 + 範本下載**（v3.0）
- ✅ 常用尺寸 preset（歐規／美規棧板、標準紙箱、油桶）（v3.0）
- ✅ localStorage 自動存檔 + JSON 匯入/匯出（含自訂貨櫃）
- ✅ 計畫名稱（顯示於所有報表）（v3.0）

### 3D 視覺化
- ✅ Three.js + OrbitControls（**已 vendor 進專案，離線可用**）
- ✅ Door 指示、staircase packing、貨物面標籤（5 面）
- ✅ **裝載順序播放器**：slider + 動畫逐箱重播裝載過程（v3.0）
- ✅ 點擊箱子顯示明細（含裝載序）、變更貨櫃自動 re-pack
- ✅ 透明度調節、COG 顯示開關、響應式 UI

### 分析與報表
- ✅ 重心 (COG) 計算 + 3D 標示
- ✅ 軸載重均衡（truck only）+ **左右橫向平衡警示**（v3.0）
- ✅ **未裝載原因報告**（超尺寸／超重／空間不足）（v3.0）
- ✅ TXT / CSV / 列印-PDF 匯出（依**裝載順序**排列）
- ✅ **PDF 報告內嵌 3D 快照**、貨物彙總表（v3.0）
- ✅ **3D 截圖 PNG 匯出**（v3.0）
- ✅ 中／英文 i18n 切換

## 快速開始

### 本機伺服器
本專案使用 ES modules，瀏覽器不允許從 `file://` 載入，因此**無法直接雙擊 `index.html`**，需透過本機 HTTP 伺服器開啟（Three.js 已 vendor 至 `vendor/`，無需網路）。
```bash
python3 serve.py 8765
```
然後開啟 http://localhost:8765

`serve.py` 只監聽本機（127.0.0.1），並送出 no-cache header。請不要改用 `python3 -m http.server`：它允許瀏覽器快取，更新程式後可能載到舊的模組。

### 執行演算法測試
```bash
npm test
```
測試涵蓋 packer 裝載、承重鏈（含塞進懸空處的箱子）、LIFO 通道、未裝載原因、packAuto、groupSameSku、搜尋不劣於單次排法且結果可重現、達到下界提早結束、精煉不劣於探索、計算工作的進度／停止／時間上限，以及 COG / 軸載 / 橫向平衡 / loadSeq / i18n 鍵一致性（共 98 斷言）。

### 執行品質基準測試
```bash
npm run bench                 # 14 個產業情境 × 8 題（約 10–15 分鐘）
node bench/run.js --seeds 3 --only ecommerce,pallets
node bench/run.js --no-refine --work 36e6   # 只跑第 1 階段、較小預算
```
每題比較單次排法與搜尋的櫃數、單櫃裝載率、耗時，對照理論下界，並以獨立驗證器檢查所有裝載規則。結果與方法見 `docs/OPTIMIZATION_STUDY.md`。

### CSV 匯入格式
側欄「下載 CSV 範本」可取得範本，欄位：
```
name, length_cm, width_cm, height_cm, weight_kg, quantity, color, max_stack_layers, max_load_on_top_kg, this_side_up, priority,
allow_yaw, allow_pitch, allow_roll, support_ratio_pct, group_same_sku
```
只有長寬高為必填；布林欄位用 `1`/`0`。欄位內容可用雙引號包住，內含逗號或換行皆可。

## 檔案結構

```
.
├── index.html              # 入口
├── SDD.md                  # 系統設計文件
├── docs/
│   ├── ALGORITHM_REVIEW.md # 堆疊演算法評估報告（正確性/效能/測試缺口）
│   ├── OPTIMIZATION_STUDY.md # 演算法最佳化研究與產業情境基準測試結果（v3.3）
│   └── container-specs.pdf # 海運貨櫃規格表（內建櫃型尺寸的來源）
├── package.json
├── serve.py                # 開發伺服器（no-cache）
├── vendor/
│   ├── three.module.min.js # Three.js r160（vendored，離線可用）
│   └── OrbitControls.js
├── src/
│   ├── app.js              # 模組編排、AUTO 選櫃、播放器
│   ├── ui.js               # 表單、編輯/複製/隱藏、CSV 匯入、自訂貨櫃
│   ├── scene.js            # Three.js 場景、步驟播放、截圖
│   ├── packer.js           # Extreme-Point packer + 兩階段搜尋、packAuto、loadSeq
│   ├── bounds.js           # 櫃數下界（提早結束、判斷是否已證明最佳）
│   ├── packJob.js          # 分段執行計算、回報進度、停止／時間上限
│   ├── pack.worker.js      # Web Worker：在背景執行 packJob
│   ├── packClient.js       # 主執行緒端：派工給 worker、只保留最新一次計算
│   ├── packOverlay.js      # 計算中的 loading 畫面
│   ├── containers.js       # 內建 + 自訂貨櫃
│   ├── analytics.js        # 重心 + 軸載 + 橫向平衡
│   ├── exporters.js        # TXT / CSV / PDF（內嵌 3D 快照）
│   ├── i18n.js             # 中／英 翻譯
│   ├── toast.js            # toast 通知、確認對話框
│   ├── util.js             # 共用小工具（escapeHtml、檔名時間戳）
│   └── demo.js             # 示範資料
├── styles/
│   └── main.css
├── bench/
│   ├── run.js              # 品質基準測試（npm run bench）
│   ├── scenarios.js        # 14 個產業情境產生器
│   └── validate.js         # 獨立的裝載規則驗證器
└── tests/
    └── packer.test.js      # selftest（packer + analytics）
```

## 開發路線

| Phase | 版本 | 範圍 | 狀態 |
|---|---|---|---|
| 1 | v1.0 MVP | 模組架構、packer、約束、多櫃、持久化 | ✅ |
| 2 | v1.1 | 旋轉軸向、This-Side-Up、3D 標籤、頂壓 | ✅ |
| 3 | v1.2 | 棧板化、填充規則、優先權、相同貨物聚集 | ✅ |
| 4 | v2.0 | TXT/CSV/PDF 匯出、重心、軸載、i18n | ✅ |
| 5 | v3.0 | 編輯/複製、自訂貨櫃、AUTO 選櫃、裝載順序播放、CSV 匯入、未裝載原因、橫向平衡、PNG/PDF 快照、離線化 | ✅ |
| 6 | v3.1 | 演算法評估報告、擬真 3D 貨櫃、白話貨物表單、PDF 報告重構、Apple 風格 UI | ✅ |
| 7 | v3.2 | 承重鏈檢查、LIFO 通道淨空、空櫃修正、自動重新裝載、匯入驗證強化、CSV 欄位擴充、效能優化 | ✅ |
| 8 | v3.3 | 策略組合搜尋（櫃數 −13%、單櫃裝載 76% → 88%）、懸空處承重修正、核心加速、產業情境基準測試 | ✅ |
| 9 | v3.4 | 兩階段搜尋（探索 → 精煉；櫃數再 −3%、單櫃裝載 88% → 90%）、達下界提早結束、Web Worker 背景計算 + loading 畫面、停止並採用目前最佳 | ✅ |

詳見 [SDD §11](./SDD.md#11-開發路線圖)。

## License
MIT
