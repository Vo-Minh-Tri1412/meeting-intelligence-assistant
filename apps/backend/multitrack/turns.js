import {randomUUID} from 'node:crypto';

export function privileged(state, participant) {
  return participant === state.owner || state.moderators?.includes(participant) === true;
}

export function requestTurn(state, participant, socketId) {
  if (state.phase !== 'OPEN') throw Error('Meeting is closed');
  state.turns ??= [];
  const existing = state.turns.find(t => t.socketId === socketId && !t.endedAt);
  if (existing) return existing;
  const turn = {turn_id:randomUUID(), participant_id:participant, socketId, requestedAt:Date.now()};
  state.turns.push(turn);
  return turn;
}

export function approveTurn(state, actor, turnId, capacity) {
  if (!privileged(state, actor)) throw Error('Moderator required');
  const turn = state.turns?.find(t => t.turn_id === turnId);
  if (state.phase !== 'OPEN' || !turn || turn.endedAt) throw Error('Inactive request');
  if (turn.approvedAt) return turn;
  if (state.turns.filter(t => t.approvedAt && !t.endedAt).length >= capacity) throw Error('Microphone capacity reached');
  Object.assign(turn,{approvedAt:Date.now(), approvedBy:actor});
  return turn;
}

export function requireGrant(state, participant, socketId, turnId) {
  const turn = state.turns?.find(t => t.turn_id === turnId);
  if (!turn || !turn.approvedAt || turn.endedAt || turn.socketId !== socketId || turn.participant_id !== participant) {
    throw Error('A current speaking grant for this session is required');
  }
  return turn;
}

export function endTurn(state, turnId, actor, socketId, reason) {
  const turn = state.turns?.find(t => t.turn_id === turnId);
  if (!turn || !(privileged(state, actor) || (turn.socketId === socketId && turn.participant_id === actor))) throw Error('Turn access denied');
  if (!turn.endedAt) Object.assign(turn,{endedAt:Date.now(),endedBy:actor,reason});
  return turn;
}

/**
 * Open-mic flow (call UI): turning the mic on asks for a grant that is given automatically while a
 * microphone slot is free; otherwise the request waits and is promoted when a slot frees up.
 * Turning the mic off ends the turn (FINISHED / FLUSHED), which frees the slot again.
 */
export const activeGrants = state => (state.turns || []).filter(t => t.approvedAt && !t.endedAt).length;

export function openMic(state, participant, socketId, capacity, serverFree = true) {
  const turn = requestTurn(state, participant, socketId);
  turn.auto = true;
  if (!turn.approvedAt && serverFree && activeGrants(state) < capacity) {
    Object.assign(turn, {approvedAt: Date.now(), approvedBy: 'AUTO'});
  }
  return turn;
}

/** Grant waiting open-mic requests (oldest first) while slots are free. Returns the promoted turns. */
export function promoteWaiting(state, capacity, serverFree = () => true) {
  if (state.phase !== 'OPEN') return [];
  const promoted = [];
  for (const turn of (state.turns || []).filter(t => t.auto && !t.approvedAt && !t.endedAt)
    .sort((a, b) => a.requestedAt - b.requestedAt)) {
    if (activeGrants(state) >= capacity || !serverFree()) break;
    Object.assign(turn, {approvedAt: Date.now(), approvedBy: 'AUTO'});
    promoted.push(turn);
  }
  return promoted;
}
