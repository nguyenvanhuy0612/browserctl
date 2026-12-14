// @ts-check
// Cookie operations via chrome.cookies, including HttpOnly, Secure, SameSite, Incognito stores
// (via chrome.cookies.getAllCookieStores), and CHIPS partitioned cookies (specs/tools/storage.md).

/**
 * Resolves the cookie store ID for `tabId` when `storeId` is not explicitly given.
 * @param {number | undefined} tabId @param {string | undefined} storeId
 */
async function resolveStoreId(tabId, storeId) {
  if (storeId !== undefined) return storeId;
  if (typeof tabId !== "number" || typeof chrome.cookies?.getAllCookieStores !== "function") return undefined;
  try {
    const stores = await chrome.cookies.getAllCookieStores();
    return stores.find((s) => s.tabIds.includes(tabId))?.id;
  } catch {
    return undefined;
  }
}

/**
 * @param {{tabId?: number, url?: string, domain?: string, name?: string, path?: string, secure?: boolean, session?: boolean, storeId?: string, partitionKey?: chrome.cookies.CookiePartitionKey}} [params]
 */
export async function cookiesGetAll(params = {}) {
  /** @type {chrome.cookies.GetAllDetails} */
  const query = {};
  const storeId = await resolveStoreId(params.tabId, params.storeId);
  if (params.url !== undefined) query.url = params.url;
  if (params.domain !== undefined) query.domain = params.domain;
  if (params.name !== undefined) query.name = params.name;
  if (params.path !== undefined) query.path = params.path;
  if (params.secure !== undefined) query.secure = params.secure;
  if (params.session !== undefined) query.session = params.session;
  if (storeId !== undefined) query.storeId = storeId;
  try {
    const cookies = await chrome.cookies.getAll({ ...query, partitionKey: params.partitionKey ?? {} });
    return { cookies };
  } catch {
    const cookies = await chrome.cookies.getAll(query);
    return { cookies };
  }
}

/**
 * @param {chrome.cookies.SetDetails & {tabId?: number}} params
 */
export async function cookiesSet(params) {
  const { tabId, ...rest } = params;
  const storeId = await resolveStoreId(tabId, rest.storeId);
  const cookie = await chrome.cookies.set({ ...rest, ...(storeId !== undefined ? { storeId } : {}) });
  if (!cookie) {
    throw Object.assign(new Error(`failed to set cookie ${rest.name ?? ""}`), { code: "INVALID_PARAMS" });
  }
  return { cookie };
}

/**
 * @param {{tabId?: number, url: string, name: string, storeId?: string, partitionKey?: chrome.cookies.CookiePartitionKey}} params
 */
export async function cookiesRemove({ tabId, url, name, storeId: givenStoreId, partitionKey }) {
  const storeId = await resolveStoreId(tabId, givenStoreId);
  /** @type {chrome.cookies.CookieDetails} */
  const details = {
    url,
    name,
    ...(storeId ? { storeId } : {}),
    ...(partitionKey ? { partitionKey } : {}),
  };
  const res = await chrome.cookies.remove(details);
  return { removed: Boolean(res), details: res ?? null };
}
