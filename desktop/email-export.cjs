function formatEmailAccounts(accounts) {
  let missingPasswords = 0;
  const lines = accounts.map(account => {
    const outlook = !account.provider || account.provider === 'outlook';
    const password = (outlook ? account.outlookPassword : account.password) || '';
    const fields = outlook ? [account.email, password, account.backupEmail || ''] : [account.email, password];
    if (fields.some(value => typeof value !== 'string' || /[\r\n]/.test(value))) {
      throw new Error('An account contains a line break and cannot be exported in the import text format. Edit that account first.');
    }
    if (!password) missingPasswords++;
    return fields.join(':');
  });
  return { text: lines.join('\r\n') + '\r\n', count: lines.length, missingPasswords };
}

module.exports = { formatEmailAccounts };
