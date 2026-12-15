import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyHighLevelFailure,
  formatLiveTaskStage,
  formatRetryTaskStatus,
  formatSavedTaskStatus,
  formatTaskOutcomeStatus,
  isManualActionStage
} from '../src/utils/creationTaskStatus';

test('formatLiveTaskStage maps verbose worker step logs to clean high-level step labels', () => {
  assert.equal(formatLiveTaskStage('starting', 'Starting Walmart signup for user@outlook.com | Proxy: ...'), 'Opening Browser');
  assert.equal(formatLiveTaskStage('browser_launch', 'Launching Firefox browser for Target signup...'), 'Opening Browser');
  assert.equal(formatLiveTaskStage('landing', 'Step 2/10: Navigating to Microsoft Outlook login page...'), 'Opening Site');
  assert.equal(formatLiveTaskStage('landing', 'Starting behavioral warmup (search -> walmart browse)...'), 'Warming Up');
  assert.equal(formatLiveTaskStage('account_nav', 'Step 3/8: Opening Account menu -> Sign in or create account...'), 'Clicking Sign Up');
  assert.equal(formatLiveTaskStage('signup_page', "Step 3/10: Clicking 'Create free account' link..."), 'Clicking Sign Up');
  assert.equal(formatLiveTaskStage('captcha_detected', 'Step 7/10: CAPTCHA detected. Attempting automated press-and-hold...'), 'Solving Captcha');
  assert.equal(formatLiveTaskStage('captcha_hold', 'Trying real mouse press-and-hold at 410,312...'), 'Solving Captcha');
  assert.equal(formatLiveTaskStage('captcha_manual', 'CAPTCHA still active — please complete it in the browser...'), 'Action Needed · Solve Captcha');
  assert.equal(formatLiveTaskStage('email', 'Step 4/8: Entering email (user@outlook.com)...'), 'Entering Email');
  assert.equal(formatLiveTaskStage('password', 'Step 5/10: Entering account password...'), 'Entering Password');
  assert.equal(formatLiveTaskStage('details', 'Step 5/8: Entering name (Jane Doe) & password...'), 'Entering Personal Info');
  assert.equal(formatLiveTaskStage('birthday', 'Step 6/10: Entering birth date (May 10, 1998)...'), 'Entering Personal Info');
  assert.equal(formatLiveTaskStage('sms_number', 'Requesting a phone number from the SMS provider...'), 'Requesting Phone Number');
  assert.equal(formatLiveTaskStage('sms_number', 'Got number ***-***-1234. Filling the signup form...'), 'Entering Personal Info');
  assert.equal(formatLiveTaskStage('verification_code', 'Step 8/10: Waiting for verification code screen & IMAP code...', 'email'), 'Waiting on Code');
  assert.equal(formatLiveTaskStage('code_graph', 'Polling Connected Outlook mailbox via Graph API for Target code...', 'account'), 'Waiting on Email Code');
  assert.equal(formatLiveTaskStage('sms_wait', 'Step 6/7: Waiting for SMS code on ***-***-1234...'), 'Waiting on SMS Code');
  assert.equal(formatLiveTaskStage('sms_enter', 'Received SMS code - submitting verification...'), 'Entering SMS Code');
  assert.equal(formatLiveTaskStage('verify_link_graph', 'Polling Connected Outlook mailbox for Topps verification link...'), 'Waiting on Verification Link');
  assert.equal(formatLiveTaskStage('verify_link_open', 'Opening Topps email verification link in a new Firefox tab...'), 'Confirming Email Link');
  assert.equal(formatLiveTaskStage('test_email_compose', "Step 10/10: Clicking 'New mail' to open compose window...", 'email'), 'Sending Test Email');
  assert.equal(formatLiveTaskStage('completed', 'Account setup completed for user@outlook.com!', 'email'), 'Email Created');
  assert.equal(formatLiveTaskStage('completed', 'Walmart account setup completed for user@outlook.com!', 'account'), 'Account Created');
});

test('formatLiveTaskStage ignores diagnostic and internal stages so status never flickers', () => {
  assert.equal(formatLiveTaskStage('diag', 'C:\\recordings\\shot.png | https://www.target.com/login'), null);
  assert.equal(formatLiveTaskStage('px_state', 'PerimeterX token at login: _px3=...'), null);
  assert.equal(formatLiveTaskStage('px_evidence', 'px network ok'), null);
  assert.equal(formatLiveTaskStage('engine', 'Using patchright + chrome'), null);
  assert.equal(formatLiveTaskStage('log', 'internal trace'), null);
  assert.equal(formatLiveTaskStage('stderr', 'Python warning'), null);
  assert.equal(formatLiveTaskStage('credentials', 'Saved completed account credentials.'), null);
  assert.equal(formatLiveTaskStage('proxy_ok', 'Proxy check succeeded: 1.2.3.4'), null);
  assert.equal(formatLiveTaskStage('browser_shown', 'Browser window opened on screen.'), null);
});

