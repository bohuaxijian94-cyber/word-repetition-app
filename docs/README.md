# タップレジ

屋台・マルシェ・フリマ・小さな直売所のためのスマホレジ。商品をタップするだけで、合計・お釣り・売上集計・レジにあるはずの現金まで自動で出ます。

- `index.html` … アプリ本体（1ファイル。ネットなしでも動くよう `sw.js` と `manifest.webmanifest` を同じ場所に置く）
- `sales-kit.html` … 営業資料

## 公開のしかた（GitHub Pages）
Settings → Pages → Source を「Deploy from a branch」、Branch を `main` / `/docs` にして保存。
数分後に `https://bohuaxijian94-cyber.github.io/word-repetition-app/` で開けます。

## データについて
売上はそのスマホのブラウザ内（localStorage）だけに保存され、外部には送りません。iPhoneはホーム画面に追加して使ってください。
