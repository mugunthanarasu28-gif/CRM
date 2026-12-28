import { config } from './config.js';
import { get } from './db.js';
import { createServer, startScheduler } from './app.js';
if (config.demo && !get('SELECT 1 FROM users')) await (await import('./seed.js')).seed();
createServer().listen(config.port, config.host, () => { console.log(`CRM ready at ${config.publicUrl}  (AI: ${config.ai.enabled ? config.ai.model : 'built-in, no AI key set'})`); startScheduler(); });
