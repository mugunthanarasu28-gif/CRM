# How it fits together

```
Customers, brokers, LINE, Meta, TikTok ...
        | HTTPS
Cloud entry server (Caddy, no data stored)
        | WireGuard private tunnel
On-premise server: app + database + recordings + files
        | only text with names, phones and emails removed
AI model service (optional)
```

- One Node.js program serves the screens, API, webhooks, live updates and scheduled jobs.
- The database is SQLite, one file on your own server. It suits one server and a team of this size. For several servers, move to PostgreSQL; all queries go through `server/db.js`.
- Contact search decrypts records in memory. This is fine for thousands of contacts, and should be redesigned before hundreds of thousands.

## What runs by itself

| How often | Job |
|---|---|
| 10 seconds | Forward unanswered leads, send running campaigns, task reminders |
| Daily | Adjust bids, check competitor pages, erase expired data |

## How the assistant answers

1. Work out project, bedrooms, budget and language from the question.
2. Read matching available units and knowledge texts from the database.
3. Write the answer: with the AI model if connected, otherwise from built-in sentences.
4. Check every large number in the model's reply against the facts. If one does not match, use the built-in answer.
5. Hand over to a person if the customer is upset, ready to buy, asks for someone, or the facts do not cover the question.

## Personal data (PDPA)

- Fields are encrypted with AES-256-GCM. Duplicates are found with keyed hashes. The key is kept outside the database; back it up separately.
- Consent is a list of dated answers that is added to, not overwritten.
- Erasing a person deletes their messages, notes, calls, recordings and visits. Closed deals remain as anonymous figures.
- Removing names, phones and emails before AI use is automatic but not perfect: a customer can still type something personal that is not recognised. The default model, Claude Opus 5.6, also requires the provider to keep data for 30 days. Have your privacy officer approve this before connecting it.
- Views, downloads, exports and changes are written to the activity log.
