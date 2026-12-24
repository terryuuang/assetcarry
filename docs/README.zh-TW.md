# AssetCarry

**網站更新後，讓沒重新整理的舊分頁也能繼續用。**

[English README](../README.md)

假設客戶一直開著你的後台。你更新了網站，他這時才第一次點「報表」。舊分頁還記得舊版檔名 `reports-old.js`，但你剛上傳的新版只包含 `reports-new.js`，所以舊分頁收到 404，打不開報表。

AssetCarry 讀取**目前線上的建置目錄**和**準備上線的建置目錄**，另外產生一個 `release/`。裡面有新版頁面，也保留舊分頁可能還會請求的 JavaScript 和 CSS。把 `release/` 上傳到你的靜態網站主機即可。

![本機部署測試的實際輸出。舊版檔案先回傳 404，套用首頁 fallback 後回傳 200 和 HTML。部署 AssetCarry 產物後，新、舊兩版檔案均通過驗證。](images/deployment-demo.png)

*畫面來自[本機部署測試](#重現部署前後的差異)的實際輸出。*

## 快速開始

0.5.1 修正單值參數重複指定、跨 HTTP 標頭的快取旗標判斷與輸出上層目錄不存在時的錯誤回報；並擴充驗證及部署測試。詳見[版本紀錄](../CHANGELOG.md)。

需要 Node.js 22 以上。

```sh
npm install --global https://github.com/terryuuang/assetcarry/releases/download/v0.5.1/assetcarry-0.5.1.tgz
assetcarry stage --previous previous-dist --next dist --out release
```

- `previous-dist` 是上一版成功部署時留下的原始建置產物。
- `dist` 是這次準備上線的建置產物。
- `release` 是要上傳的目錄。部署成功後，另外保存原始的 `dist`，供下次比較使用。

預設只從舊版保留 `assets/` 下的檔案。若建置工具用 `_astro/`，請加上 `--assets _astro`。只選擇用內容雜湊等方式產生不可變網址的目錄。同一路徑有不同內容時，工具會回報衝突並停止。可重複指定 `--previous` 保留多個版本，也可用 `--max-bytes` 設定額外檔案大小的上限。

## Angular 的建置產物

Angular 應用程式可能把帶雜湊的 JS 和 CSS 放在 `dist/<project>/browser/` 根目錄。正式建置使用 `outputHashing: all` 或 `bundles` 時，可以加上 `--preset angular`。

```sh
assetcarry stage --preset angular --previous previous/browser --next dist/my-app/browser --out release
```

這會保留根目錄中帶八碼雜湊的 JS 和 CSS，以及 `media/` 裡帶雜湊的檔案。HTML 和未帶雜湊的 service worker 仍使用新版。也能以相同的 preset 執行 `check` 或 `verify`。GitHub Action 的輸入對應為 `preset: angular`。

## 接到 GitHub Actions

在 workflow 產生 `dist/` 並下載上一版原始建置產物之後，加入以下步驟：

```yaml
- uses: terryuuang/assetcarry@v0.5.1
  id: carry
  with:
    previous: previous-dist
    next: dist
    out: release
    max-bytes: '5242880'
```

後續部署步驟可以直接用 `${{ steps.carry.outputs.output-dir }}` 取得要上傳的目錄。

## 確認預覽站真的有送出檔案

```sh
assetcarry verify --build previous-dist --build dist \
  --base-url https://preview.example.com/my-app/
```

如果主機找不到 `.js` 就回傳首頁，HTTP 狀態仍可能是 200。這個檢查會比對實際下載的內容，並檢查 JS 和 CSS 的 MIME 類型。有問題時會列出檔名與原因，回傳退出碼 `5`，可用來阻擋正式部署。若網站有子路徑，請一併寫進網址。瀏覽器若顯示 `Failed to fetch dynamically imported module` 或 `ChunkLoadError`，可參考[排錯指南](failed-to-fetch-dynamically-imported-module.md)。

### 驗收快取和 404 設定

```sh
assetcarry verify --build dist --base-url https://preview.example.com/ \
  --check-cache --min-max-age 31536000 \
  --expect-404 assets/missing-canary.js
```

這會檢查有雜湊的檔案是否宣告至少一年 `immutable` 快取、首頁 HTML 是否會重新驗證，以及不存在的 JS 是否確實回傳 404。若首頁還是會蓋住缺失檔案，檢查就會失敗。只在 `--assets` 選擇適用不可變快取的目錄。

## 重現部署前後的差異

![實際 Chrome 錄影。舊分頁第一次載入 Angular 報表收到 404。部署 AssetCarry 的產物後，同一個網址回傳 200，報表在原分頁開啟，重整次數是 0。](images/chrome-deploy-demo.gif)

錄影使用兩份 Angular 正式建置。下方的本機範例可以不安裝額外套件就重現部署行為。

```sh
git clone https://github.com/terryuuang/assetcarry.git
cd assetcarry
npm run demo
```

範例會重現舊 chunk 回傳 404，以及主機用 HTTP 200 回傳首頁的情況。部署 AssetCarry 產出的版本後，新舊檔案都會通過驗證。

[英文文件與 CI 用法](../README.md) · [MIT 授權](../LICENSE)
