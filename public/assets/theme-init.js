// Apply the saved theme before paint, using a bundled asset allowed by the desktop CSP. Light is the default.
try {
  document.documentElement.classList.toggle('dark', localStorage.getItem('habibi-theme') === 'dark');
} catch {
  document.documentElement.classList.remove('dark');
}
