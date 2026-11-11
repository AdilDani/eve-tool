// Optional EVE login (EVE SSO, OAuth 2 with PKCE, no secret stored).
// Read-only scopes: where you are, which ship, your assets and your wallet
// transactions. Everything else in the app works without it.
//
// Setup: register an application at https://developers.eveonline.com with
// callback URL http://localhost:51515/callback and the scopes below, then
// put its Client ID in Settings (saved to config.json, which git ignores).
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { ipcMain, shell } = require('electron');
const { dirs, readJson, writeJson } = require('../planner/paths');

const ROOT = path.join(__dirname, '..');
const CONFIG_FILE = path.join(ROOT, 'config.json');
const TOKEN_FILE = path.join(dirs.data, 'sso.json');
const AUTH = 'https://login.eveonline.com/v2/oauth/authorize';
const TOKEN = 'https://login.eveonline.com/v2/oauth/token';
const ESI = 'https://esi.evetech.net/latest';
const UA = 'eve-tool/0.1 (personal desktop tool)';
const SCOPES = ['esi-location.read_location.v1', 'esi-location.read_ship_type.v1', 'esi-location.read_online.v1', 'esi-assets.read_assets.v1', 'esi-wallet.read_character_wallet.v1'];

const b64url = (buf) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function jwtPayload(token) {
  try {
    return JSON.parse(Buffer.from(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
  } catch {
    return null;
  }
}

class Sso {
  constructor({ db, onLocation = () => {}, onChange = () => {} }) {
    Object.assign(this, { db, onLocation, onChange });
    this.tokens = readJson(TOKEN_FILE, null);
    this.error = null;
    this.location = null;
    this.timer = null;
    this.server = null;
  }

  config() {
    const c = readJson(CONFIG_FILE, {});
    return { clientId: String(c.esiClientId || '').trim(), port: Number(c.esiCallbackPort) || 51515 };
  }

  status() {
    const c = this.config();
    return {
      available: !!c.clientId,
      callback: `http://localhost:${c.port}/callback`,
      scopes: SCOPES,
      loggedIn: !!(this.tokens && this.tokens.refreshToken),
      character: this.tokens ? this.tokens.characterName : null,
      location: this.location,
      error: this.error,
    };
  }

  setClientId(id) {
    const c = readJson(CONFIG_FILE, {});
    fs.writeFileSync(CONFIG_FILE, JSON.stringify({ ...c, esiClientId: String(id || '').trim(), esiCallbackPort: c.esiCallbackPort || 51515 }, null, 2));
    this.onChange();
  }

  // Opens the EVE login page in your browser and waits for it to come back.
  login() {
    const { clientId, port } = this.config();
    if (!clientId) throw new Error('Put your application Client ID in Settings first.');
    const verifier = b64url(crypto.randomBytes(32));
    const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
    const state = b64url(crypto.randomBytes(16));
    const redirect = `http://localhost:${port}/callback`;
    if (this.server) this.server.close();
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.server.close();
        reject(new Error('Login timed out after 5 minutes.'));
      }, 300000);
      this.server = http.createServer(async (req, res) => {
        const url = new URL(req.url, redirect);
        if (url.pathname !== '/callback') {
          res.writeHead(404).end();
          return;
        }
        const done = (ok, text) => {
          res.writeHead(ok ? 200 : 400, { 'Content-Type': 'text/html; charset=utf-8' }).end(`<body style="font:16px system-ui;background:#0d1117;color:#e3e8ee;padding:40px">${text}</body>`);
          clearTimeout(timeout);
          this.server.close();
          this.server = null;
        };
        if (url.searchParams.get('state') !== state || !url.searchParams.get('code')) {
          done(false, 'Login failed: the answer from EVE did not match. Try again from the app.');
          reject(new Error('Login state mismatch'));
          return;
        }
        try {
          await this.exchange({ grant_type: 'authorization_code', code: url.searchParams.get('code'), client_id: clientId, code_verifier: verifier });
          done(true, `Logged in as <b>${this.tokens.characterName}</b>. You can close this tab.`);
          this.start();
          resolve(this.status());
        } catch (err) {
          done(false, `Login failed: ${err.message}`);
          reject(err);
        }
      });
      this.server.on('error', (err) => {
        clearTimeout(timeout);
        reject(new Error(`Could not listen on port ${port}: ${err.message}`));
      });
      this.server.listen(port, '127.0.0.1', () => {
        const q = new URLSearchParams({ response_type: 'code', redirect_uri: redirect, client_id: clientId, scope: SCOPES.join(' '), code_challenge: challenge, code_challenge_method: 'S256', state });
        shell.openExternal(`${AUTH}?${q}`);
      });
    });
  }

  async exchange(form) {
    const res = await fetch(TOKEN, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': UA }, body: new URLSearchParams(form).toString() });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error_description || body.error || `HTTP ${res.status}`);
    const claims = jwtPayload(body.access_token) || {};
    const characterId = Number(String(claims.sub || '').split(':').pop());
    if (!characterId) throw new Error('The login did not include a character.');
    this.tokens = { characterId, characterName: claims.name, accessToken: body.access_token, refreshToken: body.refresh_token || (this.tokens && this.tokens.refreshToken), expiresAt: Date.now() + (body.expires_in || 1199) * 1000, scopes: claims.scp };
    writeJson(TOKEN_FILE, this.tokens);
    this.error = null;
    this.onChange();
  }

  logout() {
    this.stop();
    this.tokens = null;
    this.location = null;
    try {
      fs.unlinkSync(TOKEN_FILE);
    } catch {
      /* already gone */
    }
    this.onChange();
  }

  async token() {
    if (!this.tokens) return null;
    if (Date.now() < this.tokens.expiresAt - 60000) return this.tokens.accessToken;
    await this.exchange({ grant_type: 'refresh_token', refresh_token: this.tokens.refreshToken, client_id: this.config().clientId });
    return this.tokens.accessToken;
  }

  async get(pathAndQuery) {
    const token = await this.token();
    if (!token) throw new Error('Not logged in');
    const res = await fetch(`${ESI}${pathAndQuery}${pathAndQuery.includes('?') ? '&' : '?'}datasource=tranquility`, { headers: { Authorization: `Bearer ${token}`, 'User-Agent': UA, Accept: 'application/json' } });
    if (!res.ok) throw new Error(`ESI ${res.status} on ${pathAndQuery.split('?')[0]}`);
    return { body: await res.json(), pages: Number(res.headers.get('x-pages')) || 1 };
  }

  // Every 8 seconds: system, docked or not, and ship. Used as a backup for
  // the chat log and to pause the session while docked.
  async pollLocation() {
    if (!this.tokens) return;
    const id = this.tokens.characterId;
    try {
      const [loc, ship] = await Promise.all([this.get(`/characters/${id}/location/`), this.get(`/characters/${id}/ship/`).catch(() => ({ body: {} }))]);
      const next = { systemId: loc.body.solar_system_id, docked: !!(loc.body.station_id || loc.body.structure_id), stationId: loc.body.station_id || loc.body.structure_id || null, shipTypeId: ship.body.ship_type_id || null, shipName: ship.body.ship_name || null };
      const changed = !this.location || ['systemId', 'docked', 'shipTypeId'].some((k) => this.location[k] !== next[k]);
      this.location = next;
      this.error = null;
      if (changed) {
        this.onLocation(next);
        this.onChange();
      }
    } catch (err) {
      this.error = err.message;
    }
  }

  // Wallet transactions (sales of logged loot show up in Stats).
  async syncWallet() {
    if (!this.tokens) return 0;
    const id = this.tokens.characterId;
    const { body } = await this.get(`/characters/${id}/wallet/transactions/`);
    const put = this.db.prepare('insert or ignore into wallet (transaction_id, character_id, date, type_id, quantity, unit_price, is_buy, location_id, client_id) values (?, ?, ?, ?, ?, ?, ?, ?, ?)');
    let n = 0;
    for (const t of body) n += Number(put.run(t.transaction_id, id, Date.parse(t.date), t.type_id, t.quantity, t.unit_price, t.is_buy ? 1 : 0, t.location_id, t.client_id).changes);
    return n;
  }

  // End-of-session check against your assets (ESI caches them for about an
  // hour, so this is a rough cross-check, never the loot record itself).
  async afterSession(sessionId) {
    if (!this.tokens || !sessionId) return null;
    await this.syncWallet().catch(() => 0);
    const id = this.tokens.characterId;
    const first = await this.get(`/characters/${id}/assets/`);
    let assets = first.body;
    for (let p = 2; p <= first.pages; p++) assets = assets.concat((await this.get(`/characters/${id}/assets/?page=${p}`)).body);
    const owned = new Map();
    for (const a of assets) owned.set(a.type_id, (owned.get(a.type_id) || 0) + a.quantity);
    const logged = this.db.prepare('select type_id, sum(qty) qty from loot where session_id = ? and type_id is not null group by type_id').all(sessionId);
    const missing = logged.filter((l) => (owned.get(l.type_id) || 0) < l.qty).length;
    return { types: logged.length, missing };
  }

  start() {
    this.stop();
    if (!this.tokens) return;
    this.pollLocation();
    this.timer = setInterval(() => this.pollLocation(), 8000);
    this.walletTimer = setInterval(() => this.syncWallet().catch(() => {}), 30 * 60000);
    this.syncWallet().catch(() => {});
  }

  stop() {
    clearInterval(this.timer);
    clearInterval(this.walletTimer);
    this.timer = null;
    if (this.server) this.server.close();
  }

  registerIpc() {
    ipcMain.handle('sso:status', () => this.status());
    ipcMain.handle('sso:setClientId', (_e, id) => this.setClientId(id));
    ipcMain.handle('sso:login', () => this.login());
    ipcMain.handle('sso:logout', () => this.logout());
  }
}

module.exports = { Sso, SCOPES, jwtPayload };
