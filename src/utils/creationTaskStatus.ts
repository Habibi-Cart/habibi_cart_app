import { isInfrastructureFailure, isMicrosoftBlockFailure, normalizeSignupFailureCode } from './creationTaskSort';

export type CreationTaskKind = 'email' | 'account';

const MANUAL_ACTION_STAGES = new Set<string>([
  'captcha_manual',
  'challenge_manual',
  'code_manual',
  'otp_manual',
  'verify_link_manual'
]);

/**
 * Internal/diagnostic stages that belong in the detailed log viewer (`View logs`)
 * rather than changing or flickering the high-level inline row status.
 */
const SILENT_STATUS_STAGES = new Set<string>([
  'log',
  'stderr',
  'credentials',
  'diag',
  'engine',
  'px_state',
  'px_evidence',
  'signed_in_probe',
  'rung',
  'signup_result',
  'session_geo',
  'proxy_geo',
  'proxy_reputation',
  'proxy_ok',
  'proxy_warn',
  'profile',
  'profile_warn',
  'browser_shown',
  'browser_hidden',
  'signup_locale',
  'captcha_none',
  'backup_email_skipped',
  'backup_email_warning',
  'target_circle_skip',
  'warmup_done',
  'warmup_skipped',
  'warm_browse_skipped',
  'test_email_warn',
  'test_email_skipped',
  'code_resend_warn',
  'challenge_click_warn',
  'imap_skip',
  'kmsi_clicked',
  // Signup diagnostics added with the strict-isolation work: a fingerprint line, the per-step
  // timings that name a stalled step, the birthday dropdown scan, and the exit/clock check. They
  // belong in `View logs`, not in the inline row status.
  'timing',
  'stealth',
  'stealth_warn',
  'stealth_geo',
  'stealth_geo_warn',
  'birthday_scan',
  'birthday_warn'
]);

const CLEAN_OUTCOME_PREFIX_RE =
  /^(Email Created|Account Created|Stopped|Blocked by Microsoft\b|Parked\b|Skipped\b|Failed · )/i;

export function isManualActionStage(stage?: string | null): boolean {
  return MANUAL_ACTION_STAGES.has(String(stage || '').trim().toLowerCase());
}

/**
 * Maps a raw worker `report_status(stage, message)` event to a concise, high-level
 * step label for inline queue display when logs are closed.
 * Returns `null` for diagnostic/internal events so the active step stays steady.
 */
