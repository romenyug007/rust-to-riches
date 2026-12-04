// Боты для быстрых игр: играют «средне» — без грубых ошибок, но и не идеально.
// botAction(s, me, mem) → действие для applyAction или null (сейчас боту делать нечего).
// mem — память бота на партию (сколько раз ставил на этом аукционе и т.п.).
import * as E from './game-engine.js';

const rnd = Math.random;
const RATE = { vedro: 100, bitye: 100, family: 100, premium: 200, retro: 200 }; // такси за очко кубика
const AVG_DEFECT = { vedro: 500, premium: 2200 };                               // ожидаемый ремонт по дефекту

function expRepair(card) { // сколько примерно уйдёт на ремонт после покупки
  if (card.deck === 'family') return 0;
  if (card.deck === 'retro') return (card.repair && card.repair.cost) || 0;
  if (card.deck === 'bitye') return (card.repair && card.repair.die_3_4) || 0;
  return AVG_DEFECT[card.deck] || 0;
}
const reserve = (s) => 500 + 100 * s.round; // «подушка»: с ростом игры бот держит запас побольше
const broken = (c) => !c.repaired && !c.buyer && !(c.defect && c.defect.kind === 'buyer');

function cellScore(s, p, cell) { // насколько полезно встать на клетку
  const cars = p.cars, cash = p.cash, repairedN = cars.filter((c) => c.repaired).length;
  const fixable = E.repairCosts(s, p.id), canFix = Object.values(fixable).some((v) => v <= cash - 300);
  const sellable = cars.some((c) => !broken(c));
  switch (cell) {
    case 'vedro': case 'bitye': case 'family': case 'premium': case 'retro': case 'avtopodbor':
      return cash >= 1200 && cars.length < 5 ? 3 : 0.8;
    case 'avtoservis': return canFix ? 4 : 0.4;
    case 'perekup': return sellable ? 3.5 : 0.5;
    case 'dealer': return sellable ? 4.5 : 0.5;
    case 'prokat': return repairedN ? 1.5 + repairedN : 0.4;
    case 'bank': return cash > 3000 ? 3 : 1.2;
    case 'lottery': return 1.5;
    case 'tehosmotr': return 0.7;
    case 'ugon': return 1.3;
    default: return cell.startsWith('gonka') ? 1.4 : 1;
  }
}

