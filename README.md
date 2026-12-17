# 南の国の小さい島 — XRift ワールド

白い砂浜と透き通ったラグーン、ヤシの木と潮騒が広がる小さな南国の島を、React Three Fiber と手続き生成だけで作った XRift の WebXR ワールドです。外部の 3D モデル・画像・音声ファイルは使わず、地形・空と雲・海と波・砂・植物・生き物・環境音のすべてをコードから生成しています。

## 見どころ

- **空と光**: 午後の南西の太陽、深い青の空と白い積雲。雲はゆっくり流れ、植生と雲の影が砂浜に落ちます。
- **海と波**: 3 系統のうねりと水深に応じた色・透明度・フレネル反射。周期 8 秒（遡上約 2.4 秒、戻り約 5.6 秒）の波が汀線に寄せては返し、41 秒周期のセット変動があります。
- **濡れる砂浜**: 波の到達に合わせて砂が黒く締まり、水膜は空と太陽を映して光ります。乾いた砂は温かいアイボリーで、風紋と貝片の粒が入ります。
- **砂浜の生き物と漂着物**: 13 本のヤシ（曲がった幹・風に揺れる小葉・実・枯れ葉）、流木、ホラガイ・ホタテ・タカラガイなどの貝殻、砂に埋もれたガラス瓶、シーグラス、海藻、小石、西岸の岩場と潮だまり、ハマヒルガオ、ハイビスカスの低木、砂丘草。
- **自然な動き**: 風の突風に合わせて揺れる葉と草、砂浜を横歩きして波を避けるスナガニ、落ち葉を探すオカガニ、貝殻を引きずるヤドカリ、滑空しながら旋回するカモメ、花の間を舞うチョウ、波を避けるシギ。
- **環境音**: `useWorldAudio()` の共有 AudioContext 上で、波の寄せ引き・風・葉擦れ・時々のカモメの声を合成します（音声ファイルなし）。

## 操作

XRift の標準操作（PC: クリックでマウスロック、W/A/S/D 移動、Space/E ジャンプ、Esc で解除。モバイル: 画面のバーチャルジョイスティック。VR: コントローラー）に対応しています。キーボード専用の機能や DOM の UI はありません。

## 開発

```bash
npm ci
npm run dev        # 開発サーバー（http://localhost:5173、使用中なら次の空きポート）
npm run typecheck  # 型チェック
npm run build      # 本番ビルド（Module Federation の expose のみ）
./scripts/verify.sh  # 空白・テンプレート資産・型・テスト・ビルド・xrift check の検証
```

`public/thumbnail.png` は開発サーバーのスポーン視点から撮ったスクリーンショットです。ブラウザなしで代替画像を作りたい場合は `node scripts/make-thumbnail.mjs`（Node 標準モジュールのみ、決定論的）を使えます。

## 構成

```
src/
  World.tsx                 ワールドの合成
  constants.ts              設定・太陽方向・パレット
  dev.tsx                   開発エントリ（DevEnvironment は @xrift/world-components/dev）
  remote.ts                 本番ビルドの入力
  world/
    noise.ts  terrain.ts    決定的 RNG・ノイズ・島の高さ場・配置
    swash.ts                波の遡上・戻り（GLSL と TS で共有）
    layout.ts               ヤシ・小物・花・低木・カニの配置
    geometry.ts textures.ts wind.ts uniforms.ts
    shaders/                空・海・砂のシェーダー
    palmGeometry.ts         ヤシの形状生成
  components/
    Sky.tsx Ocean.tsx Island.tsx Palms.tsx Vegetation.tsx
    BeachProps.tsx Crabs.tsx Wildlife.tsx AmbientAudio.tsx ContactShadow.tsx
    beach/                  岩・流木・貝殻・瓶・散らばりの生成
scripts/
  verify.sh check-report.mjs make-thumbnail.mjs template-assets.mjs
```

## agent-workspace での開発

