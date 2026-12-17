// Joker: the Georgian trick-taking game for exactly 4 players.
// 36 cards: 6 to Ace in four suits, with the 6 of spades and 6 of clubs swapped for two Jokers.
// Pure rules, no networking: server/jokerRooms.js drives it, server/joker.test.js checks it.

export class JokerError extends Error {}

export const SUITS = ['S', 'H', 'D', 'C']; // spades, hearts, diamonds, clubs
export const MODES = ['standard', 'nines'];
export const KHISHTI = [100, 200, 300, 400, 500, 1000]; // what the host can pick; scored as a minus
const SEATS = 4;

export function createDeck() {
  const deck = [];
  for (const suit of SUITS) {
    for (let rank = 6; rank <= 14; rank++) {
      if (rank === 6 && (suit === 'S' || suit === 'C')) continue;
      deck.push({ id: suit + rank, suit, rank });
    }
  }
  deck.push({ id: 'J1', joker: true }, { id: 'J2', joker: true });
  return deck;
}

// How many cards each deal has, and which deals make up each of the four sets
export function schedule(mode) {
  const nines = [9, 9, 9, 9];
  if (mode === 'nines') return { deals: [...nines, ...nines, ...nines, ...nines], sets: [4, 4, 4, 4] };
  const up = [1, 2, 3, 4, 5, 6, 7, 8];
  return { deals: [...up, ...nines, ...[...up].reverse(), ...nines], sets: [8, 4, 8, 4] };
}

function shuffle(a, rng) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// The score for one deal
export function scoreDeal(bid, took, cards, khishti) {
  if (took === bid) {
    if (bid === 0) return 50;
    if (bid === cards) return 100 * cards; // bid every card and took them all
    return 50 * bid + 50;
  }
  if (bid > 0 && took === 0) return -khishti;
  return 10 * took;
}

export function createGame(players, { mode = 'standard', khishti = 200, rng = Math.random } = {}) {
  if (players.length !== SEATS) throw new JokerError('Joker needs exactly 4 players');
  if (!MODES.includes(mode)) throw new JokerError('Unknown game type');
  if (!KHISHTI.includes(khishti)) throw new JokerError('Unknown khishti value');
  const { deals, sets } = schedule(mode);
  const g = {
    players: players.map(({ id, name }) => ({ id, name, hand: [] })),
    mode,
    khishti,
    deals,
    sets,
    rng,
    dealNo: 0,
    dealer: Math.floor(rng() * SEATS),
    sheet: [], // one row per finished deal: { cards, bids, took, pts }
    bonus: [], // per finished set: points added for players who made every bid in it
    status: 'playing',
  };
  startDeal(g);
  return g;
}

const seatOf = (g, pid) => {
  const i = g.players.findIndex((p) => p.id === pid);
  if (i < 0) throw new JokerError('You are not in this game');
  return i;
};
const next = (i) => (i + 1) % SEATS;
export const cardsThisDeal = (g) => g.deals[g.dealNo];
export const setOf = (g, dealNo) => {
  let end = 0;
  for (let s = 0; s < g.sets.length; s++) {
    end += g.sets[s];
    if (dealNo < end) return s;
  }
  return g.sets.length - 1;
};

function startDeal(g) {
  const n = cardsThisDeal(g);
  const deck = shuffle(createDeck(), g.rng);
  g.players.forEach((p, i) => (p.hand = deck.slice(i * n, i * n + n)));
  g.bids = [null, null, null, null];
  g.took = [0, 0, 0, 0];
  g.trick = [];
  g.trumpCard = null; // lastTrick stays, so everyone still sees the final trick of the deal before
  g.trump = null;
  if (n === 9) {
    // all 36 cards are dealt; the player after the dealer picks trump having seen only their first 3
    g.phase = 'trump';
    g.turn = next(g.dealer);
  } else {
    g.trumpCard = deck[SEATS * n];
    g.trump = g.trumpCard.joker ? null : g.trumpCard.suit;
    g.phase = 'bid';
    g.turn = next(g.dealer);
  }
}

export function chooseTrump(g, pid, suit) {
  const i = seatOf(g, pid);
  if (g.status !== 'playing' || g.phase !== 'trump') throw new JokerError('Not the time to pick trump');
  if (i !== g.turn) throw new JokerError('Another player picks trump');
  if (suit !== null && !SUITS.includes(suit)) throw new JokerError('Pick a suit or no trump');
  g.trump = suit;
  g.phase = 'bid';
  g.turn = next(g.dealer);
}

