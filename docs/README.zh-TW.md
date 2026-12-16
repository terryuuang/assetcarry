# AssetCarry

**讓靜態網站部署新版後，舊分頁仍能載入原本的 JavaScript 和 CSS。**

如果使用者在部署前就開著網站，當他稍後才開啟一個延遲載入的頁面，瀏覽器仍會請求舊版 chunk。新版部署若刪掉了這個檔案，請求就會回傳 404。AssetCarry 會比對兩版的建置目錄，把舊分頁可能需要的檔案帶進新的部署產物。

## 快速開始

需要 Node.js 22 以上。

```sh
npm install --global https://github.com/terryuuang/assetcarry/releases/download/v0.2.0/assetcarry-0.2.0.tgz
assetcarry check --previous previous-dist --next dist
assetcarry stage --previous previous-dist --next dist --out release
```

- `previous-dist` 是上一版成功部署時留下的原始建置產物。
- `dist` 是這次準備上線的建置產物。
- `release` 是要上傳的目錄。部署成功後，另外保存原始的 `dist`，供下次比較使用。

預設只從舊版保留 `assets/` 下的檔案。若建置工具用 `_astro/`，請加上 `--assets _astro`。只選擇用內容雜湊等方式產生不可變網址的目錄。同一路徑有不同內容時，工具會回報衝突並停止。可重複指定 `--previous` 保留多個版本，也可用 `--max-bytes` 設定額外檔案大小的上限。

## 接到 GitHub Actions

在 workflow 產生 `dist/` 並下載上一版原始建置產物之後，加入以下步驟：

```yaml
- uses: terryuuang/assetcarry@v0.2.0
  id: carry
  with:
    previous: previous-dist
    next: dist
    out: release
    max-bytes: '5242880'
```

後續部署步驟可以直接用 `${{ steps.carry.outputs.output-dir }}` 取得要上傳的目錄。

## 重現部署前後的差異

```sh
git clone https://github.com/terryuuang/assetcarry.git
cd assetcarry
npm run demo
```

範例會在本機確認直接部署新版時，舊 chunk 回傳 404。部署 AssetCarry 產出的版本後，新舊 chunk 都會回傳 200。

[英文文件與 CI 用法](../README.md) · [MIT 授權](../LICENSE)
