import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {once} from 'node:events';

const team = new URL('../../team/',import.meta.url);
const fixture = new URL('./session-browser-fixture.js',import.meta.url);

test('refresh restores the authorized channel and thread; explicit sign-out survives refresh', async () => {
  let resolveResult, rejectResult;
  const result = new Promise((resolve,reject) => { resolveResult=resolve; rejectResult=reject; });
  const server = createServer(async (req,res) => {
    try {
      const {pathname} = new URL(req.url,'http://localhost');
      if (pathname === '/result' && req.method === 'POST') {
        let message = '';
        for await (const bytes of req) message += bytes;
        res.end(); resolveResult(message); return;
      }
      if (pathname === '/team/') {
        let html = await readFile(new URL('index.html',team),'utf8');
        // Install the local identity/API fixture before the application's deferred scripts.
        html = html.replace('<script ', '<script src="/fixture.js" defer></script>\n  <script ')
          .replace(/<script src="https:\/\/accounts.google.com\/gsi\/client" defer><\/script>/,'')
          .replace(/connect-src [^;]+/,"connect-src 'self'");
        res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});
        res.end(html); return;
      }
      if (pathname === '/fixture.js' || /^\/team\/[\w-]+\.(js|css)$/.test(pathname)) {
        const source = pathname === '/fixture.js' ? fixture : new URL(path.basename(pathname),team);
        res.writeHead(200,{'Content-Type':pathname.endsWith('.css')?'text/css':'text/javascript'});
        res.end(await readFile(source)); return;
      }
      res.writeHead(404); res.end();
    } catch (error) { rejectResult(error); res.end(); }
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const profile = await mkdtemp(path.join(process.env.TEAM_BROWSER_PROFILE_ROOT || tmpdir(),'team-session-browser-'));
  const binary = process.env.CHROME_BIN || (process.platform === 'win32'
    ? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe' : 'google-chrome');
  const channel = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001', thread = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002';
  const url = 'http://127.0.0.1:'+server.address().port+'/team/?channel='+channel+'&thread='+thread;
  const browser = spawn(binary,['--headless','--disable-gpu','--disable-extensions','--disable-background-networking',
    '--no-first-run','--no-default-browser-check','--disable-dev-shm-usage',...(process.platform==='linux'?['--no-sandbox']:[]),
    '--user-data-dir='+profile,url],{stdio:'ignore',windowsHide:true});
  browser.once('error',rejectResult);
  const deadline = setTimeout(()=>rejectResult(Error('Browser session regression timed out')),45000);
  try { assert.equal(await result,'passed'); }
  finally {
    clearTimeout(deadline);
    const closed = once(browser,'close').catch(()=>{});
    if (browser.exitCode === null) browser.kill();
    await Promise.race([closed,new Promise(resolve=>setTimeout(resolve,1000))]);
    server.closeAllConnections(); server.close();
    await rm(profile,{recursive:true,force:true,maxRetries:3,retryDelay:80}).catch(()=>{});
  }
});