// The one bid the dealer may not make, so the bids never add up to the number of cards; null when none is ruled out
export function forbiddenBid(g) {
  if (g.phase !== 'bid' || g.turn !== g.dealer) return null;
  const n = cardsThisDeal(g);
  const sum = g.bids.reduce((a, b) => a + (b || 0), 0);
  const k = n - sum;
  return k >= 0 && k <= n ? k : null;
}

export function placeBid(g, pid, bid) {
  const i = seatOf(g, pid);
  if (g.status !== 'playing' || g.phase !== 'bid') throw new JokerError('Not the time to bid');
  if (i !== g.turn) throw new JokerError('Not your turn to bid');
  const n = cardsThisDeal(g);
  if (!Number.isInteger(bid) || bid < 0 || bid > n) throw new JokerError(`Bid from 0 to ${n}`);
  if (bid === forbiddenBid(g)) throw new JokerError(`The dealer can't bid ${bid}: the bids would add up to ${n}`);
  g.bids[i] = bid;
  if (i === g.dealer) {
    g.phase = 'play';
    g.turn = next(g.dealer);
  } else {
    g.turn = next(i);
  }
}

// The suit everyone has to follow in the current trick
const ledSuit = (trick) => (trick.length ? (trick[0].card.joker ? trick[0].suit : trick[0].card.suit) : null);

// Which cards of this hand may be played now
export function legalCards(g, hand) {
  const trick = g.trick;
  if (!trick.length) return hand.map((c) => c.id);
  const suit = ledSuit(trick);
  const jokers = hand.filter((c) => c.joker);
  const plain = hand.filter((c) => !c.joker);
  const follow = plain.filter((c) => c.suit === suit);
  if (follow.length) {
    // a Joker led "high" makes everyone play their highest card of the called suit
    if (trick[0].card.joker && trick[0].mode === 'high') {
      const top = follow.reduce((a, b) => (b.rank > a.rank ? b : a));
      return [top.id, ...jokers.map((c) => c.id)];
    }
    return [...follow, ...jokers].map((c) => c.id);
  }
  const trumps = g.trump ? plain.filter((c) => c.suit === g.trump) : [];
  if (trumps.length) return [...trumps, ...jokers].map((c) => c.id);
  return hand.map((c) => c.id);
}

// Who takes a finished trick: an index into the trick
export function trickWinner(trick, trump) {
  // a Joker played "high" on someone else's lead beats everything; a later one beats an earlier one
  for (let k = trick.length - 1; k >= 1; k--) if (trick[k].card.joker && trick[k].mode === 'high') return k;
  const suit = ledSuit(trick);
  const lead = trick[0];
  const trumps = trick.map((e, k) => [e, k]).filter(([e]) => !e.card.joker && trump && e.card.suit === trump);
  const best = (list) => list.reduce((a, b) => (b[0].card.rank > a[0].card.rank ? b : a))[1];
  if (lead.card.joker && lead.mode === 'high') {
    // the led Joker wins unless the called suit isn't trump and somebody trumped it
    if (trumps.length && suit !== trump) return best(trumps);
    return 0;
  }
  if (trumps.length) {
    // a Joker led "low" in the trump suit still loses to any real trump
    return best(trumps);
  }
  const follow = trick.map((e, k) => [e, k]).filter(([e]) => !e.card.joker && e.card.suit === suit);
  if (follow.length) return best(follow);
  return 0; // only Jokers played low and off-suit cards: the leader keeps it
}

// mode/suit only matter for a Joker: leading it, say 'high' or 'low' and a suit; following, 'high' (take) or 'low' (give away)
export function playCard(g, pid, cardId, { mode, suit } = {}) {
  const i = seatOf(g, pid);
  if (g.status !== 'playing' || g.phase !== 'play') throw new JokerError('Not the time to play');
  if (i !== g.turn) throw new JokerError('Not your turn');
  const p = g.players[i];
  const card = p.hand.find((c) => c.id === cardId);
  if (!card) throw new JokerError("You don't have that card");
  if (!legalCards(g, p.hand).includes(cardId)) throw new JokerError(followHint(g, p.hand));
  const entry = { seat: i, card };
  if (card.joker) {
    if (mode !== 'high' && mode !== 'low') throw new JokerError('Say whether the Joker takes or gives');
    entry.mode = mode;
    if (!g.trick.length) {
      if (!SUITS.includes(suit)) throw new JokerError('Name a suit for the Joker');
      entry.suit = suit;
    }
  }
  p.hand = p.hand.filter((c) => c !== card);
  g.trick.push(entry);
  if (g.trick.length < SEATS) {
    g.turn = next(i);
    return;
  }
  const w = g.trick[trickWinner(g.trick, g.trump)].seat;
  g.took[w]++;
  g.lastTrick = { cards: g.trick, winner: w, dealNo: g.dealNo, n: g.lastTrick && g.lastTrick.dealNo === g.dealNo ? g.lastTrick.n + 1 : 1 };
  g.trick = [];
  g.turn = w;
  if (p.hand.length === 0) endDeal(g);
}

