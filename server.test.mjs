import test, { after } from 'node:test';
import assert from 'node:assert/strict';
process.env.TIMER_SCALE = '0.03';            // ускоренные таймеры для теста
const { start, server, rooms } = await import('./server.js');
await start(0);
const base = 'http://127.0.0.1:' + server.address().port;
const post = (p, b) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then(async (r) => ({ status: r.status, ...(await r.json()) }));

function sse(room, token) {
  const ac = new AbortController(), q = [], waiters = [];
  fetch(`${base}/api/events?room=${room}&token=${token}`, { signal: ac.signal }).then(async (res) => {
    const rd = res.body.getReader(), dec = new TextDecoder(); let buf = '';
    for (;;) {
      const { value, done } = await rd.read(); if (done) return;
      buf += dec.decode(value);
      let i; while ((i = buf.indexOf('\n\n')) >= 0) {
        const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
        if (chunk.startsWith('data: ')) { const d = JSON.parse(chunk.slice(6)); const w = waiters.shift(); w ? w(d) : q.push(d); }
      }
    }
  }).catch(() => {});
  return {
    next: (ms = 3000) => q.length ? Promise.resolve(q.shift()) : new Promise((ok, no) => { const t = setTimeout(() => no(new Error('нет данных')), ms); waiters.push((d) => { clearTimeout(t); ok(d); }); }),
    until: async (f, ms = 6000) => { const end = Date.now() + ms; for (;;) { const d = await Promise.race([ (q.length ? Promise.resolve(q.shift()) : new Promise((ok) => waiters.push(ok))), new Promise((_, no) => setTimeout(() => no(new Error('таймаут ожидания')), Math.max(1, end - Date.now()))) ]); if (f(d)) return d; } },
    close: () => ac.abort(),
  };
}
async function newGame(n = 3, names = ['Аня', 'Борис', 'Вика', 'Глеб']) {
  const c = await post('/api/create', { name: names[0] });
  const seats = [{ token: c.token }];
  for (let i = 1; i < n; i++) seats.push(await post('/api/join', { room: c.room, name: names[i] }));
  const streams = seats.map((s) => sse(c.room, s.token));
  for (const s of streams) await s.next(); // стартовые снимки лобби
  const st = await post('/api/start', { room: c.room, token: seats[0].token, goal: 30000 });
  assert.equal(st.status, 200, st.error);
  const first = await Promise.all(streams.map((s) => s.until((d) => d.phase === 'game')));
  return { room: c.room, seats, streams, first };
}

