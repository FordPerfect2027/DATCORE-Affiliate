# DATCORE 多言語アフィリエイト・テストネット v0.13

社内試作。既存ThreeCore Wallet、GitHub、Windows側既存ファイルは変更しない。外部通信、事業者への申請、公開、送金、賭け、購入、APIキーは不要。Node.js 20以上のみ。本体の依存パッケージはゼロ。

## Windowsで起動

ZIPを既存READMEのあるフォルダとは別の新しいサブフォルダとして展開してください。例えば親フォルダを `C:\Users\aseet\DATCORE-Affiliate` として解凍すると `DATCORE-Affiliate-main` ができます。

PowerShellで以下を実行します。

```powershell
Set-Location 'C:\Users\aseet\DATCORE-Affiliate\DATCORE-Affiliate-main'
npm start
```

ブラウザで http://127.0.0.1:4173 を開きます。PowerShellで npm.ps1 の実行が制限される場合は `node server.mjs` でも起動できます。終了は Ctrl+C です。

## 5分で確認

1. 架空スポーツくじを選び、ZZ-DEMO・自社Web・日本語／英語／ブラジルポルトガル語のいずれかで条件を確認。
2. 下書きを作成、必要なら編集し、「人間の承認待ちへ」。確認者名とレビュー根拠を記入して「模擬承認」。実候補の未確認案件は承認不可。
3. 模擬成果で原稿を選び、ID DUMMY-001、種別（購入または申込み）と根拠参照を入れ、発生 → 承認 → 入金の順に記録。入金は正の最小通貨単位。例えばUSD 1ドルは100。
4. 同一ID・同一段階・同一内容は再送しても件数が増えない。内容が矛盾する再送や先飛ばしはエラー。別原稿での同一事業者成果IDも拒否。
5. bet365のGB案件で「日本語 + GB + 自社Web」は未確認。「日本語 + JP」や「GB + X主軸」は対象外。日本語を選んでも対象地域は変わらない。

## 仕組みと範囲

- 候補12行（架空1行）。国・州、媒体、言語を分け、7項目をチェック。「確認済み」は架空候補の指定された条件だけ。実案件の確認済みの事実は市場メモを参照。個別の根拠を7項目に追記しても、実案件の公開許可にはならない。追加候補は未確認固定。公開用ボタン・APIは存在しない。
- 各言語の下書きは外部AIなしの固定素材。人間のレビューログには入力名を記録するが、本人認証や権限分離は未実装。承認はあくまで模擬。
- データはアプリ起動ディレクトリの data/mvp.json に保存。単一プロセスで実行する試作であり、複数プロセス・共有保存先は非対応。保管対象は試験データのみ。
- 売上・利益・トークン取引ではなく成果の段階別件数。累積件数のため、入金済み1件は発生にも承認にも含まれ、3件に足し合わせない。
- 次段階は、公式根拠付きの項目別審査と失効・再審査、本人認証付き承認、契約適用範囲、DB一意制約、取消・部分入金・精算照合。そのうえで情報収集と翻訳のエージェントを接続する。試作は実際の地域・年齢制御や成果取得を行わない。

## テスト

`npm test` で依存なしのAPIテスト20本（ML-DSA未対応のNodeでは関連5本をスキップ）。checks/browser-check.mjs は Playwright と Chromium が別途利用できる環境での任意の画面試験用。市場調査は同梱の DATCORE-Market-Review.md。

## v0.2 新機能

- 「公式根拠と再確認期限」で、候補・対象国や州・媒体・発信言語の組を選択。判定、出典URL、確認者、確認日、期限、メモを登録する。直近の記録を参照し、期限日当日の日本時間23:59:59までは有効。次の日の0時から再確認扱い。過去の根拠は履歴に残る。URLは記録するだけで、公式性や契約効力を自動認証しない。
- 「ThreeCore Wallet 読み取り検証」では、資産と用途を選んでから「この範囲を許可」、次に「読み取る」。DAT・EMA・CAWELONの模擬残高、またはDATの模擬成果件数を表示。解除、5分の期限、サーバー再起動で許可は消える。
- Base Sepolia (84532) を想定したローカル模擬アダプター。チェーンに配置したテストネットでも、旧コードを取り込んだものでもない。既存Walletが公開READMEに示す読み取り専用、明示許可、提案と実行の分離を踏襲する。新しいAPIは既存WalletのAPIと互換確認したものではない。
- 鍵、署名、オンチェーンの承認、送金、メインネットの機能はない。署名方式の切り替えとPQCはWalletの研究トラックで継続し、既存のDAT・EMA・CAWELONの再デプロイは前提としない。
- 今回は以前の報告を参照し、公開READMEを読み取り確認。Windowsにある過去の最新検証コピーとの接続試験は未実施。正本・未コミット差分には触れず、実ファイルに接続できた時点で、隔離コピーでセッションと許可の形式を照合する。

