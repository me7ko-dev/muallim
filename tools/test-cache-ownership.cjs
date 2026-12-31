const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require('node:path').join(__dirname, '../sw.js'), 'utf8');
const origin = 'https://me7ko-dev.github.io';
const root = origin + '/muallim/';
const SHELL = 'mu-shell-v7', DATA = 'mu-data-v2';
const response = (body, status = 200) => ({ body, status, ok: status >= 200 && status < 300, clone() { return response(body, status); } });
function harness(seed = {}, network = async () => { throw Error('offline'); }) {
  const entries = new Map(Object.entries(seed).map(([name, values]) => [name, new Map(Object.entries(values))]));
  const handlers = {}, calls = [];
  let claimed = false;
  function lookup(map, req, options = {}) {
    const key = typeof req === 'string' ? req : req.url;
    if (!options.ignoreSearch) return map.get(key);
    const strip = u => u.split('?')[0];
    return [...map.entries()].find(([url]) => strip(url) === strip(key))?.[1];
  }
  const caches = {
    keys: async () => [...entries.keys()],
    delete: async k => entries.delete(k),
    match: async (req, opts) => {
      for (const map of entries.values()) {
        const hit = lookup(map, req, opts);
        if (hit) return hit;
      }
    },
    open: async name => {
      if (!entries.has(name)) entries.set(name, new Map());
      const map = entries.get(name);
      return { match: async (req, opts) => lookup(map, req, opts), put: async (req, res) => map.set(req.url, res) };
    }
  };
  vm.runInNewContext(source, {
    URL, location: { origin }, caches, setTimeout: () => 0,
    fetch: async req => { calls.push(req.url); return network(req); },
    self: { addEventListener: (name, fn) => handlers[name] = fn, clients: { claim: async () => { claimed = true; } } }
  });
  return {
    entries, calls, get claimed() { return claimed; },
    async activate() { let work; handlers.activate({ waitUntil: p => work = p }); await work; },
    fetch(path, method = 'GET') {
      let work;
      handlers.fetch({request: {url: path.startsWith('http') ? path : root + path, method}, respondWith: p => work = p});
      return work;
    }
  };
}
test('activation only deletes obsolete Muallim versioned caches', async () => {
  const peers = ['qk-shell-v8', 'qk-data-v2', 'pazar-v2', 'rodopska-ferma-v3', 'mu-shell-preview', 'mu-data-v2-backup'];
  const h = harness(Object.fromEntries([...peers, SHELL, DATA, 'mu-shell-v6', 'mu-data-v1'].map(k => [k, {}])));
  await h.activate();
  for (const k of [...peers, SHELL, DATA]) assert.ok(h.entries.has(k), k);
  assert.ok(!h.entries.has('mu-shell-v6'));
  assert.ok(!h.entries.has('mu-data-v1'));
  assert.ok(h.claimed);
});
test('offline shell uses current shell instead of peer or obsolete entries', async () => {
  const url = root + 'index.html';
  const h = harness({'qk-shell-v8': {[url]:response('peer')}, 'mu-shell-v6':{[url]:response('obsolete')}, [SHELL]:{[url]:response('own')}});
  assert.equal((await h.fetch('index.html?rev=1')).body, 'own');
});
test('offline missing shell never returns unrelated cache', async () => {
  const h = harness({'qk-shell-v8': {[root+'js/app.js']:response('peer')}});
  await assert.rejects(h.fetch('js/app.js'), /offline/);
});
test('font uses own data cache even when a peer has the same URL', async () => {
  const url = root + 'fonts/test.woff2';
  const h = harness({'qk-data-v2':{[url]:response('peer')}, [DATA]:{[url]:response('own')}});
  assert.equal((await h.fetch('fonts/test.woff2')).body,'own');
  assert.equal(h.calls.length, 0);
});
test('missing own audio cache fetches network instead of unrelated copy', async () => {
  const url = root + 'audio/letters/ba.mp3';
  const h = harness({'qk-data-v2':{[url]:response('peer')}}, async () => response('fresh'));
  assert.equal((await h.fetch('audio/letters/ba.mp3')).body,'fresh');
  assert.equal(h.calls.length,1);
  assert.equal(h.entries.get(DATA).get(url).body,'fresh');
});
test('online shell refresh remains network first and warms own cache', async () => {
  const url = root+'index.html';
  const h = harness({[SHELL]:{[url]:response('old')}}, async () => response('fresh'));
  assert.equal((await h.fetch('index.html')).body,'fresh');
  assert.equal(h.entries.get(SHELL).get(url).body,'fresh');
});
test('ordinary cross origin and non GET pass through', () => {
  const h = harness();
  assert.equal(h.fetch('https://example.test/a'),undefined);
  assert.equal(h.fetch('index.html','POST'),undefined);
  assert.equal(h.calls.length,0);
});
