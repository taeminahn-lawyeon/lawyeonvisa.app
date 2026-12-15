import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { previewSamples } from './preview-samples.mjs';
import { setTimeout as delay } from 'node:timers/promises';

const team = new URL('../../team/', import.meta.url);
const fixture = new URL('./session-browser-fixture.js', import.meta.url);
const channel = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001';
const thread = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002';

async function runBrowser(profile, url, result, size) {
  const binary = process.env.CHROME_BIN || (process.platform === 'win32'
    ? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe' : 'google-chrome');
  const browser = spawn(binary, ['--headless', '--window-size=' + size, '--disable-gpu', '--disable-extensions', '--disable-popup-blocking',
    '--disable-background-networking', '--disable-dev-shm-usage', '--no-first-run', '--no-default-browser-check',
    '--host-resolver-rules=MAP * ~NOTFOUND,EXCLUDE 127.0.0.1', '--remote-debugging-pipe', '--user-data-dir=' + profile,
    ...(process.platform === 'linux' ? ['--no-sandbox'] : []), url],
  { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], windowsHide: true });
  const exited = once(browser, 'close');
  // Only Browser.close uses the DevTools pipe. Let Chrome flush the profile and exit normally.
  for (const pipe of browser.stdio.slice(3)) pipe.on('error', () => {});
  browser.stdio[4].resume();
  let timer;
  try {
    const status = await Promise.race([result, exited.then(([code, signal]) => {
      throw Error('Chrome exited before the scenario finished (' + (code ?? signal) + ')');
    }), new Promise((_, reject) => { timer = setTimeout(() => reject(Error('Browser scenario timed out')), 30000); })]);
    assert.equal(status, 'passed', status);
  } finally {
    clearTimeout(timer);
    if (browser.pid && browser.exitCode === null && browser.signalCode === null) {
      browser.stdio[3].write(JSON.stringify({ id: 1, method: 'Browser.close' }) + '\0');
      const stopped = await Promise.race([exited.then(() => true), delay(3000, false, {ref:false})]);
      if (!stopped) {
        browser.kill('SIGKILL');
        await exited;
        throw Error('Chrome did not close its profile normally');
      }
    }
  }
}

