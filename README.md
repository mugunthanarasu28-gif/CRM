# Real Estate AI-CRM

> **Status: working demo, not production-ready.** The CRM, websites, chat assistant, browser calls and broker portal run on your computer with made-up data. The code for LINE, WhatsApp, Facebook, TikTok, Google Ads, phone and email has never run against the real services. There has been no independent security audit or legal review. See [what is built](docs/REQUIREMENTS.md).

A CRM for a property developer in Thailand. It collects enquiries from every channel, answers common questions, gives each lead to the right salesperson, runs marketing, and gives outside brokers their own portal.

## Start it

Needs Node.js 24 or newer.

```
npm install
npm start
```

Open http://localhost:4000 and pick a demo account. All demo people, companies and prices are made up. The demo password is in `server/seed.js`, so never put the demo on the internet.

| Address | What it is |
|---|---|
| `/` | The CRM (and the broker portal, for broker accounts) |
| `/site/1`, `/site/2` | The two demo company websites, with form, chat and call button |
| `/developers` | API guide |

## Try this first

1. Open `/site/1`, choose a project, and ask the chat: "How much is a 2 bedroom here?" Then: "I want to book a viewing".
2. Sign in as the executive. The new lead is in **Inbox**, already given to an agent.
3. In **Pipeline**, drag a deal with a broker label to **Won**, then see the commission under **Brokers**.
4. In **Market watch**, press **Check now**.
5. Sign out and open the broker account.

## Folders

- `server/services`: the business rules, one file per subject
- `server/routes`: web addresses and permission checks
- `web/src`: the screens
- `test`: automated tests (`npm test`)
- `deploy`: files for running on your own server
- `docs`: what is built, how the system is put together, and how to connect LINE

To start over with fresh demo data, stop the app and delete the `data` folder.

## Going live

To test LINE from this computer, see `docs/LINE.md`.

Read `docs/REQUIREMENTS.md` first: it lists what still needs accounts, decisions or work. Then set `NODE_ENV=production`, `DATA_KEY`, `PUBLIC_URL` and the channel keys (see `.env.example`), and create the first account with `npm run create-admin`.

## Built with

Node.js, Express, SQLite, React and Vite. The Claude AI model is optional. Most of the code was written with [Claude Code](https://claude.com/claude-code).

## Licence

[MIT](LICENSE): free to use, change and share, with no warranty.