export function formatLiveTaskStage(
  stage: string | null | undefined,
  message?: string | null,
  kind: CreationTaskKind = 'account'
): string | null {
  const s = String(stage || '').trim().toLowerCase();
  const msg = String(message || '').trim();

  if (!s || SILENT_STATUS_STAGES.has(s)) {
    return null;
  }

  switch (s) {
    // Runtime & browser startup
    case 'setup_runtime':
    case 'setup_install':
    case 'setup_ready':
      return 'Preparing Browser';
    case 'init':
    case 'starting':
    case 'browser_launch':
    case 'browser_retry':
    case 'browser_fallback':
      return 'Opening Browser';
    case 'proxy_check':
      return 'Checking Proxy';

    // Navigation & session warmup
    case 'landing':
      return /warmup/i.test(msg) ? 'Warming Up' : 'Opening Site';
    case 'warm_browse':
    case 'profile_warm':
    case 'dwell':
    case 'warmup':
      return 'Warming Up';
    case 'overlay':
      return 'Dismissing Popup';
    case 'account_nav':
    case 'create_account_nav':
    case 'signup_page':
    case 'signup_loaded':
    case 'open_modal':
      return 'Clicking Sign Up';

    // Captcha & bot challenges
    case 'captcha_detected':
    case 'captcha_hold':
    case 'captcha_wait':
    case 'challenge_wait':
    case 'challenge_click':
    case 'challenge_reload':
      return 'Solving Captcha';
    case 'captcha_manual':
    case 'challenge_manual':
      return 'Action Needed · Solve Captcha';
    case 'captcha_cleared':
    case 'challenge_cleared':
      return 'Captcha Solved';

    // Form fields
    case 'email':
    case 'email_retry':
      return 'Entering Email';
    case 'password':
      return 'Entering Password';
    case 'name':
    case 'birthday':
    case 'birthdate':
    case 'details':
    case 'fill_form':
    case 'target_circle':
    case 'retry_name':
      return 'Entering Personal Info';
    case 'username':
    case 'username_retry':
      return 'Choosing Username';
    case 'backup_email':
    case 'backup_email_rejected':
      return 'Entering Backup Email';
    case 'tos':
      return 'Accepting Terms';
    case 'submit':
    case 'pre_submit':
    case 'confirm_final':
      return 'Submitting Sign Up';

    // Phone & SMS verification
    case 'sms_request':
      return 'Requesting Phone Number';
    case 'sms_number':
      return /filling|updating/i.test(msg) ? 'Entering Personal Info' : 'Requesting Phone Number';
    case 'sms_choice':
      return 'Requesting SMS Code';
    case 'sms_wait':
    case 'sms_resend':
      return 'Waiting on SMS Code';
    case 'sms_number_rejected':
    case 'sms_terminal':
    case 'sms_timeout_retry':
    case 'retry_phone':
      return 'Trying New Phone Number';
    case 'sms_enter':
      return 'Entering SMS Code';

    // Email OTP & link verification
    case 'verification_code':
    case 'otp_wait':
    case 'code_wait':
    case 'imap_connecting':
    case 'code_graph':
    case 'code_imap':
    case 'outlook_web_check':
    case 'code_outlook_web':
    case 'code_resend':
    case 'otp_retry':
    case 'existing_signin_code':
      return kind === 'email' ? 'Waiting on Code' : 'Waiting on Email Code';
    case 'email_verify':
    case 'verify_link_graph':
    case 'verify_link_imap':
      return 'Waiting on Verification Link';
    case 'verify_link_found':
    case 'verify_link_open':
    case 'verify_link_wait':
    case 'verify_continue':
      return 'Confirming Email Link';
    case 'code_found':
      return 'Code Received';
    case 'code_entering':
    case 'code_enter':
    case 'otp_enter':
      return 'Entering Verification Code';
    case 'code_rejected':
    case 'code_reject_text':
    case 'code_error':
    case 'code_retry_unavailable':
    case 'imap_error':
      return 'Retrying Verification Code';
    case 'code_accepted':
    case 'code_manual_done':
      return 'Code Verified';
    case 'code_manual':
    case 'otp_manual':
      return 'Action Needed · Enter Code';
    case 'verify_link_manual':
      return 'Action Needed · Verify Email';

    // Existing account sign-in & finalization
    case 'existing_account':
    case 'existing_signin':
    case 'password_login':
    case 'mfa_login':
      return 'Signing In';
    case 'existing_signed_in':
      return 'Signed In';
    case 'passkey_skip':
    case 'kmsi':
      return 'Finishing Setup';
    case 'inbox_waiting':
    case 'inbox_ready':
    case 'inbox_unconfirmed':
      return 'Opening Inbox';
    case 'test_email':
    case 'test_email_nav':
    case 'test_email_compose':
    case 'test_email_to':
    case 'test_email_subject':
    case 'test_email_body':
    case 'test_email_send':
    case 'test_email_sent':
      return 'Sending Test Email';
    case 'account_created':
    case 'completed':
      return kind === 'email' ? 'Email Created' : 'Account Created';

    // Blocks & terminal warnings before retry handler takes over
    case 'proxy_blocked':
    case 'auth_denied':
      return 'Proxy Blocked';
    case 'blocked':
    case 'blocked_risk':
      // Microsoft's risk engine refused the signup: the machine/session, not the exit, was scored.
      return 'Blocked by Microsoft';
    case 'stopped':
      return 'Stopped';
    case 'parked':
      return 'Parked · Press Play to Retry';
    case 'error':
    case 'failed':
    case 'browser_launch_failed':
    case 'existing_signin_failed':
      return null;

    default:
      if (s.endsWith('_graph') || s.endsWith('_imap')) {
        return 'Waiting on Email Code';
      }
      if (s.endsWith('_found')) {
        return 'Code Received';
      }
      return null;
  }
}

export function formatRetryTaskStatus(options: {
  nextAttempt: number;
  maxAttempts: number;
  rotateProxy: boolean;
  refunded?: boolean;
  failureCode?: string | null;
}): string {
  const { nextAttempt, maxAttempts, rotateProxy, refunded, failureCode } = options;
  if (refunded) {
    return `Proxy Error · Retrying (${nextAttempt}/${maxAttempts})`;
  }
  if (normalizeSignupFailureCode(failureCode) === 'blocked_risk') {
    // Under strict isolation the retry is a brand-new device, so the exit rotates too; with a warm
    // profile nothing rotates and the cooldown is minutes long. Say which one this row is doing or
    // the row looks stuck while it hops exits.
    return rotateProxy
      ? `Blocked by Microsoft · Rotating Proxy (${nextAttempt}/${maxAttempts})`
      : `Blocked by Microsoft · Cooling Down (${nextAttempt}/${maxAttempts})`;
  }
  if (rotateProxy) {
    return `Rotating Proxy · Retrying (${nextAttempt}/${maxAttempts})`;
  }
  return `Retrying (${nextAttempt}/${maxAttempts})`;
}