関連資料：[ThreeCore Wallet 公開README](https://github.com/FordPerfect2027/ThreeCore-Wallet)／[既存の技術調査ダッシュボード](https://threecore-wallet-research.kurodamasashi1961.chatgpt.site)


## v0.3 — ThreeCore Wallet 読み取り互換性と成果内訳

- Walletの模擬成果集計に、国・地域、媒体、原稿言語ごとの発生・承認・入金件数を追加しました。成果ID、原稿、確認者名をWallet集計に含めません。
- 既存Walletの読み取り専用スコープが、DATCOREの模擬残高読み取りに使えるかを任意の互換テストで確認できます。通常起動は従来どおり独立して動作します。

```powershell
npm run test:threecore -- 'C:\path\to\trusted-ThreeCore-Wallet-checkout'
```

互換テストは指定した信頼済みソースの `src/wallet-read-scope.js` を読み込み、3資産の模擬残高と、読み取り途中で許可を解除したときの取消を検証します。ローカルHTTPとダミー値のみを使用し、旧Walletは変更しません。既存の提案発行・認証・外部RPCとは接続していません。署名、支払い、実Wallet操作、ブロックチェーンへのデプロイ、PQC署名実装は含みません。


## v0.4 — 署名方式の切り替えをオフラインで検証

Node.js 24.6以上でML-DSAを利用できるビルドを使い、`npm run test:pqc` を実行します。通常のアプリ起動にML-DSAは必須ではありません。このコマンドは架空の成果件数だけを使い、Ed25519、ML-DSA-65、両方を必須とする試験プロファイルを検証します。

- 確認する側が方式と信頼済み公開鍵を指定します。受け取ったデータから方式や鍵を選びません。併用プロファイルは署名片方への切り下げを拒否します。
- 署名対象は既定の架空地域・媒体と模擬件数のみ。用途識別子、署名方式、照合値を結び付けます。照合値の一致はチェックしますが、使用済み照合値の永続管理や本番のリプレイ防止は未実装です。
- 鍵は試験プロセスのメモリ上で一時生成し、保存も公開もしません。HTTPで署名する機能、実Wallet・EVM署名、耐量子版Wallet、NISTによる製品認証は含みません。既存トークンや契約は変更しません。

参考：[NIST FIPS 204](https://csrc.nist.gov/pubs/fips/204/final)／[Node.js の crypto API](https://nodejs.org/api/crypto.html#cryptogeneratekeypairtype-options-callback)


## v0.5 — 方式を切り替えた後の履歴検証

`npm run test:history` で、模擬の成果履歴を従来署名 → 従来と耐量子の併用 → 耐量子署名へ切り替える試験を実行します。ML-DSA対応のNode.jsでは全ケースを実行します。v0.4の単独のレシートは従来どおり別に検証できます。

- 検証側は、どの通し番号からどの方式と公開鍵を使うかを事前に設定します。旧記録は当時の方式と鍵で検証し、移行後の記録に旧方式は使えません。
- それぞれの記録は直前の記録に結び付きます。履歴の件数と末尾のハッシュを信頼できる経路で別に保持した場合に、削除・並べ替え・別履歴への置換を検出できます。受け取った履歴に同封された値をそのまま信頼すると、独立した保証にはなりません。
- 模擬履歴のメモリ内の試作です。信頼情報の本番配布・永続保存、現在時刻の証明、最新版チェックポイントの配布は未実装です。旧署名を検証可能にするだけで、破られた旧鍵の安全性が回復するわけではありません。

## v0.6 — 模擬履歴を書き出し、別環境で検証

ML-DSA対応のNode.jsで実行します。

```powershell
npm run history:archive -- create .\fixture-history-export
npm run history:archive -- verify .\fixture-history-export\records.json .\fixture-history-export\trust.json PASTE_THE_64_CHARACTER_HASH_HERE
```

作成時に表示されたハッシュを、履歴ファイルとは別の信頼できる経路で検証者へ渡します。検証には公開鍵だけを含む信頼ファイルと、その期待ハッシュが必要です。第三者が履歴と信頼ファイルの両方を差し替えても、事前に共有したハッシュと一致しない限り拒否します。ダミー3件だけを書き出し、秘密鍵は保存しません。指定先が既にあれば上書きしません。これは模擬データのオフライン検証コマンドで、実運用での鍵管理・時刻証明ではありません。

## v0.7 — 新しい履歴が追記だけであることを検証

```powershell
npm run history:archive -- create-series .\fixture-history-series
npm run history:archive -- verify-extension .\fixture-history-series\records.json .\fixture-history-series\previous-trust.json PASTE_PREVIOUS_TRUST_SHA256 .\fixture-history-series\trust.json PASTE_NEXT_TRUST_SHA256
```

旧・新の信頼ファイルには、検証者が別経路で把握した期待ハッシュをそれぞれ指定します。古い履歴が新しい履歴の先頭と完全に一致し、件数が増えている場合だけ受理します。模擬ケースでは従来署名の1件から、併用と耐量子署名を含む4件への追記を検証します。単独で正しく署名された履歴でも、同一の過去からの追記でなければ拒否されます。鍵と方式の移行計画は、比較する2時点で同じものを使います。現在の運用向けに信頼ファイルを配布・更新する機能はありません。

## v0.8 — アフィリエイトの模擬成果を署名履歴へ

`create-series` は固定の0件データではなく、一時領域に閉じたローカルアプリを起動し、ダミー原稿の承認、購入の発生・承認・入金、別言語の申込みを順に記録します。明示的な模擬読み取り許可の下で、DATの集計結果だけを取り出して署名履歴へ書き出します。成果の再送が件数を増やさないことも検証します。

固定のダミーデータのみを使い、既存のデータベースや実ウォレットには接続しません。外部との通信・資金移動はなく、試験終了時に一時保存領域は消去します。書き出しには、成果ID、担当者名、原稿本文、根拠メモ、秘密鍵は含まれません。

## v0.9 — 検証済みの地点を次回も使う

```powershell
npm run history:archive -- init-state .\verifier-state .\fixture-history-series\previous-records.json .\fixture-history-series\previous-trust.json PASTE_PREVIOUS_TRUST_SHA256
npm run history:archive -- advance-state .\verifier-state .\fixture-history-series\records.json .\fixture-history-series\trust.json PASTE_NEXT_TRUST_SHA256
npm run history:archive -- state-status .\verifier-state
```

初回は検証済み地点だけをローカルに保存します。再実行時は保存済み地点を読み込み、外部から受け取った最新側の信頼ファイルを独立に照合してから、追記分が正しい場合に限り更新します。同時更新はロックで保護し、一時ファイルに書いてから置き換えます。古い履歴や検証エラーでは保管済み地点を変更しません。

状態ディレクトリは検証者が管理する信頼できるローカル領域に置きます。その領域自体を上書きできる相手やバックアップの巻き戻しに対する保証はありません。異常終了後にロックが残ったときは、別の更新処理がないと確認してから復旧します。実運用の時刻証明や鍵管理には使用しません。

### 保存済み地点の検証レポート

```powershell
npm run history:archive -- report-state .\verifier-state .\fixture-history-series\records.json .\fixture-history-series\trust.json
```

保存済み地点の信頼ファイル照合値と末尾ハッシュを使い、履歴全体を再検証してから、署名方式の切り替え位置と最新の模擬成果件数をJSONで表示します。状態は更新しません。保存済み地点に一致しない履歴では、レポートを出力しません。

## v0.10 — 更新前に署名方式と模擬成果の差分を見る

```powershell
npm run history:archive -- preview-state .\verifier-state .\fixture-history-series\records.json .\fixture-history-series\trust.json PASTE_NEXT_TRUST_SHA256
npm run history:archive -- advance-state-if .\verifier-state PASTE_PREVIOUS_HEAD .\fixture-history-series\records.json .\fixture-history-series\trust.json PASTE_NEXT_TRUST_SHA256
```

プレビューはファイルと署名と追記関係を検証し、旧・新の件数、署名方式、成果件数の差をJSONで返します。ローカル地点は変更しません。反映するときはプレビューに出た `previousHead` と同じ新信頼ファイルの期待ハッシュを指定します。先に別の処理が更新した場合は拒否されるので、最新の地点からプレビューをやり直します。一般のアプリ起動や実Walletの動作は変わりません。

## v0.11 — 購入・申込みの進捗内訳

ローカル画面の「購入・申込みの進捗内訳」で、模擬成果を種類別、地域・媒体・言語別に確認できます。発生・承認・入金はそれぞれ累積件数です。「承認待ち」は発生から承認を引いた件数、「入金待ち」は承認から入金を引いた件数です。実在の購入や入金を示すものではありません。

読み取り専用の `GET /api/affiliate/funnel` には、成果ID、原稿、確認者名、報酬額を含めません。既存の耐量子署名の保存形式・Wallet読み取りAPIは変更していません。

## v0.12 — 模擬成果集計のCSV

「模擬集計CSVを保存」から、購入・申込みの全体件数と地域・媒体・言語別の内訳を保存できます。集計値は画面と同じ読み取り専用集計を使い、UTF-8 BOM付きで書き出します。成果ID、確認者名、原稿、金額は含みません。このCSVは模擬の運用レポートで、耐量子署名付きの履歴パッケージとは別です。

## v0.13 — 成果種別・原稿言語を絞り込む

「購入・申込みの進捗内訳」で種別と言語を選び、「絞り込む」を押します。「表示条件のCSVを保存」は画面に反映済みの条件を使います。束ねたスナップショットから描画するため、明細と集計は別々の時点のデータになりません。絞り込み自体は進捗内訳とCSVだけに適用されます。
