const endpoint = '/me/mailFolders/inbox/messages';
const select = 'id,subject,from,toRecipients,receivedDateTime,internetMessageId,internetMessageHeaders,body';
const inboxPaths = new Set(['/v1.0/me/mailfolders/inbox/messages', "/v1.0/me/mailfolders('inbox')/messages"]);
async function scanGraphOrders({ request, since, until, cursor, signal }) {
  const filter = `receivedDateTime ge ${since} and receivedDateTime le ${until}`;
  const params = { $top: '25', $orderby: 'receivedDateTime asc', $filter: filter, $select: select };
  if (cursor) {
    const url = new URL(cursor);
    if (url.origin !== 'https://graph.microsoft.com' || !inboxPaths.has(decodeURIComponent(url.pathname).toLowerCase()) || url.username || url.password || url.hash ||
      url.searchParams.get('$filter') !== filter || url.searchParams.get('$select') !== select ||
      url.searchParams.get('$top') !== '25' || url.searchParams.get('$orderby') !== 'receivedDateTime asc') throw new Error('Invalid mailbox continuation');
    for (const [key, value] of url.searchParams) {
      if (!['$top', '$orderby', '$filter', '$select', '$skip', '$skiptoken'].includes(key) || url.searchParams.getAll(key).length !== 1) throw new Error('Invalid continuation parameter');
      params[key] = value;
    }
  }
  const page = await request(endpoint, params, signal, { Prefer: 'IdType="ImmutableId", outlook.body-content-type="html"' });
  if (!Array.isArray(page.value) || page.value.length > 25) throw new Error('Invalid message page');
  return { messages: page.value.map(message => ({
    id: message.id, subject: message.subject, from: message.from?.emailAddress?.address,
    to: message.toRecipients?.map(r => r.emailAddress?.address), receivedAt: message.receivedDateTime,
    internetMessageId: message.internetMessageId, headers: message.internetMessageHeaders,
    body: String(message.body?.content ?? '').slice(0, 150_000), html: message.body?.contentType?.toLowerCase() === 'html'
  })), nextCursor: page['@odata.nextLink'] ?? null };
}
module.exports = { scanGraphOrders };
