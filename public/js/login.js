const THEME_STORAGE_KEY = 'jnos_dashboard_theme_v1';

try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    if (saved && ['phosphor', 'amber', 'dark'].includes(saved)) {
        document.documentElement.setAttribute('data-theme', saved);
    }
} catch {
    // Ignore storage access errors
}

const errorEl = document.getElementById('login-error');
const formEl = document.getElementById('login-form');

const params = new URLSearchParams(window.location.search);
const errCode = params.get('error');
if (errCode === 'invalid') {
    showError('Invalid username or password.');
} else if (errCode === 'locked') {
    showError('Too many failed attempts. Please wait 15 minutes and try again.');
} else if (errCode === 'config') {
    showError('Authentication is enabled but credentials are not configured.');
}

function showError(msg) {
    errorEl.textContent = msg;
    errorEl.classList.remove('hidden');
}

formEl.addEventListener('submit', async (e) => {
    e.preventDefault();
    errorEl.classList.add('hidden');

    const username = document.getElementById('username').value.trim();
    const password = document.getElementById('password').value;

    try {
        const res = await fetch('/login', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded',
                'Accept': 'application/json'
            },
            body: new URLSearchParams({ username, password }).toString()
        });

        if (res.ok) {
            window.location.assign('/');
            return;
        }

        const data = await res.json().catch(() => ({}));
        showError(data.error || 'Sign-in failed.');
    } catch {
        showError('Unable to reach server. Please try again.');
    }
});
