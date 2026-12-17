import test from 'node:test';
import assert from 'node:assert/strict';
import * as J from './joker.js';

const seeded = (seed = 1) => () => {
  seed = (seed * 16807) % 2147483647;
  return seed / 2147483647;
};
const four = () => [0, 1, 2, 3].map((i) => ({ id: `p${i}`, name: `P${i}` }));
const c = (id) => (id[0] === 'J' ? { id, joker: true } : { id, suit: id[0], rank: Number(id.slice(1)) });
const e = (seat, id, mode, suit) => ({ seat, card: c(id), ...(mode ? { mode } : {}), ...(suit ? { suit } : {}) });

test('deck: 36 cards, two Jokers, no black sixes', () => {
  const d = J.createDeck();
  assert.equal(d.length, 36);
  assert.equal(new Set(d.map((x) => x.id)).size, 36);
  assert.equal(d.filter((x) => x.joker).length, 2);
  assert.ok(!d.some((x) => x.id === 'S6' || x.id === 'C6'));
  assert.ok(d.some((x) => x.id === 'H6') && d.some((x) => x.id === 'D6'));
});

test('schedules: standard has 24 deals, nines has 16', () => {
  const s = J.schedule('standard');
  assert.deepEqual(s.deals, [1, 2, 3, 4, 5, 6, 7, 8, 9, 9, 9, 9, 8, 7, 6, 5, 4, 3, 2, 1, 9, 9, 9, 9]);
  assert.deepEqual(s.sets, [8, 4, 8, 4]);
  const n = J.schedule('nines');
  assert.equal(n.deals.length, 16);
  assert.ok(n.deals.every((x) => x === 9));
});

test('scoring', () => {
  assert.equal(J.scoreDeal(0, 0, 5, 200), 50);
  assert.equal(J.scoreDeal(2, 2, 5, 200), 150);
  assert.equal(J.scoreDeal(9, 9, 9, 200), 900);
  assert.equal(J.scoreDeal(1, 1, 1, 200), 100);
  assert.equal(J.scoreDeal(3, 0, 5, 500), -500); // khishti
  assert.equal(J.scoreDeal(2, 4, 5, 200), 40); // took too many
  assert.equal(J.scoreDeal(3, 1, 5, 200), 10); // took too few
  assert.equal(J.scoreDeal(0, 2, 5, 200), 20);
});

test('first deal of standard: 1 card each and a trump card turned', () => {
  const g = J.createGame(four(), { rng: seeded(3) });
  assert.ok(g.players.every((p) => p.hand.length === 1));
  assert.equal(g.phase, 'bid');
  assert.ok(g.trumpCard);
});

test('nines: trump is picked first, seeing only 3 cards', () => {
  const g = J.createGame(four(), { mode: 'nines', rng: seeded(3) });
  assert.equal(g.phase, 'trump');
  const chooser = g.players[g.turn].id;
  assert.equal(J.viewFor(g, chooser).hand.length, 3);
  assert.throws(() => J.placeBid(g, chooser, 1), J.JokerError);
  J.chooseTrump(g, chooser, 'H');
  assert.equal(g.trump, 'H');
  assert.equal(g.phase, 'bid');
  assert.equal(J.viewFor(g, chooser).hand.length, 9);
});

