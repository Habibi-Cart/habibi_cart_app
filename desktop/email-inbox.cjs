const { cleanBody } = require('./order-parser.cjs');
const endpoint = '/me/mailFolders/inbox/messages';
const select = 'id,subject,from,receivedDateTime,bodyPreview,isRead';
const headers = { Prefer: 'IdType="ImmutableId"' };
async function graphInboxPage(request, cursor) {
  const params = { $top: '25', $orderby: 'receivedDateTime desc', $select: select };
  if (cursor != null) {
    const url = new URL(cursor);
    if (url.origin !== 'https://graph.microsoft.com' || !['/v1.0/me/mailfolders/inbox/messages', "/v1.0/me/mailfolders('inbox')/messages"].includes(decodeURIComponent(url.pathname).toLowerCase()) ||
      url.username || url.password || url.hash || Object.entries(params).some(([k, v]) => url.searchParams.get(k) !== v)) throw new Error('Invalid inbox continuation');
    for (const [key, value] of url.searchParams) {
      if (!['$top', '$orderby', '$select', '$skip', '$skiptoken'].includes(key) || url.searchParams.getAll(key).length !== 1) throw new Error('Invalid inbox continuation');
      params[key] = value;
    }
  }
  const page = await request(endpoint, params, headers);
  if (!Array.isArray(page.value) || page.value.length > 25) throw new Error('Invalid inbox page');
  return { messages: page.value.map(m => ({ id: m.id, subject: m.subject, from: m.from?.emailAddress?.address,
    receivedAt: m.receivedDateTime, preview: m.bodyPreview, isRead: !!m.isRead })), nextCursor: page['@odata.nextLink'] ?? null };
}
async function graphInboxMessage(request, id) {
  if (typeof id !== 'string' || !id || id.length > 2048 || /[\u0000-\u001f]/.test(id)) throw new Error('Invalid message');
  const message = await request(`${endpoint}/${encodeURIComponent(id)}`, { $select: 'id,body' }, { Prefer: `${headers.Prefer}, outlook.body-content-type="text"` });
  if (message.id !== id || !message.body) throw new Error('Message is unavailable');
  return cleanBody(message.body.content, message.body.contentType?.toLowerCase() === 'html');
}
module.exports = { graphInboxPage, graphInboxMessage };
