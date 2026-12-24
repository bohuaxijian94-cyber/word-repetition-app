# タップレジ LINE窓口・申込通知（Supabase Edge Functions）

## 動き
- `line-webhook`：LINE公式アカウントに来た質問に答えます。
  1. `ANTHROPIC_API_KEY` があれば、Claude（`claude-haiku-5-5`）が「よくある質問」（`faq` テーブル）だけをもとに答えます。答えられない・苦情・返金などは人に回します。
  2. AIの鍵がない、またはAIが失敗したときは、キーワードで「よくある質問」を選んで答えます。
  3. どちらでも答えられないときは「担当者から返信します」と返し、オーナーのLINEに転送します。
  - 1人あたり1日30通を超えると、AIは使わずキーワードだけにします（費用の上限）。
  - 友だち追加のあいさつは `settings.greeting` です。
- `stripe-webhook`：Stripeの支払い完了（`checkout.session.completed`）を `orders` に保存し、オーナーのLINEに知らせます。同じ支払いで二重に知らせません。

## 必要な秘密の値（Supabase の Edge Functions → Secrets に入れる）
| 名前 | どこで手に入るか |
|---|---|
| `LINE_CHANNEL_SECRET` | LINE Developers → チャネル基本設定 → チャネルシークレット |
| `LINE_CHANNEL_ACCESS_TOKEN` | LINE Developers → Messaging API設定 → チャネルアクセストークン（長期）を発行 |
| `OWNER_SETUP_CODE` | 自分で決める8文字以上の合言葉 |
| `STRIPE_WEBHOOK_SECRET` | Stripe → 開発者 → Webhook → このエンドポイント → 署名シークレット（`whsec_`） |
| `ANTHROPIC_API_KEY`（任意） | Claude Console → API Keys。入れなければキーワード回答だけで動きます |

## つなぐ設定
- LINE Developers → Messaging API設定 → Webhook URL：`https://soyxdujiidgjaqxeertt.supabase.co/functions/v1/line-webhook`（「Webhookの利用」をオン）
- LINE公式アカウントの応答設定：「チャット」と「Webhook」をどちらもオン、「応答メッセージ」はオフ
- オーナー登録：自分のLINEから公式アカウントに `オーナー登録 <OWNER_SETUP_CODE>` と送る
- Stripe のWebhookは登録済み（テストモード）：`https://soyxdujiidgjaqxeertt.supabase.co/functions/v1/stripe-webhook`

## テスト
```
deno test -A bot/test/
```
## 配置
Supabase CLI の形（`supabase/functions/<名前>/index.ts` と `_shared/`）です。