test('the dealer cannot make the bids add up to the number of cards', () => {
  const g = J.createGame(four(), { mode: 'nines', rng: seeded(5) });
  J.chooseTrump(g, g.players[g.turn].id, null);
  for (let k = 0; k < 3; k++) J.placeBid(g, g.players[g.turn].id, 2);
  assert.equal(g.turn, g.dealer);
  assert.equal(J.forbiddenBid(g), 3);
  assert.throws(() => J.placeBid(g, g.players[g.dealer].id, 3), /can't bid 3/);
  J.placeBid(g, g.players[g.dealer].id, 4);
  assert.equal(g.phase, 'play');
  assert.equal(g.turn, (g.dealer + 1) % 4);
});

test('follow suit, else trump, else anything; Jokers always allowed', () => {
  const g = { trump: 'H', trick: [e(0, 'S10')] };
  const hand = ['S7', 'H9', 'D8', 'J1'].map(c);
  assert.deepEqual(J.legalCards(g, hand).sort(), ['J1', 'S7']);
  assert.deepEqual(J.legalCards(g, ['H9', 'D8', 'J2'].map(c)).sort(), ['H9', 'J2']);
  assert.deepEqual(J.legalCards(g, ['C9', 'D8'].map(c)).sort(), ['C9', 'D8']);
});

test('a Joker led high makes you play your highest card of the called suit', () => {
  const g = { trump: 'H', trick: [e(0, 'J1', 'high', 'S')] };
  assert.deepEqual(J.legalCards(g, ['S7', 'S12', 'S9', 'J2', 'D8'].map(c)).sort(), ['J2', 'S12']);
});

test('trick winners', () => {
  // highest of the led suit
  assert.equal(J.trickWinner([e(0, 'S10'), e(1, 'S14'), e(2, 'D14'), e(3, 'S6')], 'H'), 1);
  // a trump beats the led suit; highest trump wins
  assert.equal(J.trickWinner([e(0, 'S10'), e(1, 'H7'), e(2, 'H9'), e(3, 'S14')], 'H'), 2);
  // a Joker played high on someone's lead beats trumps
  assert.equal(J.trickWinner([e(0, 'S10'), e(1, 'J1', 'high'), e(2, 'H9'), e(3, 'S14')], 'H'), 1);
  // the later of two high Jokers wins
  assert.equal(J.trickWinner([e(0, 'S10'), e(1, 'J1', 'high'), e(2, 'J2', 'high'), e(3, 'S14')], 'H'), 2);
  // a Joker played low gives the trick away
  assert.equal(J.trickWinner([e(0, 'S10'), e(1, 'J1', 'low'), e(2, 'S7'), e(3, 'D14')], 'H'), 0);
  // a Joker led high wins…
  assert.equal(J.trickWinner([e(0, 'J1', 'high', 'S'), e(1, 'S14'), e(2, 'S7'), e(3, 'D14')], 'H'), 0);
  // …unless the called suit isn't trump and someone trumps it
  assert.equal(J.trickWinner([e(0, 'J1', 'high', 'S'), e(1, 'S14'), e(2, 'H7'), e(3, 'D14')], 'H'), 2);
  // a Joker led low is the lowest of the called suit
  assert.equal(J.trickWinner([e(0, 'J1', 'low', 'S'), e(1, 'S7'), e(2, 'S9'), e(3, 'D14')], 'H'), 2);
  // led low and nobody follows or trumps: the Joker keeps it
  assert.equal(J.trickWinner([e(0, 'J1', 'low', 'S'), e(1, 'D7'), e(2, 'C9'), e(3, 'D14')], 'H'), 0);
  // no trump at all
  assert.equal(J.trickWinner([e(0, 'D8'), e(1, 'H14'), e(2, 'D9'), e(3, 'D7')], null), 2);
});

test('a Joker needs a choice, and a suit when leading', () => {
  const g = J.createGame(four(), { mode: 'nines', rng: seeded(11) });
  J.chooseTrump(g, g.players[g.turn].id, 'D');
  for (let k = 0; k < 3; k++) J.placeBid(g, g.players[g.turn].id, 1);
  J.placeBid(g, g.players[g.turn].id, 0);
  const p = g.players[g.turn];
  p.hand[0] = c('J1');
  assert.throws(() => J.playCard(g, p.id, 'J1'), /takes or gives/);
  assert.throws(() => J.playCard(g, p.id, 'J1', { mode: 'high' }), /Name a suit/);
  J.playCard(g, p.id, 'J1', { mode: 'high', suit: 'C' });
  assert.equal(g.trick[0].suit, 'C');
});

// plays a whole game with everyone making legal moves, bidding 0 and following the rules
function playOut(mode, khishti, seed) {
  const rng = seeded(seed);
  const g = J.createGame(four(), { mode, khishti, rng });
  let guard = 0;
  while (g.status === 'playing' && guard++ < 5000) {
    const p = g.players[g.turn];
    if (g.phase === 'trump') J.chooseTrump(g, p.id, J.SUITS[Math.floor(rng() * 4)]);
    else if (g.phase === 'bid') {
      const n = J.cardsThisDeal(g);
      let b = Math.floor(rng() * (n + 1));
      if (b === J.forbiddenBid(g)) b = b === 0 ? 1 : b - 1;
      J.placeBid(g, p.id, b);
    } else {
      const legal = J.legalCards(g, p.hand);
      const id = legal[Math.floor(rng() * legal.length)];
      J.playCard(g, p.id, id, { mode: rng() < 0.5 ? 'high' : 'low', suit: J.SUITS[Math.floor(rng() * 4)] });
    }
  }
  return g;
}

test('a whole standard game plays through to the end', () => {
  const g = playOut('standard', 200, 21);
  assert.equal(g.status, 'finished');
  assert.equal(g.sheet.length, 24);
  assert.equal(g.bonus.length, 4);
  for (const r of g.sheet) assert.equal(r.took.reduce((a, b) => a + b, 0), r.cards);
  for (const r of g.sheet) assert.notEqual(r.bids.reduce((a, b) => a + b, 0), r.cards);
  assert.ok(g.winners.length >= 1);
});

test('a whole nines game plays through, with the chosen khishti', () => {
  const g = playOut('nines', 500, 8);
  assert.equal(g.status, 'finished');
  assert.equal(g.sheet.length, 16);
  for (const r of g.sheet) r.pts.forEach((v, i) => {
    if (r.bids[i] > 0 && r.took[i] === 0) assert.equal(v, -500);
  });
});

test('bonus: making every bid in a set doubles your best deal of that set', () => {
  const g = J.createGame(four(), { mode: 'nines', rng: seeded(2) });
  g.sheet = [
    { cards: 9, bids: [2, 0, 3, 1], took: [2, 1, 3, 3], pts: [150, 10, 200, 30] },
    { cards: 9, bids: [4, 1, 1, 1], took: [4, 1, 2, 2], pts: [250, 100, 20, 20] },
    { cards: 9, bids: [1, 1, 3, 1], took: [1, 1, 3, 4], pts: [100, 100, 200, 40] },
  ];
  g.dealNo = 3;
  g.phase = 'play';
  // finish the 4th deal by hand: everyone has one card left, and seat 0 bid 1 and takes it
  g.bids = [1, 0, 0, 1];
  g.took = [0, 0, 0, 0];
  g.trump = 'H';
  g.players.forEach((p, i) => (p.hand = [c(['H14', 'S7', 'D7', 'C7'][i])]));
  g.trick = [];
  g.turn = 0;
  g.players.forEach((p) => J.playCard(g, p.id, p.hand[0].id));
  // only seat 0 made all four bids, so its best deal (250) counts again
  assert.deepEqual(g.bonus[0], [250, 0, 0, 0]);
});
