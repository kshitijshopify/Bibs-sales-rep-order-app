// The theme app embed "Sales rep cart" (extensions/prepared-cart/blocks/prepared-cart.liquid)
// is OFF after install: only a person can turn it on in the theme editor. This deep link
// opens the editor with it switched on, ready to save.

export const PREPARED_CART_EMBED_HANDLE = "prepared-cart"; // file name of the block

/** Theme editor link that activates the embed; null without a shop domain or app key. */
export function themeEmbedUrl(shop, apiKey, handle = PREPARED_CART_EMBED_HANDLE) {
  const domain = String(shop ?? "").trim();
  const key = String(apiKey ?? "").trim();
  if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i.test(domain) || !/^[a-f0-9]{16,64}$/i.test(key)) return null;
  return `https://${domain}/admin/themes/current/editor?context=apps&activateAppId=${key}/${handle}`;
}