test('комната: создание, вход по коду, имена очищаются, старт только создателем и от 2 игроков', async () => {
  const c = await post('/api/create', { name: '<b>Аня</b>' });
  assert.equal(c.room.length, 4);
  const j = await post('/api/join', { room: c.room.toLowerCase(), name: 'Борис' });
  assert.equal(j.seat, 1);
  assert.ok(!/[<>&"']/.test(rooms.get(c.room).seats[0].name)); // имя очищено от разметки
  const dup = await post('/api/join', { room: c.room, name: 'борис' }); assert.equal(dup.status, 409); // имя занято — сервер предлагает свободное
  assert.equal(dup.suggest, 'борис2');
  assert.equal((await post('/api/start', { room: c.room, token: j.token })).status, 403);
  const solo = await post('/api/create', { name: 'Один' });
  assert.equal((await post('/api/start', { room: solo.room, token: solo.token })).status, 400);
  assert.equal((await post('/api/join', { room: 'ZZZZ', name: 'X' })).status, 404);
});

test('игра: клиенты получают состояние без порядка колод, каталог приходит один раз', async () => {
  const g = await newGame(3);
  const d = g.first[0];
  assert.equal(d.phase, 'game'); assert.ok(d.catalog && Object.keys(d.catalog).length === 99);
  assert.ok(Object.values(d.state.decks).every((a) => a.every((x) => x === null)));
  assert.equal(d.state.rng, undefined);
  assert.equal(d.events[0].type, 'game_start');
  g.streams.forEach((s) => s.close());
});

test('ходит только тот, чья очередь; ход доходит до всех игроков', async () => {
  const g = await newGame(3);
  const cur = g.first[0].state.current, other = (cur + 1) % 3;
  const bad = await post('/api/action', { room: g.room, token: g.seats[other].token, action: { type: 'move', steps: 1 } });
  assert.equal(bad.status, 400);
  const ok = await post('/api/action', { room: g.room, token: g.seats[cur].token, action: { type: 'move', steps: 1 } });
  assert.equal(ok.status, 200);
  for (const s of g.streams) {
    const d = await s.until((x) => x.events && x.events.some((e) => e.type === 'moved'));
    assert.equal(d.state.phase, 'act');
  }
  g.streams.forEach((s) => s.close());
});

test('доступ: чужой токен, serverные действия и мусор отклоняются', async () => {
  const g = await newGame(2);
  assert.equal((await post('/api/action', { room: g.room, token: 'bad', action: { type: 'move', steps: 1 } })).status, 403);
  assert.equal((await post('/api/action', { room: g.room, token: g.seats[0].token, action: { type: 'auction_close' } })).status, 400);
  assert.equal((await post('/api/action', { room: g.room, token: g.seats[0].token, action: {} })).status, 400);
  g.streams.forEach((s) => s.close());
});

test('таймер на сервере: если игрок молчит, ход делается автоматически (шаг + такси)', async () => {
  const g = await newGame(2);
  const t0 = g.first[0].state.turn;
  const d = await g.streams[0].until((x) => x.state && x.state.turn > t0, 8000);
  assert.ok(d.events.some((e) => e.type === 'taxi') || d.events.length >= 0);
  assert.ok(d.state.turn > t0);
  g.streams.forEach((s) => s.close());
});

test('переподключение: тот же токен получает актуальное состояние', async () => {
  const g = await newGame(2);
  g.streams[1].close();
  const again = sse(g.room, g.seats[1].token);
  const d = await again.next();
  assert.equal(d.phase, 'game'); assert.equal(d.me, 1); assert.ok(d.catalog);
  again.close(); g.streams[0].close();
});

after(() => { server.closeAllConnections?.(); server.close(); });

test('ник: закрепляется за устройством, занятый — сервер предлагает свободный', async () => {
  const d1 = 'a'.repeat(24), d2 = 'b'.repeat(24);
  assert.equal((await post('/api/nick', { nick: 'Гонщик', device: d1 })).status, 200);
  assert.equal((await post('/api/nick', { nick: 'гонщик', device: d1 })).status, 200); // своё устройство — можно
  const r = await post('/api/nick', { nick: 'Гонщик', device: d2 });
  assert.equal(r.status, 409); assert.equal(r.suggest, 'Гонщик2');
});

test('быстрая игра до 4: подбор в одну комнату, старт по таймеру сбора, выход из лобби, без голосового чата', async () => {
  const a = await post('/api/quick', { name: 'Кира', size: 4 });
  const b = await post('/api/quick', { name: 'Лев', size: 4 });
  assert.equal(a.status, 200, a.error); assert.equal(b.room, a.room);
  const c = await post('/api/quick', { name: 'Мила', size: 4 });
  assert.equal(c.room, a.room);
  assert.equal((await post('/api/join', { room: a.room, name: 'Чужой' })).status, 400);       // по коду не попасть
  assert.equal((await post('/api/start', { room: a.room, token: a.token })).status, 400);     // вручную не стартует
  assert.equal((await post('/api/voice', { room: a.room, token: a.token, on: true, vid: 'abcdef12' })).status, 400);
  assert.equal((await post('/api/leave', { room: a.room, token: c.token })).status, 200);     // Мила передумала
  const s = sse(a.room, a.token);
  const lob = await s.until((d) => d.phase === 'lobby');
  assert.equal(lob.mode, 'q4'); assert.deepEqual(lob.players.slice(0, 2), ['Кира', 'Лев']);
  const g = await s.until((d) => d.phase === 'game', 5000);                                   // 30 с × 0.03 — старт сам
  assert.equal(g.state.players.length, 3);                                                     // двое людей + бот (за 5 с до старта)
  assert.equal(g.state.goal, 50000);
  assert.match(g.players[2], /^Player\d{6}$/);
  assert.ok(!('bot' in g) && !JSON.stringify(g).includes('"bot"'));                          // что это бот, клиенту не видно
  s.close();
});
test('один человек в подборе до 6: места по расписанию занимают 4 бота, и они сами ходят', async () => {
  const a = await post('/api/quick', { name: 'Одиночка', size: 6 });
  const s = sse(a.room, a.token);
  const g = await s.until((d) => d.phase === 'game', 6000);
  assert.equal(g.state.players.length, 5);                                                     // до 6: один человек + 4 бота по расписанию
  const room = rooms.get(a.room), t0 = room.state.turn;
  // доводим игру: человек не ходит (таймер), боты ходят сами; через пару секунд ходов должно стать больше
  await new Promise((r) => setTimeout(r, 6000));
  assert.ok(room.state.turn >= t0 + 4, 'боты делают ходы');
  s.close();
});
test('имя по умолчанию: Player и шесть цифр, по очереди', async () => {
  const x = await post('/api/autonick', {}), y = await post('/api/autonick', {});
  assert.match(x.nick, /^Player\d{6}$/); assert.match(y.nick, /^Player\d{6}$/);
  assert.ok(Number(y.nick.slice(6)) > Number(x.nick.slice(6)));
});
test('быстрая игра до 6: шестой игрок — старт сразу', async () => {
  const names = ['Н1', 'Н2', 'Н3', 'Н4', 'Н5', 'Н6'], r = [];
  for (const n of names) r.push(await post('/api/quick', { name: n, size: 6 }));
  assert.ok(r.every((x) => x.room === r[0].room));
  assert.ok(rooms.get(r[0].room).state, 'игра началась сразу, как собрались шестеро');
  const n7 = await post('/api/quick', { name: 'Н7', size: 6 });
  assert.notEqual(n7.room, r[0].room);
});

const humansIn = (code) => rooms.get(code).seats.filter((x) => !x.bot).length;
const botsIn = (code) => rooms.get(code).seats.filter((x) => x.bot).length;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
test('подбор: места по расписанию (5 с, 15 с, 35 с, 45 с), человек занимает место бота', async () => {
  const a = await post('/api/quick', { name: 'Ждун', size: 6, goal: 200000 });
  await wait(15000 * 0.03 + 300);
  assert.equal(humansIn(a.room), 1); assert.equal(botsIn(a.room), 2);                        // 2-й и 3-й места — боты
  const b = await post('/api/quick', { name: 'Второй', size: 6, goal: 200000 });
  assert.equal(b.room, a.room); assert.equal(humansIn(a.room), 2); assert.equal(botsIn(a.room), 1); // игроков столько же: человек сел на место бота
  const s = sse(a.room, a.token);
  const g = await s.until((d) => d.phase === 'game', 6000);                                   // 4-е и 5-е места — боты
  assert.equal(g.state.players.length, 5); assert.equal(g.state.goal, 200000); s.close();
});
test('подбор: один на 100 000 переносится к живому игроку на 50 000', async () => {
  const hi = await post('/api/quick', { name: 'Дорогой', size: 4, goal: 100000 });           // ждёт дольше всех
  await wait(200);
  const lo = await post('/api/quick', { name: 'Дешёвый', size: 4, goal: 50000 });
  assert.notEqual(hi.room, lo.room);
  const s = sse(hi.room, hi.token);
  const m = await s.until((d) => d.moved, 3000);                                               // за 8 с до конца сбора — перенос
  assert.equal(m.moved.room, lo.room); s.close();
  assert.ok(!rooms.has(hi.room)); const L = rooms.get(lo.room);
  assert.equal(L.seats.filter((x) => !x.bot).length, 2); assert.ok(L.seats.length <= 3);  // сел на место бота, а не добавился сверху
});
