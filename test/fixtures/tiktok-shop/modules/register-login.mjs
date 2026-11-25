export async function run(ctx) {
  const host = window.location?.hostname ?? '';
  if (!host.includes('tiktokshop.com')) {
    throw new Error('Expected TikTok Shop Partner Center tab, got ' + (host || 'unknown host'));
  }
  const hasPasswordField = Boolean(document.querySelector('input[type="password"]'));
  return {
    onPartnerCenter: true,
    needsSignIn: hasPasswordField,
    stepId: ctx.stepId,
  };
}