export function botAction(s, me, mem) {
  const p = s.players[me];
  if (!p || p.eliminated || s.phase === 'over') return null;
  const actor = E.actor(s);

  // долг возвращаем при первой возможности, если деньги есть с запасом
  const debt = E.loanInfo(s, me).repayable.find((r) => r.canPay && p.cash - r.due >= 800);
  if (debt) return { type: 'repay_loan', loanId: debt.loanId };

  // ---- открытые фазы: могут все ----
  if (s.phase === 'auction') {
    const A = s.auction, key = s.turn + ':' + A.cardId;
    if (!E.auctionCanBid(s, me)) return null;
    const m = mem.auc[key] || (mem.auc[key] = { n: 0, max: 2 + (rnd() < 0.5 ? 1 : 0), out: false });
    if (m.out) return null;
    const card = s.catalog[A.cardId], next = A.bidder == null ? A.bid : A.bid + E.AUCTION_STEP;
    const worth = card.sell - expRepair(card) - 200;                   // дороже — уже невыгодно
    if (m.n >= m.max || next > worth || p.cash - next < reserve(s)) { m.out = true; return { type: 'auction_pass' }; }
    m.n++;
    return { type: 'bid', amount: next };
  }
  if (s.phase === 'race_join') {
    const R = s.race, key = 'race:' + s.turn;
    if (mem[key] || !E.raceEligible(s).includes(me)) return null;
    mem[key] = 1;
    const ok = R.stake === 0 ? rnd() < 0.7 : (R.stake <= p.cash * 0.12 && rnd() < 0.5);
    return { type: ok ? 'race_join' : 'race_skip' };
  }
  if (s.phase === 'loan') {
    const R = s.loanReq, key = 'loan:' + s.turn + ':' + R.borrower + ':' + R.amount;
    if (R.borrower === me || mem[key]) return null;
    mem[key] = 1;
    if (p.cash >= R.amount + 2000 && R.amount <= p.cash * 0.3 && rnd() < 0.5) return { type: 'loan_accept' };
    return null;
  }

  if (actor !== me) return null; // дальше — только в свой ход

  switch (s.phase) {
    case 'move': {
      const moves = E.legalActions(s).filter((a) => a.type === 'move');
      let best = null, bestScore = -1e9;
      for (const m of moves) {
        if (m.cost && p.cash - m.cost < 1500) continue;                 // за шаги платит, только если денег много
        const sc = cellScore(s, p, E.BOARD[m.to]) - m.cost / 400 + rnd() * 0.8;
        if (sc > bestScore) { bestScore = sc; best = m; }
      }
      return { type: 'move', steps: best ? best.steps : 1 };
    }
    case 'act': {
      const acts = E.legalActions(s), has = (t) => acts.find((a) => a.type === t);
      const lazy = rnd() < 0.12; // средний уровень: иногда просто таксует вместо лучшего хода, как живой игрок
      const sell = !lazy && has('sell');
      if (sell) {
        const ok = sell.carIds.filter((id) => { const c = p.cars.find((x) => x.id === id); return c && !broken(c); });
        const pick = ok.length ? ok : (p.cash < 300 ? sell.carIds : []);
        if (pick.length) {
          const ids = sell.perekup ? [pick.sort((a, b) => sell.quotes[b] - sell.quotes[a])[0]] : pick;
          return { type: 'sell', carIds: ids };
        }
      }
      if (!lazy && has('autoservice') && Object.values(E.repairCosts(s, me)).some((v) => v <= p.cash - 300)) return { type: 'autoservice' };
      if (has('rent')) return { type: 'rent' };
      if (has('bank')) return { type: 'bank' };
      if (has('lottery')) return { type: 'lottery' };
      const ins = has('inspection'); if (ins && p.cash - ins.cost >= 1000 && rnd() < 0.6) return { type: 'inspection' };
      if (has('theft')) return { type: 'theft' };
      const buys = acts.filter((a) => a.type === 'buy_start');
      if (!lazy && buys.length && p.cash >= 1000 && p.cars.length < 5) {
        if (buys.length === 1) return { type: 'buy_start' };
        const pref = p.cash > 6000 ? ['premium', 'family', 'bitye', 'vedro'] : ['vedro', 'family', 'bitye', 'premium'];
        const d = pref.find((x) => buys.some((b) => b.deck === x)); if (d) return { type: 'buy_start', deck: d };
      }
      if (has('race_start') && p.cash > 800 && rnd() < 0.5) return { type: 'race_start' };
      const taxis = acts.filter((a) => a.type === 'taxi');
      if (taxis.length) {
        const t = taxis.sort((a, b) => RATE[s.catalog[b.carId].deck] - RATE[s.catalog[a.carId].deck])[0];
        return { type: 'taxi', carId: t.carId };
      }
      return { type: 'pass' };
    }
    case 'buy': {
      const card = s.catalog[s.pending.cardId], acts = E.legalActions(s);
      const direct = acts.find((a) => a.type === 'buy_direct');
      const profit = (price) => card.sell - price - expRepair(card);
      if (direct && profit(direct.price) > 0 && p.cash - direct.price >= reserve(s)) return { type: 'buy_direct' };
      const au = acts.find((a) => a.type === 'auction_start');
      if (au && !au.open && profit(au.min) > 0 && p.cash - au.min >= reserve(s)) return { type: 'auction_start', amount: au.min };
      return { type: 'decline' };
    }
    case 'repair': {
      const costs = E.repairCosts(s, me), ids = [];
      let total = 0;
      for (const [id, v] of Object.entries(costs).sort((a, b) => a[1] - b[1])) if (p.cash - total - v >= 300) { ids.push(id); total += v; }
      return { type: 'repair', carIds: ids };
    }
    case 'race_setup': {
      const foes = s.players.filter((q) => q.id !== me && !q.eliminated && q.cars.length && q.cash >= 400);
      if (foes.length && p.cash >= 1500 && rnd() < 0.35) {
        const q = foes.sort((a, b) => a.cash - b.cash)[0];
        const stake = Math.max(100, Math.floor(Math.min(q.cash / 2, p.cash * 0.1) / 100) * 100);
        if (stake <= p.cash && stake <= Math.floor(q.cash / 2)) return { type: 'race_challenge', target: q.id, stake };
      }
      return { type: 'race_open' };
    }
    case 'race_roll': return { type: 'race_roll' };
    case 'race_reroll': return { type: (s.race.rolls[me] || 0) < 8 ? 'race_reroll' : 'race_keep' };
    case 'crash_roll': return { type: 'crash_roll' };
    case 'lot_sell': {
      const c = p.cars.filter(broken).map((x) => ({ x, v: E.sellPrice(s, x, p) })).filter((o) => o.v != null).sort((a, b) => b.v - a.v)[0];
      return c ? { type: 'lot_sell', carId: c.x.id } : { type: 'lot_skip' };
    }
    case 'lot_insure': return { type: p.cash > 2500 ? 'lot_insure' : 'lot_skip' };
    case 'lot_swap': case 'evac': return { type: 'lot_skip' };
    case 'swap_offer': return { type: 'swap_decline' };
    case 'theft_pick': {
      const best = [...s.theft.options].sort((a, b) => s.catalog[b].sell - s.catalog[a].sell)[0];
      return { type: 'theft_pick', carId: best };
    }
    default: return null; // остальное закроет таймер по умолчанию
  }
}
