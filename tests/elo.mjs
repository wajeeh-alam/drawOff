import assert from 'node:assert/strict';
import { expectedScore, nextRating, pickRoom, rateMatch, MIN_RATING } from '../server/elo.ts';

const fresh = { rating: 1000, games: 0 };
assert.equal(expectedScore(1000, 1000), 0.5);
assert.ok(Math.abs(expectedScore(1400, 1000) - 10 / 11) < 1e-9, '400 points is 10:1 odds');
assert.deepEqual(rateMatch(fresh, fresh, 'left'), { left: 1020, right: 980 });
assert.deepEqual(rateMatch(fresh, fresh, 'right'), { left: 980, right: 1020 });
assert.deepEqual(rateMatch(fresh, fresh, 'tie'), { left: 1000, right: 1000 });

const strong = { rating: 1400, games: 50 };
const weak = { rating: 1000, games: 50 };
const favourite = rateMatch(strong, weak, 'left').left - 1400;
const upset = rateMatch(strong, weak, 'right').right - 1000;
assert.ok(upset > favourite * 5, 'an upset pays far more than an expected win');
assert.ok(rateMatch(strong, weak, 'tie').left < 1400, 'a tie costs the favourite');
assert.equal(nextRating({ rating: 1000, games: 10 }, 1000, 1), 1012, 'settled players move slower');
assert.equal(nextRating({ rating: MIN_RATING, games: 0 }, MIN_RATING, 0), MIN_RATING, 'rating floor holds');

const rooms = [{ id: 'far', size: 7, rating: 1000 }, { id: 'near', size: 2, rating: 1450 }, { id: 'near-full', size: 4, rating: 1300 }];
assert.equal(pickRoom(rooms, 1400), 'near-full', 'closest group first, then the fullest room');
assert.equal(pickRoom(rooms, 1000), 'far');
assert.equal(pickRoom([rooms[0]], 1900), 'far', 'never wait alone when a room is open');
assert.equal(pickRoom([], 1000), null);
console.log('PASS: Elo expectations, placement speed, upsets, ties, floor, and rating-based matchmaking');