export function classifyHighLevelFailure(
  reason?: string | null,
  code?: string | null,
  kind: CreationTaskKind = 'account'
): string {
  const normalizedCode = normalizeSignupFailureCode(code);
  const text = String(reason || '').trim();

  if (/stopped by user|^stopped$/i.test(text)) {
    return 'Stopped';
  }
  if (/^parked\b|parked after \d+ failed/i.test(text)) {
    return 'Parked · Press Play to Retry';
  }
  if (/^skipped\b/i.test(text)) {
    return 'Skipped · Parked';
  }

  if (
    normalizedCode === 'exists' ||
    /already exists|already registered|rejected the email handle|email.*taken|someone already has this email/i.test(text)
  ) {
    return kind === 'email' ? 'Failed · Email Taken' : 'Failed · Already Exists';
  }

  if (
    normalizedCode === 'blocked_risk' ||
    /account creation (?:has been|is) blocked|unusual activity and (?:have )?blocked/i.test(text)
  ) {
    return 'Failed · Blocked by Microsoft';
  }

  if (
    normalizedCode === 'closed' ||
    /browser window was closed|target page, context or browser has been closed|window was closed/i.test(text)
  ) {
    return 'Failed · Browser Closed';
  }

  if (
    /sms provider|add its api key|api key is empty|insufficient|allocate a us (?:phone )?number|no us numbers available/i.test(
      text
    )
  ) {
    return 'Failed · SMS Provider Issue';
  }

  if (
    /desktop app required|requires both email and password|no task configuration|connect an email account/i.test(
      text
    )
  ) {
    return 'Failed · Setup Required';
  }

  if (
    isInfrastructureFailure(text) ||
    /err_proxy|err_tunnel|proxy connection|407|geo lookup failed|browser_launch_failed/i.test(text)
  ) {
    return 'Failed · Proxy Error';
  }

  if (
    normalizedCode === 'auth_denied' ||
    /soft[- ]?block|_err_auth_denied|can't create your account|cannot create|blocked account creation|blocked this proxy|access denied|rate limit|\b429\b/i.test(
      text
    )
  ) {
    return kind === 'email' && !/proxy/i.test(text) ? 'Failed · Blocked by Site' : 'Failed · Proxy Blocked';
  }

  if (
    normalizedCode === 'captcha' ||
    /captcha|press-and-hold|bot challenge|verification challenge/i.test(text)
  ) {
    return 'Failed · Captcha Failed';
  }

  if (
    normalizedCode === 'sms' ||
    /sms code|phone number was.*rejected|phone verification|sms verification/i.test(text)
  ) {
    return 'Failed · SMS Verification Failed';
  }

  if (
    normalizedCode === 'otp' ||
    /verification code|email code|authentication code|verification link|mfa code|imap/i.test(text)
  ) {
    return 'Failed · Code Timeout';
  }

  if (normalizedCode === 'timeout' || /timed out|timeout/i.test(text)) {
    return 'Failed · Timed Out';
  }

  if (normalizedCode === 'proxy' || /proxy/i.test(text)) {
    return 'Failed · Proxy Blocked';
  }

  return 'Failed · Check Logs';
}

export function formatBlockedTaskStatus(code?: string | null): string {
  const rawCode = String(code || '').trim().toLowerCase();
  const displayCode = rawCode || 'blocked_risk';
  return `Blocked by Microsoft (${displayCode})`;
}

export function formatTaskOutcomeStatus(options: {
  status: 'completed' | 'failed' | 'stopped' | 'parked';
  reason?: string | null;
  code?: string | null;
  kind?: CreationTaskKind;
  parked?: boolean;
}): string {
  const kind = options.kind ?? 'account';
  if (options.status === 'completed') {
    return kind === 'email' ? 'Email Created' : 'Account Created';
  }
  if (options.status === 'stopped') {
    return 'Stopped';
  }
  if (isMicrosoftBlockFailure(options.reason, options.code)) {
    return formatBlockedTaskStatus(options.code);
  }
  if (options.status === 'parked' || options.parked) {
    return 'Parked · Press Play to Retry';
  }
  return classifyHighLevelFailure(options.reason, options.code, kind);
}

/**
 * Normalizes persisted `task.lastStatusMessage` strings (including verbose legacy
 * messages saved in localStorage before high-level status labels existed) so closed-log
 * rows always show a clean, high-level summary.
 */
export function formatSavedTaskStatus(
  taskStatus: string,
  lastStatusMessage?: string | null,
  kind: CreationTaskKind = 'account'
): string {
  const raw = String(lastStatusMessage || '').trim();
  if (!raw) return '';
  if (CLEAN_OUTCOME_PREFIX_RE.test(raw)) {
    return raw;
  }
  if (taskStatus === 'completed') {
    return kind === 'email' ? 'Email Created' : 'Account Created';
  }
  if (/stopped by user|^task was stopped/i.test(raw)) {
    return 'Stopped';
  }
  if (taskStatus === 'failed') {
    return classifyHighLevelFailure(raw, undefined, kind);
  }
  return classifyHighLevelFailure(raw, undefined, kind);
}
