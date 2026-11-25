export async function run(ctx) {
  const setInputValue = (input, value) => {
    if (!input) return false;
    input.value = value;
    if (typeof input.dispatchEvent === 'function' && typeof Event === 'function') {
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }
    return true;
  };

  const findInput = (selectors, labelHints) => {
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el) return el;
    }
    const inputs = Array.from(document.querySelectorAll('input'));
    return inputs.find((el) => {
      const hint = [el.getAttribute?.('placeholder'), el.getAttribute?.('aria-label'), el.getAttribute?.('name')]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return labelHints.some((h) => hint.includes(h));
    }) ?? null;
  };

  const roleInput = findInput(['input[name="roleName"]', 'input[data-testid="role-name"]'], ['role name', 'tên vai trò']);
  const emailInput = findInput(
    ['input[name="memberEmail"]', 'input[data-testid="member-email"]', 'input[type="email"]'],
    ['email', 'member'],
  );

  const requiredPermissions = ['App & Service', 'Development Kits', 'Seller (shop) Management'];
  const checkedPermissions = [];
  const labelNodes = Array.from(document.querySelectorAll('label, [role="checkbox"], [data-permission]'));
  for (const perm of requiredPermissions) {
    const node = labelNodes.find((el) => (el.textContent ?? '').toLowerCase().includes(perm.toLowerCase()));
    if (node) {
      const box = node.querySelector?.('input[type="checkbox"]') ?? node;
      if (!box.checked && typeof box.click === 'function') {
        box.click();
      }
      checkedPermissions.push(perm);
    }
  }

  const roleFilled = setInputValue(roleInput, 'CAREHUB');
  const carehubEmail = ctx.values?.['carehub-email'] ?? '';
  const emailFilled = carehubEmail ? setInputValue(emailInput, carehubEmail) : false;

  if (!roleFilled && !emailFilled && checkedPermissions.length === 0) {
    throw new Error('Expected Team members page in TikTok Partner Center');
  }

  return {
    roleName: 'CAREHUB',
    invitedEmail: emailFilled ? carehubEmail : null,
    checkedPermissions,
  };
}