test('isManualActionStage detects all manual intervention stages across workers', () => {
  assert.equal(isManualActionStage('captcha_manual'), true);
  assert.equal(isManualActionStage('challenge_manual'), true);
  assert.equal(isManualActionStage('code_manual'), true);
  assert.equal(isManualActionStage('otp_manual'), true);
  assert.equal(isManualActionStage('verify_link_manual'), true);
  assert.equal(isManualActionStage('captcha_hold'), false);
  assert.equal(isManualActionStage('diag'), false);
});

test('formatTaskOutcomeStatus, classifyHighLevelFailure, and formatSavedTaskStatus summarize outcomes cleanly', () => {
  assert.equal(formatTaskOutcomeStatus({ status: 'completed', kind: 'email' }), 'Email Created');
  assert.equal(formatTaskOutcomeStatus({ status: 'completed', kind: 'account' }), 'Account Created');
  assert.equal(formatTaskOutcomeStatus({ status: 'stopped', kind: 'account' }), 'Stopped');
  assert.equal(formatTaskOutcomeStatus({ status: 'failed', parked: true, kind: 'account' }), 'Parked · Press Play to Retry');

  assert.equal(
    classifyHighLevelFailure('RuntimeError: Target soft block: HTTP 401 _ERR_AUTH_DENIED', 'auth_denied', 'account'),
    'Failed · Proxy Blocked'
  );
  assert.equal(
    classifyHighLevelFailure('ERR_TUNNEL_CONNECTION_FAILED at https://www.walmart.com', 'proxy', 'account'),
    'Failed · Proxy Error'
  );
  assert.equal(
    classifyHighLevelFailure('Microsoft rejected the email handle: Someone already has this email address.', 'exists', 'email'),
    'Failed · Email Taken'
  );
  assert.equal(
    classifyHighLevelFailure('Browser window was closed while waiting for SMS verification code.', 'closed', 'account'),
    'Failed · Browser Closed'
  );
  assert.equal(
    classifyHighLevelFailure('GearSMS is not configured. Add its API key in Settings → SMS Providers.', undefined, 'account'),
    'Failed · SMS Provider Issue'
  );
  assert.equal(
    classifyHighLevelFailure('Timed out waiting for 6-digit verification code via IMAP', 'otp', 'email'),
    'Failed · Code Timeout'
  );

  // Legacy verbose localStorage strings are normalized automatically on closed-log rows
  assert.equal(
    formatSavedTaskStatus('completed', 'Walmart account setup completed for user@outlook.com!', 'account'),
    'Account Created'
  );
  assert.equal(
    formatSavedTaskStatus('completed', 'Account setup completed for user@outlook.com!', 'email'),
    'Email Created'
  );
  assert.equal(
    formatSavedTaskStatus('failed', 'Failed after 3 tries: Target soft block (Step 4/8): _ERR_AUTH_DENIED', 'account'),
    'Failed · Proxy Blocked'
  );
  assert.equal(
    formatSavedTaskStatus('pending', 'Task was stopped by user.', 'account'),
    'Stopped'
  );

  assert.equal(
    formatRetryTaskStatus({ nextAttempt: 2, maxAttempts: 3, rotateProxy: true }),
    'Rotating Proxy · Retrying (2/3)'
  );
  assert.equal(
    formatRetryTaskStatus({ nextAttempt: 1, maxAttempts: 3, rotateProxy: true, refunded: true }),
    'Proxy Error · Retrying (1/3)'
  );
});

test('a Microsoft risk block is labelled as the retailer blocking the machine, not the proxy', () => {
  assert.equal(formatLiveTaskStage('blocked', 'Account creation has been blocked.'), 'Blocked by Microsoft');
  assert.equal(formatLiveTaskStage('blocked_risk', 'blocked at stage: after_name'), 'Blocked by Microsoft');
  assert.equal(
    classifyHighLevelFailure('Account creation blocked at stage: after_name', 'blocked_risk', 'account'),
    'Failed · Blocked by Microsoft'
  );
  assert.equal(
    classifyHighLevelFailure('We detected some unusual activity and blocked the creation of this account', undefined, 'email'),
    'Failed · Blocked by Microsoft'
  );
  // A warm-profile retry keeps the exit and says so instead of looking stuck...
  assert.equal(
    formatRetryTaskStatus({ nextAttempt: 2, maxAttempts: 3, rotateProxy: false, failureCode: 'blocked_risk' }),
    'Blocked by Microsoft · Cooling Down (2/3)'
  );
  // ...while a strict-isolation retry is a new device on a new exit, and the row says that.
  assert.equal(
    formatRetryTaskStatus({ nextAttempt: 2, maxAttempts: 3, rotateProxy: true, failureCode: 'blocked_risk' }),
    'Blocked by Microsoft · Rotating Proxy (2/3)'
  );
  assert.equal(
    formatRetryTaskStatus({ nextAttempt: 2, maxAttempts: 3, rotateProxy: true, failureCode: 'captcha' }),
    'Rotating Proxy · Retrying (2/3)'
  );
});

test('signup diagnostics stay in the log viewer instead of the inline row status', () => {
  for (const stage of [
    'timing',
    'stealth',
    'stealth_warn',
    'stealth_geo',
    'stealth_geo_warn',
    'birthday_scan',
    'birthday_warn'
  ]) {
    assert.equal(formatLiveTaskStage(stage, 'whatever'), null, stage);
  }
});
