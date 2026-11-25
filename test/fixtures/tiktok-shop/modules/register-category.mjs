export async function run() {
  const host = window.location?.hostname ?? '';
  if (!host.includes('tiktokshop.com')) {
    throw new Error('Expected TikTok Shop Partner Center tab');
  }

  const clickMatching = (labels) => {
    const candidates = Array.from(document.querySelectorAll('button, [role="option"], [role="radio"], label, li'));
    for (const target of labels) {
      const match = candidates.find((el) => (el.textContent ?? '').toLowerCase().includes(target.toLowerCase()));
      if (match && typeof match.click === 'function') {
        match.click();
        return true;
      }
    }
    return false;
  };

  const selectedSeller = clickMatching(['For TikTok Shop Seller', 'Start Business']);
  const selectedRegion = clickMatching(['Vietnam']);
  const selectedCategory = clickMatching(['Seller inhouse developer', 'TikTok Shop Seller']);

  const bodyText = (document.body?.textContent ?? '').toLowerCase();
  const looksLikeConsole =
    selectedSeller ||
    selectedRegion ||
    selectedCategory ||
    bodyText.includes('partner') ||
    bodyText.includes('seller') ||
    bodyText.includes('app & service');

  if (!looksLikeConsole) {
    throw new Error('Expected TikTok Partner Center seller registration screen');
  }

  return {
    region: 'Vietnam',
    category: 'Seller inhouse developer',
    preselected: { selectedSeller, selectedRegion, selectedCategory },
  };
}
