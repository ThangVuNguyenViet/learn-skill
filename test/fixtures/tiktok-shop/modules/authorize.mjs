export async function run() {
  const host = window.location?.hostname ?? '';
  if (!host.includes('tiktokshop.com')) {
    throw new Error('Expected TikTok Shop authorization page');
  }
  return {
    readyToAuthorize: true,
    url: window.location?.href ?? '',
  };
}
