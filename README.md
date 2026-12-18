# uiux-lens

公開Webサイトの使いにくい箇所を診断し、改善前後を画像で比べるローカルツール。元のサイトは変更しない。

## 起動方法

Node.jsのバージョン20以上が必要。このREADMEがあるフォルダで次のコマンドを実行する。

```bash
cd app
npm ci
npx playwright install chromium
npm start
```

ブラウザで<http://127.0.0.1:5173>を開く。内蔵サンプルはAPIキーなしで試せる。自分のサイトを診断する場合は、公開サイトのURLと、選んだAI提供元のAPIキーを入力する。

詳しい使い方と内部構造は[アプリのREADME](app/README.md)を参照。

共有時は診断結果の`app/data/`、`node_modules/`、`.env`を含めない。
