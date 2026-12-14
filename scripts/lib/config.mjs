// Shared settings for the data scripts.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

// The current season's league. Older seasons are found by following previous_league_id.
export const LEAGUE_ID = process.env.SLEEPER_LEAGUE_ID || '1396664234179305472';

// Where raw Sleeper responses are cached. Override with DATA_DIR (e.g. for mock data).
export const DATA_DIR = path.resolve(root, process.env.DATA_DIR || 'data');
export const RAW_DIR = path.join(DATA_DIR, 'raw');

// Where the processed data for the site is written.
export const SITE_JSON = path.join(root, 'src', 'data', 'site.json');

export const API_BASE = process.env.SLEEPER_API_BASE || 'https://api.sleeper.app/v1';

// Highest week number we will ever ask Sleeper about.
export const MAX_WEEK = 18;

// Undocumented host the Sleeper apps use for % rostered / % started ("research").
export const API_COM_BASE = process.env.SLEEPER_COM_BASE || 'https://api.sleeper.com';

// Seasons imported once from Yahoo (before the league moved to Sleeper). See scripts/fetch-yahoo.mjs.
export const YAHOO_DIR = path.join(DATA_DIR, 'yahoo');
// Hand-kept Yahoo manager -> Sleeper user map. Always read from the repo's data/, also with mock data.
export const YAHOO_MANAGERS = path.join(root, 'data', 'yahoo', 'managers.json');
