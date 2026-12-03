/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Research rooms are read-only while no researcher is in them (roomLock.js).
 * Pure unit tests: in-memory presence, fake timers, a fake io that records emits.
 */
const presence = require('../../src/socket/presence.js');
const roomLock = require('../../src/socket/roomLock.js');

const CODE = 'LOCK01';
const research = { room_code: CODE, purpose: 'research' };
const open = { room_code: CODE, purpose: 'open_play' };

function fakeIo() {
  const sent = [];
  return { sent, to: () => ({ emit: (event, data) => sent.push({ event, data }) }) };
}
const researcher = { id: 1, username: 'r', isResearcher: true };
const player = { id: 2, username: 'p', isResearcher: false };

beforeEach(() => {
  vi.useFakeTimers();
  presence._resetForTests();
  roomLock._resetForTests();
});
afterEach(() => vi.useRealTimers());

describe('roomLock', () => {
  it('a research room with no researcher is read-only; an open room never is', () => {
    presence.addSocket(CODE, 's2', player);
    expect(roomLock.isReadOnly(research)).toBe(true);
    expect(roomLock.isReadOnly(open)).toBe(false);
    presence.addSocket(CODE, 's1', researcher);
    expect(roomLock.isReadOnly(research)).toBe(false);
  });

  it('leaving on purpose: warned at once, read-only after the countdown', () => {
    const io = fakeIo();
    presence.addSocket(CODE, 's1', researcher);
    presence.removeSocket(CODE, 's1', 1);
    roomLock.researcherLeft(io, CODE, true);
    expect(io.sent[0].event).toBe('room-lock-pending');
    expect(roomLock.isReadOnly(research)).toBe(false);
    vi.advanceTimersByTime(roomLock.COUNTDOWN_MS);
    expect(io.sent.at(-1).event).toBe('room-locked');
    expect(roomLock.isReadOnly(research)).toBe(true);
  });

  it('lost connection: silent grace, then the countdown', () => {
    const io = fakeIo();
    roomLock.researcherLeft(io, CODE, false);
    expect(io.sent).toHaveLength(0);
    expect(roomLock.isReadOnly(research)).toBe(false);
    vi.advanceTimersByTime(roomLock.GRACE_MS);
    expect(io.sent[0].event).toBe('room-lock-pending');
    vi.advanceTimersByTime(roomLock.COUNTDOWN_MS);
    expect(roomLock.isReadOnly(research)).toBe(true);
  });

  it('a researcher coming back cancels the countdown and reopens the room', () => {
    const io = fakeIo();
    roomLock.researcherLeft(io, CODE, true);
    presence.addSocket(CODE, 's1', researcher);
    roomLock.researcherJoined(io, CODE);
    vi.advanceTimersByTime(roomLock.COUNTDOWN_MS * 2);
    expect(io.sent.map((e) => e.event)).toEqual(['room-lock-pending', 'room-writable']);
    expect(roomLock.isReadOnly(research)).toBe(false);
  });

  it('another researcher still present: leaving changes nothing', () => {
    const io = fakeIo();
    presence.addSocket(CODE, 's3', { id: 3, username: 'r2', isResearcher: true });
    roomLock.researcherLeft(io, CODE, true);
    expect(io.sent).toHaveLength(0);
    expect(roomLock.isReadOnly(research)).toBe(false);
  });
});
