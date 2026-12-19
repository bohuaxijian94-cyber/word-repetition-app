# タップレジ

屋台・マルシェ・フリマ・小さな直売所のためのスマホレジ。商品をタップするだけで、合計・お釣り・売上集計・レジにあるはずの現金まで自動で出ます。

- `index.html` … アプリ本体（1ファイル。ネットなしでも動くよう `sw.js` と `manifest.webmanifest` を同じ場所に置く）
- `sales-kit.html` … 営業資料

## 公開のしかた（GitHub Pages）
公開URL: https://bohuaxijian94-cyber.github.io/word-repetition-app/tapreji/

このリポジトリの GitHub Pages は `gh-pages` ブランチから配信しています。サイトの一番上の階層には、別のアプリ（Mon Français）が入っています。
タップレジは、`gh-pages` ブランチの `tapreji/` フォルダに置いています。

- **Pages の設定は変えないでください。** `main` / `/docs` に切り替えると、Mon Français が表示されなくなります。
- **タップレジを更新するとき**は、この `docs/` で修正してから、同じファイルを `gh-pages` ブランチの `tapreji/` にコピーしてコミットします。
- 内容を変えたら、`sw.js` の `CACHE` の名前（例: `tapreji-v1.0` → `tapreji-v1.1`）も上げてください。上げないと、お客さんのスマホに古い版が残ります。

## データについて
売上はそのスマホのブラウザ内（localStorage）だけに保存され、外部には送りません。iPhoneはホーム画面に追加して使ってください。
