// @ts-check
// The hold page slot: starts the held answers once answering is on, and draws the strip.
import { answerPhase, answeredNow, followsAnswers, needsYou, nowPhase, restrip, sendNow, startHold, stripNode, unsettledAway, useAdvanceGuard, useStripUndoMove } from '../answer.js';
import { useSendAgain } from '../send-again.js';
import { afterAdvanceLeft } from '../view-item.js';
import { stripUndoMove, useAnswerPhase, useAnsweredNow, useNeedsYou } from '../view-run.js';

useAnsweredNow(answeredNow, unsettledAway);
useAnswerPhase(answerPhase);
useNeedsYou(needsYou);
useStripUndoMove(stripUndoMove);
useAdvanceGuard(afterAdvanceLeft);
useSendAgain({ phase: nowPhase, send: sendNow });

/**
 * The strip while answering is on or an answer can still be taken back, else nothing. After the router's draw it moves
 * above the answer buttons, wherever an answer bar is drawn.
 * @param {import('../model.js').State} _state
 * @returns {Node | null}
 */
function holdHeader(_state) {
  queueMicrotask(restrip);
  return followsAnswers() ? stripNode() : null;
}

/** @type {import('./types.js').PageSlot} */
export const slot = { beforeDraw: startHold, header: holdHeader };