このリポジトリは [usaturn/agent-workspace](https://github.com/usaturn/agent-workspace) の `repo-create` の `xrift-world` profile で作りました。開発は agent-workspace の登録プロジェクトとして行い、`.agents/projects/xrift-world-southern-islet.md` の規則をこの README や `AGENTS.md` より優先します。

- 検証入口: `./scripts/verify.sh`（`HEAD` の commit に対して実行する。`public/thumbnail.png` が commit 済みである必要がある）
- **Spec・Plan は agent-workspace の `docs_draft/superpowers/` に保存し、このリポジトリに commit しない。**
- GitHub Actions は無効。検証はローカルで行う。
- `xrift login` は利用者が行う。`xrift upload` は利用者が対象を指定したときだけ行う。
- 開発サーバーは `npm ci` の後に `npm run dev`。表示された `Local:` の URL を開き、Ctrl-C で止める。
- テンプレートの資産の一覧は `scripts/template-assets.json`。ワールドの画像などは置き換えてかまいません（パスを変えるときは一覧も直す）。

## AI モデル評価

- 目的: AI モデルの評価
- プロンプト:
  > https://github.com/usaturn/xrift-world-southern-islet
  > 下記要件で XRift のワールドとして南の国の小さい島を作成してください。
  > - 全てリアルな表現を目指す
  > - 真っ白な雲が浮かぶ青空
  > - 濡れたところは黒くなる砂浜
  > - 砂浜にありそうなオブジェクト（リアルなヤシの木、蟹、貝殻やガラス瓶など）
  > - 打ち寄せては返す波
  > - 動く要素があるオブジェクトは自然に動かす
  > - 出来る限り緻密な表現をする
  > - 十分に時間をかけて、しっかりとした計画をたてる
  > - こちらから指示はしないので commit、push は自由に実行する
  > - 途中で止めずに完成させて開発サーバを起動する
- 作業内容:
  - 要件をもとに、アートディレクション・XRift の制約・グラフィックス実装・アーキテクチャを並列のサブエージェントで検討し、実装計画を作成した。
  - XRift ワールドテンプレートを `@xrift/world-components` `^0.77.3` に更新し、開発用エントリを本番バンドルから分離した。
  - 外部の 3D モデル・画像・音声ファイルを使わず、すべてをコードから手続き生成した。空と積雲・太陽・影・フォグ、うねりと砕波・水深による色と透明感・反射を持つ海、8 秒周期の寄せ引きと濡れ砂、風紋・コースティクス・ゴミラインのある砂浜、13 本のヤシ、砂丘草・ハマヒルガオ・低木・ハイビスカス、流木、岩場と潮だまり、貝殻・シーグラス・海藻・小石、ガラス瓶（揺れる瓶と浮遊瓶）、スナガニ・アカテガニ・ヤドカリ、カモメ・チョウ・シギを含む。
  - 波・風・生き物の動きはシード付き乱数と共有の時間関数で自然に同期させ、環境音は `useWorldAudio()` の共有 AudioContext 上で波・風・葉擦れ・カモメの声を合成した。初回のユーザー操作で AudioContext を再開する処理も追加した。
  - モバイルと VR を考慮してジオメトリの結合・インスタンス化・ポリゴン数削減を行い、`./scripts/verify.sh`、`xrift check`、秘密検査、ヘッドレス Chromium での PC／モバイル描画・操作・波・エラー確認を実施した。
- 成果物:
  - GitHub リポジトリ: https://github.com/usaturn/xrift-world-southern-islet
  - PR: https://github.com/usaturn/xrift-world-southern-islet/pull/6
  - XRift ワールド: `AI Slop 南の小島 DeepSeek-V4.1-Flash-1214`（`xrift.json` の説明に GitHub の URL を記載してデプロイ）
  - ワールド実装: `src/World.tsx`、`src/components/`、`src/world/`（シェーダー・地形・形状生成・配置・テクスチャ）、サムネイル `public/thumbnail.png`
  - 開発サーバー: `npm run dev`（空きポート。確認時は http://localhost:5175/）
- 作業時間と内訳:
  - 本体の実装: 2026-12-17 08:06〜10:00（JST、約 1 時間 54 分）。準備・設計・基盤実装 44 分 12 秒、共有ヘルパー準備 2 分 46 秒、並列実装ワークフロー 40 分 04 秒、統合・調整・検証・commit・push・PR・サーバー起動 26 分 36 秒。設計のサブエージェント 4 担当は並列で壁時計 31.7 分（延べ 75.2 分）、実装のサブエージェント 5 担当は並列で壁時計 40.1 分（延べ 165.7 分）。
  - 追加修正（環境音の初回再生）: 2026-12-17 13:43〜13:53（JST、約 10 分）。原因調査・修正・検証・push。
  - 本評価情報の追記・Merge・XRift へのデプロイ作業は上記に含まない。
- コーディングエージェント名: Claude Code
- AI モデル名: DeepSeek-V4.1-Flash-1214
- 利用枠消費量: OpenCode Go 週間利用枠 3%
