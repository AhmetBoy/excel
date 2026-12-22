import { classifyResponseStatus, withErrorHandling } from './errorHandler.js';

// From a captured River session (2026-12-21): the outgoing issue list posts
// this JSON body; `keyword` searches title / description (e.g. an ASIN).
const SEARCH_URL = 'https://river.eu.aftx.amazonoperations.app/issue/searchOutgoingExternalIssues';
const WAREHOUSE_ID = 'XSA9';
const PAGE_SIZE = 100;

/**
 * One page of the site's River issues that mention `keyword`, newest first.
 * Every status is asked for; the panel filters them.
 *
 * @param {string} keyword
 * @param {string|null} [startToken] - from the previous page
 * @returns {Promise<{ status: string, text?: string, httpStatus?: number }>}
 */
export function fetchRiverIssues(keyword, startToken = null) {
  return withErrorHandling('river', async () => {
    const response = await fetch(SEARCH_URL, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json;charset=UTF-8', Accept: 'application/json, text/plain, */*' },
      body: JSON.stringify({
        filterCriteria: { locations: [WAREHOUSE_ID], statuses: [], keyword },
        pageSize: PAGE_SIZE,
        sortCriteria: { sortOrder: 'desc', sortBy: 'lastUpdatedDate' },
        startToken,
      }),
    });

    const status = classifyResponseStatus(response);
    if (status !== 'ok') return { status, httpStatus: response.status };
    return { status: 'ok', text: await response.text() };
  });
}