function followHint(g, hand) {
  const suit = ledSuit(g.trick);
  const has = hand.some((c) => !c.joker && c.suit === suit);
  if (has && g.trick[0].card.joker && g.trick[0].mode === 'high') return 'The Joker asked for your highest card of that suit';
  if (has) return 'Follow the suit that was led';
  return 'You have no card of that suit, so play a trump';
}

function endDeal(g) {
  const n = cardsThisDeal(g);
  const pts = g.bids.map((b, i) => scoreDeal(b, g.took[i], n, g.khishti));
  g.sheet.push({ cards: n, bids: [...g.bids], took: [...g.took], pts, trump: g.trump });
  const set = setOf(g, g.dealNo);
  const setEnd = g.sets.slice(0, set + 1).reduce((a, b) => a + b, 0);
  if (g.dealNo + 1 === setEnd) {
    // made every bid in the set: your best deal of the set counts twice
    const rows = g.sheet.slice(setEnd - g.sets[set], setEnd);
    g.bonus[set] = g.players.map((_, i) =>
      rows.every((r) => r.took[i] === r.bids[i]) ? Math.max(...rows.map((r) => r.pts[i])) : 0,
    );
  }
  g.dealNo++;
  g.phase = 'done';
  if (g.dealNo >= g.deals.length) {
    g.status = 'finished';
    const t = totals(g);
    const top = Math.max(...t);
    g.winners = g.players.filter((_, i) => t[i] === top).map((p) => p.id);
    return;
  }
  g.dealer = next(g.dealer);
  startDeal(g);
}

export function totals(g) {
  const t = [0, 0, 0, 0];
  for (const r of g.sheet) r.pts.forEach((v, i) => (t[i] += v));
  for (const b of g.bonus) if (b) b.forEach((v, i) => (t[i] += v));
  return t;
}

// What one player is allowed to see
export function viewFor(g, pid) {
  const me = g.players.findIndex((p) => p.id === pid);
  const mine = me >= 0 ? g.players[me].hand : [];
  // while trump is being picked on a 9-card deal, everyone has only seen their first 3 cards
  const hand = g.phase === 'trump' ? mine.slice(0, 3) : mine;
  return {
    status: g.status,
    mode: g.mode,
    khishti: g.khishti,
    deals: g.deals,
    sets: g.sets,
    dealNo: g.dealNo,
    cards: g.deals[Math.min(g.dealNo, g.deals.length - 1)],
    phase: g.phase,
    dealer: g.dealer,
    turn: g.turn,
    me,
    players: g.players.map((p) => ({ id: p.id, name: p.name, count: p.hand.length })),
    hand: [...hand].sort(handOrder),
    legal: g.status === 'playing' && g.phase === 'play' && g.turn === me ? legalCards(g, mine) : [],
    trump: g.trump,
    trumpCard: g.trumpCard,
    bids: g.bids,
    took: g.took,
    forbidden: g.turn === me ? forbiddenBid(g) : null,
    trick: g.trick,
    lastTrick: g.lastTrick,
    sheet: g.sheet,
    bonus: g.bonus,
    totals: totals(g),
    winners: g.winners || [],
    leftBy: g.leftBy || null,
  };
}

const SUIT_ORDER = { S: 0, H: 1, C: 2, D: 3 }; // black, red, black, red
function handOrder(a, b) {
  if (a.joker || b.joker) return (b.joker ? 1 : 0) - (a.joker ? 1 : 0) || a.id.localeCompare(b.id);
  return SUIT_ORDER[a.suit] - SUIT_ORDER[b.suit] || b.rank - a.rank;
}
