// Test helper only: how the base's own panel offers the first decision. It stands apart from look-theme.ts, which is read
// as a theme and so names none of the base's data names.

/** Whether the panel in `root` shows the decision with a way to answer it, or the link that opens it. */
export function panelOffers(root: Element, first: { id: string; question: string; href: string }): boolean {
  const ways = [first.href, '#/item/' + encodeURIComponent(first.id)];
  const answerable = (el: Element) =>
    [...el.querySelectorAll('button[data-key]')].some((b) => b.closest('[hidden], [inert]') === null) ||
    [...el.querySelectorAll('a')].some((a) => ways.includes(a.getAttribute('href') ?? '') && a.closest('[hidden], [inert]') === null);
  return [...root.querySelectorAll('[data-item]')].some(
    (el) => el.getAttribute('data-item') === first.id && el.textContent!.includes(first.question) && answerable(el),
  );
}
