# What is built

**Built**: works in this version. **Needs account**: the code is written, but it has never been run against the real service, because that needs an account and keys. **Partial / Not done**: see the note.

| Requirement | State | Notes |
|---|---|---|
| 2 corporate websites | Built | Demo sites. On your real sites, add `widget.js` and a form marked `data-lead`. |
| LINE, WhatsApp, Telegram | Needs account | Receive and reply. LINE setup and testing: `docs/LINE.md`. Until connected, replies are marked "not delivered". WhatsApp only allows free-form replies within 24 hours of the customer's last message; approved templates are not built. |
| Facebook, Instagram | Needs account | Messages, and Facebook lead forms. |
| TikTok, Google Ads leads | Needs account | Lead forms only. The TikTok message format must be checked against a real lead. |
| Google SEO, Google My Business | Partial | Counted as lead sources from website visits. Google closed Business Profile chat in 2024, so there are no messages to read. Search Console rankings are not read. |
| Smart routing and timed escalation | Built | Language, then enquiry type, then load. Default window: 5 minutes. |
| Roles (agent, manager, executive) | Built | Checked on the server for every request. Agents see their own records, managers their team. |
| Browser calling, log, recording | Built | Works through a link or the website call button. Calls between different networks need a TURN server. Dialling ordinary phone numbers needs a telephone provider and is not built. |
| Duplicates, pipeline, tasks, alerts | Built | Push alerts need HTTPS outside localhost. |
| Competitor monitor and recommendations | Built | Reads public web pages, follows robots.txt. Social media pages usually block this. |
| Ad copy tools | Built | Built-in templates; better with an AI model. Improving existing text needs the model. |
| Personal recommendations and pitches | Built | Only for visitors who agreed to tracking. |
| Audiences, scheduled messages, A/B tests | Built | Delivery needs a connected channel. |
| Ad bidding | Partial | Decides and stores new bids. Reading real spend from, and sending bids to, the ad platforms is not built. Ad figures are demo data. |
| RAG assistant on LINE, WhatsApp, web, phone | Built (web), needs account (others) | Reads live units and knowledge texts. A reply with a price that is not in the database is discarded. The phone assistant speaks English only. |
| Detect hot or frustrated leads, hand over | Built | |
| Dashboards by person, team, role | Built | |
| Marketing, ad, pipeline and support reports | Built | |
| Broker commissions and file vault | Built | "Paid" is a record only; no money moves. |
| PDPA: consent, retention, erasure, export | Built | Needs legal review. Backups you make yourself must follow the same erasure rules. |
| Encryption at rest | Partial | Names, phones, emails, messages, notes, recordings and vault files are encrypted. Deal titles, tasks, browsing history and business figures are not, so also use disk encryption. |
| Encryption in transit | Built | With the HTTPS setup in `deploy`. |
| Cloud entry with on-premise data | Partial | Setup files are in `deploy`. They have not been run. |
| REST API and webhooks | Built | `/developers`. REST was chosen; there is no GraphQL. |

## Not done

Independent security audit and penetration test, legal review, and a real production launch.
