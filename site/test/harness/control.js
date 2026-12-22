const log = /** @type {HTMLElement} */ (document.getElementById('log'));
const itemInput = /** @type {HTMLInputElement} */ (document.getElementById('item'));

/** @param {string} action @param {string | number} status @param {string} text */
function show(action, status, text) {
  const row = document.createElement('div');
  const head = document.createElement('strong');
  head.textContent = `${action} -> ${status}`;
  const body = document.createElement('pre');
  body.textContent = text;
  row.append(head, body);
  log.prepend(row);
}

/** @param {HTMLElement} button */
async function run(button) {
  const action = button.dataset.action ?? '';
  const value = itemInput.value.trim();
  let body = {};
  if (button.dataset.takes === 'item') {
    body = action === 'landed' ? { ids: value.split(',').map((/** @type {string} */ s) => s.trim()).filter(Boolean) } : { item: value };
  }
  try {
    const res = await fetch(`/__harness/mac/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    show(action, res.status, await res.text());
  } catch (e) {
    show(action, 'failed', String(e));
  }
}

for (const button of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('button[data-action]'))) {
  button.addEventListener('click', () => run(button));
}
