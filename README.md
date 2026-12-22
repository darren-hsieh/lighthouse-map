# 台灣燈塔收集

我們一起點亮全台灣 36 座燈塔的手機 PWA。3D 台灣地形（three.js），打卡、照片和心情存在 Supabase，兩支手機共用。

## 檔案
- `index.html` / `styles.css` / `app.js`：畫面與操作流程
- `scene.js`：3D 地形、海面、燈塔燈號、鏡頭飛行動畫
- `store.js`：Supabase 讀寫（REST + Storage）、本機快取、照片壓縮
- `data.js`：36 座燈塔資料（交通部航港局「燈塔資訊」）
- `config.js`：Supabase 網址與 publishable key、附近打卡距離
- `assets/terrain.png`：高程圖，由 `tools/build-heightmap.mjs` 從 AWS Terrain Tiles 產生
- `assets/lighthouses/*.glb`：燈塔專屬 3D 模型，36 座都有，由 `tools/build-lighthouses.py`（Blender）產生，外觀參考航港局官方照片；新增燈塔時也要加進 `sw.js` 的 `MODELS`
- `sw.js` / `manifest.webmanifest` / `icons/`：PWA 離線快取與桌面圖示

## 本機預覽
```
python3 -m http.server 8765
```
打開 http://localhost:8765 。要裝到手機主畫面必須用 HTTPS 網址，見下方「上線」。

## Supabase（專案 lighthouse-map，ap-northeast-1）
- 資料表 `checkins`（每座燈塔一筆：日期、心情、做了什麼、誰打卡）、`photos`（照片路徑）
- 私人儲存桶 `lighthouse-photos`，照片用 1 小時有效的簽名網址顯示
- 權限：每個請求都要帶 `x-couple-key` 標頭（情侶暗號），由 RLS 檢查。暗號只存 SHA-256 雜湊在 `private.couple_secret`。
- 換暗號（在 Supabase SQL Editor 執行）：
  ```sql
  update private.couple_secret set key_hash = encode(extensions.digest('新暗號', 'sha256'), 'hex');
  ```
  暗號只能用英數字和符號（會放在 HTTP 標頭裡，不能用中文）。

## 上線
這是純靜態網站，整個資料夾（不含 `tools/`）放到任何 HTTPS 靜態主機都可以用，例如 GitHub Pages、Netlify、Cloudflare Pages。
手機用 Safari／Chrome 打開網址 →「加入主畫面」。

## 之後可以做
- 設定裡已有「要在燈塔附近才能打卡」開關（預設關閉，距離在 `config.js` 的 `NEARBY_METERS`）
- 改了 app 檔案後，把 `sw.js` 的 `VERSION` 加一，手機才會拿到新版

## 重新產生地形
```
npm i pngjs   # 裝在任意資料夾
node tools/build-heightmap.mjs <該資料夾的 node_modules> assets/terrain.png
```

## 重新產生燈塔模型
```
pip install bpy==5.2.6     # 需要 Python 3.13
python tools/build-lighthouses.py assets/lighthouses                     # 全部 36 座
python tools/build-lighthouses.py assets/lighthouses kaohsiung eluanbi   # 只做其中幾座
```
