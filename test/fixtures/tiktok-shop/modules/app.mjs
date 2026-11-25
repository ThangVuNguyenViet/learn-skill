export async function run(ctx) {
  const existingKey = document.querySelector('[data-testid="app-key"]');
  if (existingKey && (existingKey.textContent ?? '').trim()) {
    return { alreadyCreated: true, enabledScopes: [] };
  }

  const setInputValue = (input, value) => {
    if (!input) return false;
    input.value = value;
    if (typeof input.dispatchEvent === 'function' && typeof Event === 'function') {
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }
    return true;
  };

  const findInput = (selectors, hints) => {
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el) return el;
    }
    const inputs = Array.from(document.querySelectorAll('input'));
    return inputs.find((el) => {
      const text = [el.getAttribute?.('placeholder'), el.getAttribute?.('aria-label'), el.getAttribute?.('name')]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return hints.some((h) => text.includes(h));
    }) ?? null;
  };

  const appNameInput = findInput(['input[name="appName"]', 'input[data-testid="app-name"]'], ['app name', 'default name']);
  const redirectInput = findInput(['input[name="redirectUrl"]', 'input[data-testid="redirect-url"]'], ['redirect url']);
  const enableApiToggle = document.querySelector('input[name="enableApi"], [data-testid="enable-api"]');
  const scopeSearchInput = findInput(['input[name="scopeSearch"]', 'input[data-testid="scope-search"]'], ['search', 'scope']);

  const appNameFilled = setInputValue(appNameInput, 'CAREHUB');
  const redirectUrl = ctx.values?.['tiktok-redirect-url'] ?? '';
  const redirectFilled = redirectUrl ? setInputValue(redirectInput, redirectUrl) : false;

  if (enableApiToggle && !enableApiToggle.checked && typeof enableApiToggle.click === 'function') {
    enableApiToggle.click();
  }

  const requiredScopes = [
    'Product Basic',
    'Order Information',
    'Shop Authorized Information',
    'Promotion Information',
    'Fulfillment',
    'Logistics',
    'Return and Refund',
  ];

  const enabledScopes = [];
  const scopeNodes = Array.from(document.querySelectorAll('label, [data-scope], [role="checkbox"]'));
  for (const scope of requiredScopes) {
    if (scopeSearchInput) {
      setInputValue(scopeSearchInput, scope);
    }
    const node = scopeNodes.find((el) => (el.textContent ?? '').toLowerCase().includes(scope.toLowerCase()));
    if (node) {
      const box = node.querySelector?.('input[type="checkbox"]') ?? node;
      if (!box.checked && typeof box.click === 'function') {
        box.click();
      }
      enabledScopes.push(scope);
    }
  }

  if (!appNameFilled && !redirectFilled && enabledScopes.length === 0) {
    throw new Error('Expected Create app or Manage API screen in TikTok Partner Center');
  }

  return {
    appName: 'CAREHUB',
    redirectFilled,
    enabledScopes,
  };
}