test('a real Chrome profile retains only authorized messenger sessions across restarts', {timeout: 240000}, async t => {
  const manifest = JSON.parse(await readFile(new URL('manifest.webmanifest', team), 'utf8'));
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.background_color, '#000000');
  assert.equal(manifest.theme_color, manifest.background_color);
  const fixtureSource = await readFile(fixture, 'utf8');
  const previewFixture = await readFile(new URL('./file-preview-browser-fixture.js', import.meta.url), 'utf8');
  const feedFixture = await readFile(new URL('./thread-feed-browser-fixture.js', import.meta.url), 'utf8');
  const inboxFixture = await readFile(new URL('./inbox-browser-fixture.js', import.meta.url), 'utf8');
  const formattingFixture = await readFile(new URL('./formatting-browser-fixture.js', import.meta.url), 'utf8');
  const authorFixture = await readFile(new URL('./channel-author-browser-fixture.js', import.meta.url), 'utf8');
  const editFixture = await readFile(new URL('./relo-edit-browser-fixture.js', import.meta.url), 'utf8');
  let scenario, finish;
  const server = createServer(async (req, res) => {
    try {
      const {pathname} = new URL(req.url, 'http://localhost');
      if (pathname === '/result' && req.method === 'POST') {
        let message = '';
        for await (const bytes of req) message += bytes;
        res.end();
        finish(message);
        return;
      }
      if (pathname === '/team/') {
        const html = (await readFile(new URL('index.html', team), 'utf8'))
          .replace('<script ', '<script src="/fixture.js" defer></script>\n  <script ')
          .replace(/<script src="https:\/\/accounts.google.com\/gsi\/client" defer><\/script>/, '')
          .replace(/connect-src [^;]+/, "connect-src 'self'");
        res.writeHead(200, {'Content-Type':'text/html; charset=utf-8', 'Cache-Control':'no-store'});
        res.end(html);
        return;
      }
      if (pathname === '/fixture.js') {
        res.writeHead(200, {'Content-Type':'text/javascript', 'Cache-Control':'no-store'});
        const attachments = scenario === 'attachments' ? 'window.qaSamples = ' + JSON.stringify(previewSamples()) + ';\n' + previewFixture + '\n' : '';
        const threads = scenario === 'threads' ? feedFixture + '\n' : scenario === 'inbox' ? inboxFixture + '\n' :
          scenario === 'formatting' ? formattingFixture + '\n' :
          scenario === 'relo-edit' ? editFixture + '\n' :
          scenario.startsWith('channel-author') ? authorFixture + '\n' : '';
        res.end('window.qaScenario = ' + JSON.stringify(scenario) + ';\n' + attachments + threads + fixtureSource);
        return;
      }
      if (/^\/team\/(?:vendor\/pdfjs-[\d.]+\/)?[\w.-]+\.(js|css|json)$/.test(pathname)) {
        const asset = await readFile(new URL(pathname.slice('/team/'.length), team));
        const types = {'.css':'text/css', '.js':'text/javascript', '.json':'application/json'};
        res.writeHead(200, {'Content-Type':types[path.extname(pathname)]});
        // A loopback tab has no Android WebAPK. Exercise its launch styles
        // under the tab's display mode without changing the system palette.
        if (scenario === 'mobile' && pathname === '/team/app.css') {
          res.end(asset.toString().replace('(display-mode: standalone)', '(display-mode: browser)'));
        } else res.end(asset);
        return;
      }
      res.writeHead(404);
      res.end();
    } catch (error) {
      finish?.(error.message);
      res.writeHead(500);
      res.end();
    }
  });
  const profile = await mkdtemp(path.join(process.env.TEAM_BROWSER_PROFILE_ROOT || tmpdir(), 'team-session-browser-'));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port + '/team/?channel=' + channel + '&thread=' + thread;
  async function launch(family, phase, size = '1440,1000') {
    scenario = phase;
    const result = new Promise(resolve => { finish = resolve; });
    await runBrowser(path.join(profile, family), url, result, size);
  }
  try {
    await t.test('mobile sign-in, restored workspace and drawer share the same identity', () => launch('phone','mobile','390,844'));
    await t.test('attachments show thumbnails, preview in the workspace and download only when chosen', () => launch('files','attachments'));
    await t.test('thread feed, replies, reactions and the active case folder work together', () => launch('feed','threads'));
    await t.test('personal lists use the workspace and team profiles require administrator access', () => launch('personal','inbox'));
    await t.test('phone layout supports presence and channel management', () => launch('personal-phone','inbox','390,844'));
    await t.test('formatting shortcuts style channel posts and thread replies', () => launch('compose','formatting'));
    await t.test('phone composers preserve rich drafts and render sent formatting', () => launch('compose-phone','formatting','390,844'));
    await t.test('authorized staff edit current and historical Relo messages in place', () => launch('edit','relo-edit'));
    await t.test('phone message menus respect Relo edit permissions', () => launch('edit-phone','relo-edit','390,844'));
    await t.test('Relo channel posts, retries, and replies use independent author choices',
      () => launch('delegation','channel-author'));
    await t.test('ordinary staff post only as themselves in channels and threads',
      () => launch('ordinary-staff','channel-author-denied'));
    await t.test('older servers retain Relo replies and use staff identity for channel posts',
      () => launch('legacy-author','channel-author-legacy'));
    await t.test('same-tab reload, full browser restart and protected channel/thread', async () => {
      await launch('continuity', 'sign-in');
      await launch('continuity', 'cold-restore');
    });
    await t.test('offline startup, retry, second tab, explicit sign-out and restart', async () => {
      await launch('sign-out', 'sign-in');
      await launch('sign-out', 'offline-and-sign-out');
      await launch('sign-out', 'signed-out');
    });
    for (const phase of ['expired', 'access-revoked']) {
      await t.test(phase + ' credentials are cleared and private content stays hidden', () => launch(phase, phase));
    }
    await t.test('damaged device credentials can be replaced by signing in again', () => launch('repair', 'corrupted'));
    await t.test('a valid session from the previous version is restored after migration and restart', async () => {
      await launch('migration', 'legacy');
      await launch('migration', 'cold-restore');
    });
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(profile, {recursive:true, force:true, maxRetries:3, retryDelay:80});
  }
});
