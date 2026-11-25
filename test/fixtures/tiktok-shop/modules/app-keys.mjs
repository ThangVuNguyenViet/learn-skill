export async function run() {
  const readField = (selectors, labelHints) => {
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      const val = (el?.value ?? el?.textContent ?? '').trim();
      if (val && !val.includes('***')) return val;
    }
    const rows = Array.from(document.querySelectorAll('tr, dl > div, [data-field], .field-row'));
    for (const row of rows) {
      const text = (row.textContent ?? '').toLowerCase();
      if (labelHints.some((h) => text.includes(h))) {
        const valEl = row.querySelector?.('code, input, dd, span:last-child');
        const val = (valEl?.value ?? valEl?.textContent ?? '').trim();
        if (val && !val.includes('***')) return val;
      }
    }
    return '';
  };

  const appId = readField(['[data-testid="app-key"]', 'input[name="appKey"]'], ['app key']);
  const secret = readField(['[data-testid="app-secret"]', 'input[name="appSecret"]'], ['app secret']);
  let serviceId = readField(['[data-testid="service-id"]', 'input[name="serviceId"]'], ['service id']);

  if (!serviceId) {
    const authLink = document.querySelector('a[href*="service_id="]');
    const href = authLink?.getAttribute?.('href') ?? '';
    const match = /[?&]service_id=(\d+)/.exec(href);
    if (match?.[1]) {
      serviceId = match[1];
    }
  }

  if (!appId || !secret || !serviceId) {
    throw new Error('App key, App secret, or Service ID is not visible yet. Reveal App secret on the App & Service page.');
  }

  return { appId, secret, serviceId };
}
