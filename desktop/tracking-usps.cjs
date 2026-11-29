const { createHash } = require('node:crypto');

// USPS Tracking 3.2: https://developers.usps.com/trackingv3r2
// OAuth: https://developers.usps.com/Oauth
class USPSError extends Error {
  constructor(message, code, stopBatch = false, retryAfterMs = 0) {
    super(message); this.code = code; this.stopBatch = stopBatch; this.retryAfterMs = retryAfterMs;
  }
}
const validCredential = value => typeof value === 'string' && /^[A-Za-z0-9_-]{16,512}$/.test(value);
const validCredentials = value => !!value && validCredential(value.apiKey) && validCredential(value.secretKey);
const credentialsId = value => createHash('sha256').update(JSON.stringify([value.apiKey, value.secretKey])).digest('hex');
const validTracking = value => typeof value === 'string' && /^[A-Z0-9]{8,34}$/i.test(value);
function dateOnly(raw) {
  if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:T|$)/.test(raw)) return;
  const date = raw.slice(0,10);
  if (Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0,10) === date) return date;
}
function shipmentStatus(item) {
  const status = String(item.status || '').toLowerCase(), category = String(item.statusCategory || '').toLowerCase().replace(/[^a-z]/g,'');
  // Use the current status, never a historical event or a future progress label.
  if (/not(?: yet| been)? delivered|delivery (?:attempt|exception)|notice left|no access|insufficient address|return(?:ed)? to sender|available for pickup|held at/.test(status)) return 'exception';
  if (category === 'delivered' || /^delivered(?:\b|,)/.test(status)) return 'delivered';
  if (category === 'outfordelivery' || /^out for delivery\b/.test(status)) return 'out_for_delivery';
  if (['preshipment','labelcreated'].includes(category) || /^(?:shipping label created|pre.shipment|usps awaiting item)/.test(status)) return 'pre_transit';
  if (['alert','deliveryattempt','availableforpickup','exception','returned'].includes(category)) return 'exception';
  if (['accepted','intransit','movingthroughnetwork','preparingfordelivery','intransitarrivinglate'].includes(category)
    || /^(?:usps in possession|accepted|in transit|arrived at|departed|moving through|arrival at unit)/.test(status)) return 'in_transit';
}
function parseShipment(body, {tracking, notBefore}) {
  const matches = Array.isArray(body) ? body.filter(item => item?.trackingNumber?.toUpperCase() === tracking.toUpperCase()) : [];
  if (matches.length !== 1) throw new USPSError('USPS did not return one matching shipment. Your saved tracking details were kept.', 'USPS_IDENTITY');
  const item = matches[0], code = String(item.statusCode || '200');
  if (item.error || code !== '200') {
    if (code === '403') throw new USPSError('USPS has not authorized tracking access for this shipment. Check its access permissions with USPS.', 'USPS_SHIPMENT_ACCESS');
    throw new USPSError('USPS has no tracking update for this number yet. Check the number or try again later.', 'USPS_NOT_FOUND');
  }
  const status = shipmentStatus(item);
  if (!status) throw new USPSError('USPS returned an unrecognized shipment status. Your saved status was kept.', 'USPS_STATUS');
  const events = (Array.isArray(item.trackingEvents) ? item.trackingEvents : []).filter(event => dateOnly(event?.eventTimestamp || event?.GMTTimestamp))
    .sort((a,b) => Date.parse(b.eventTimestamp || b.GMTTimestamp) - Date.parse(a.eventTimestamp || a.GMTTimestamp));
  const event = status === 'delivered' ? events.find(event => shipmentStatus({status:event.eventType}) === 'delivered') : events[0];
  const occurred = dateOnly(event?.eventTimestamp || event?.GMTTimestamp);
  if (notBefore && ((!occurred && status === 'delivered') || occurred && Date.parse(occurred) < Date.parse(notBefore.slice(0,10)) - 2 * 86400_000)) {
    throw new USPSError('This tracking history may belong to an older shipment. Check USPS before changing the saved status.', 'USPS_OLD_HISTORY');
  }
  const expectation = item.deliveryDateExpectation;
  const expectedDelivery = dateOnly(expectation?.expectedDeliveryDate) || dateOnly(expectation?.guaranteedDeliveryDate) || dateOnly(expectation?.predictedDeliveryDate);
  return { status, latestEvent: String(item.status || item.statusCategory).replace(/<[^>]*>|[\u0000-\u001f]/g,' ').slice(0,300),
    ...(status === 'delivered' && occurred && { deliveredAt: occurred }),
    ...(status !== 'delivered' && expectedDelivery && {expectedDelivery}) };
}
function createUSPSClient({fetch = globalThis.fetch, now = () => Date.now()} = {}) {
  const tokens = new Map();
  async function request(route, {body, token, signal: parentSignal}) {
    const signal = parentSignal ? AbortSignal.any([parentSignal,AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000);
    let response, payload;
    try { response = await fetch('https://apis.usps.com' + route, {method:'POST',redirect:'error',signal,
      headers:{Accept:'application/json','Content-Type':'application/json',...(token && {Authorization:'Bearer '+token})},body:JSON.stringify(body)}); }
    catch { parentSignal?.throwIfAborted(); throw new USPSError('Could not reach USPS. Try again in a minute; your saved details were kept.','USPS_NETWORK',true,60_000); }
    try {
      if (Number(response.headers.get('content-length')) > 2_000_000) throw new Error('Large response');
      const reader = response.body?.getReader(), chunks=[]; let length=0;
      if (!reader) throw new Error('Empty response');
      try { while (true) { const {value,done}=await reader.read(); if (done) break;
        length+=value.length; if(length>2_000_000) throw new Error('Large response'); chunks.push(value); }
      } finally { await reader.cancel().catch(()=>{}); }
      payload=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch { parentSignal?.throwIfAborted(); throw new USPSError('USPS returned an unreadable response. Your saved tracking details were kept.','USPS_RESPONSE',true,60_000); }
    if(response.ok) return payload;
    if(response.status===401) throw new USPSError('USPS rejected the credentials. Check the Consumer Key and Consumer Secret, then refresh the app’s claims in USPS.','USPS_AUTH',true);
    if(response.status===403) throw new USPSError('USPS has not authorized tracking for this app or shipment. Check your Tracking API access with USPS.','USPS_ACCESS',true);
    if(response.status===429) {
      const raw=response.headers.get('retry-after'), seconds=Number(raw), date=Date.parse(raw);
      const delay=Number.isFinite(seconds)&&seconds>0?seconds*1000:Number.isFinite(date)?date-now():60_000;
      throw new USPSError('USPS asked us to pause. Try again later; your saved details were kept.','USPS_RATE',true,Math.max(60_000,Math.min(delay,3600_000)));
    }
    throw new USPSError('USPS could not complete this check. Your saved tracking details were kept.','USPS_UNAVAILABLE',response.status>=500,response.status>=500?60_000:0);
  }
  async function authorize(credentials, signal, force=false) {
    if(!validCredentials(credentials)) throw new USPSError('Enter your USPS Consumer Key and Consumer Secret in Delivery settings.','USPS_KEY',true);
    const id=credentialsId(credentials), cached=tokens.get(id);
    if(!force && cached?.until>now()) return cached.token;
    tokens.delete(id);
    const result=await request('/oauth2/v3/token',{signal,body:{grant_type:'client_credentials',client_id:credentials.apiKey,client_secret:credentials.secretKey}});
    if(typeof result?.access_token!=='string' || !/^[A-Za-z0-9._~-]{16,16384}$/.test(result.access_token) || typeof result.token_type!=='string' || result.token_type.toLowerCase()!=='bearer'
      || !Number.isFinite(Number(result.expires_in)) || Number(result.expires_in)<60) throw new USPSError('USPS did not return a valid authorization. Try connecting again.','USPS_RESPONSE',true);
    if(typeof result.scope!=='string' || !result.scope.split(/\s+/).includes('tracking')) throw new USPSError('This USPS app has no Tracking API permission. Refresh Claims after USPS enables tracking access.','USPS_ACCESS',true);
    if(tokens.size>=4) tokens.clear();
    tokens.set(id,{token:result.access_token,until:now()+(Math.min(Number(result.expires_in),86400)-60)*1000});
    return result.access_token;
  }
  return {
    forget(){tokens.clear();},
    async verify(credentials,signal){await authorize(credentials,signal,true);},
    async track({credentials,shipments,signal}) {
      if(!Array.isArray(shipments)||!shipments.length||shipments.length>35||shipments.some(p=>!validTracking(p?.tracking))||new Set(shipments.map(p=>p.tracking.toUpperCase())).size!==shipments.length) throw new USPSError('Choose up to 35 different saved USPS tracking numbers.','USPS_INPUT');
      let token=await authorize(credentials,signal), result;
      const body=shipments.map(p=>({trackingNumber:p.tracking}));
      try {result=await request('/tracking/v3r2/tracking',{body,token,signal});}
      catch(error){if(error.code!=='USPS_AUTH')throw error; token=await authorize(credentials,signal,true); result=await request('/tracking/v3r2/tracking',{body,token,signal});}
      // Never silently continue using a billed tracking agreement when the user chose free access.
      if(Array.isArray(result)&&result.some(item=>item?.accessControl==='IP_AGREEMENT')) throw new USPSError('USPS reported billed tracking access. Automatic checks are paused; review your USPS agreement before continuing.','USPS_PAID_ACCESS',true,3600_000);
      return new Map(shipments.map(shipment=>{try{return[shipment.tracking,{update:parseShipment(result,shipment)}];}
        catch(error){return[shipment.tracking,{error:error instanceof USPSError?error:new USPSError('USPS did not return a usable shipment update. Your saved details were kept.','USPS_RESPONSE')}];}}));
    }
  };
}
module.exports={createUSPSClient,USPSError,validCredentials,validTracking,credentialsId,parseShipment};
