# Connect LINE

## 1. Create the account
1. Open https://manager.line.biz and sign in with LINE or an email address. Create a **LINE Official Account** (for tests, use a test name).
2. In that account: **Settings > Messaging API > Enable Messaging API**. Choose or create a **provider**. This cannot be changed later, so for the real account use the developer company's own provider.
3. In the account's **response settings**, turn **auto-reply messages** and **greeting messages** off. Otherwise customers get two answers.

## 2. Copy two keys into `.env`
Open https://developers.line.biz/console, then the provider, then the channel.
- **Basic settings** tab > **Channel secret** goes after `LINE_CHANNEL_SECRET=`
- **Messaging API** tab > **Channel access token (long-lived)** > **Issue** goes after `LINE_ACCESS_TOKEN=`

Both are passwords. Never put them in a chat, an email or a screenshot.

## 3. Test from this computer
1. Install the tunnel program once: `winget install --id Cloudflare.cloudflared`
2. Restart the CRM so it reads the keys.
3. Run `npm run line` and keep it running. It checks the keys, opens a temporary public address, saves that address in LINE and tests it.
4. If it asks, turn on **Use webhook** (Messaging API tab).
5. Add the account as a friend (QR code on the same tab) and send a message.

The temporary address changes on every run and is for tests only. It accepts signed LINE messages and nothing else; the CRM's own pages are not reachable through it. Messages pass through Cloudflare on the way.

## On the real server
Do not use `npm run line`. Set the webhook URL to `https://<your address>/webhooks/line`.

## Good to know
- Assistant replies are sent within about a minute using LINE's free reply type. Messages from agents, and late replies, count towards the account's monthly message allowance.
- Photos, voice messages, files and locations appear as a note in the Inbox and go to a person. The file itself is viewed in LINE. Stickers and group chats are ignored.
