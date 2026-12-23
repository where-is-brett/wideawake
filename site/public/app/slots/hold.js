// @ts-check
// The hold page slot: starts the held answers once answering is on, and draws the strip.
import { answersOn } from '../model.js';
import { answerPhase, answeredNow, moreToUndo, needsYou, startHold, stripNode, unsettledAway, useAdvanceGuard, useStripUndoMove } from '../answer.js';
import { placeStrip } from '../view-held.js';
import { afterAdvanceLeft } from '../view-item.js';
import { stripUndoMove, useAnswerPhase, useAnsweredNow, useNeedsYou } from '../view-run.js';

useAnsweredNow(answeredNow, unsettledAway);
useAnswerPhase(answerPhase);
useNeedsYou(needsYou);
useStripUndoMove(stripUndoMove);
useAdvanceGuard(afterAdvanceLeft);

/**
 * The strip while answering is on, else nothing. After the router's draw it moves above the answer buttons,
 * wherever an answer bar is drawn.
 * @param {import('../model.js').State} state
 * @returns {Node | null}
 */
function holdHeader(state) {
  if (!answersOn(state)) return null;
  queueMicrotask(() => {
    try {
      placeStrip(stripNode(), moreToUndo());
    } catch {
      // never throws
    }
  });
  return stripNode();
}

/** @type {import('./types.js').PageSlot} */
export const slot = { beforeDraw: startHold, header: holdHeader };
