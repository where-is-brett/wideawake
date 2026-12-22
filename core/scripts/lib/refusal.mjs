// The refusal: the one error class the landing treats as a plain "no". A leaf module, so any module
// can throw it without importing the landing's machinery.
export class Refusal extends Error {}
export const refuse = (why) => {
  throw new Refusal(`refused: ${why}`);
};
