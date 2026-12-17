// Opt-in local browser alerts (Web Audio subtle CRT beep + Notification API + on-screen toasts)

const STORAGE_KEY = 'jnos_dashboard_alerts_v1';

const DEFAULT_PREFS = {
    soundEnabled: false,
    desktopEnabled: false,
    onMboxLogin: false,
    onHoldMail: true,
    onJnosRestart: true,
    watchedCallsigns: []
};

export function createAlertsManager() {
    let prefs = loadPrefs();
    let audioCtx = null;

    const modal = document.getElementById('alerts-modal');
    const openBtn = document.getElementById('alerts-btn');
    const closeBtn = document.getElementById('alerts-close-btn');
    const saveBtn = document.getElementById('alert-save-btn');
    const testBtn = document.getElementById('alert-test-btn');
    const toastContainer = document.getElementById('toast-container');

    const elSound = document.getElementById('alert-sound');
    const elDesktop = document.getElementById('alert-desktop');
    const elMbox = document.getElementById('alert-mbox');
    const elHold = document.getElementById('alert-hold');
    const elRestart = document.getElementById('alert-restart');
    const elCalls = document.getElementById('alert-callsigns');

    function loadPrefs() {
        try {
            const raw = localStorage.getItem(STORAGE_KEY);
            if (!raw) return { ...DEFAULT_PREFS };
            return { ...DEFAULT_PREFS, ...JSON.parse(raw) };
        } catch {
            return { ...DEFAULT_PREFS };
        }
    }

    function savePrefs(next) {
        prefs = next;
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
        } catch {
            // Ignore storage quota / private mode errors
        }
        updateButtonState();
    }

    function updateButtonState() {
        const active =
            prefs.soundEnabled ||
            prefs.desktopEnabled ||
            prefs.watchedCallsigns.length > 0;
        openBtn.classList.toggle('active', active);
    }

    function populateForm() {
        elSound.checked = prefs.soundEnabled;
        elDesktop.checked = prefs.desktopEnabled;
        elMbox.checked = prefs.onMboxLogin;
        elHold.checked = prefs.onHoldMail;
        elRestart.checked = prefs.onJnosRestart;
        elCalls.value = prefs.watchedCallsigns.join(', ');
    }

    function playBeep() {
        try {
            const AudioContextCtor = window.AudioContext || window.webkitAudioContext;
            if (!AudioContextCtor) return;
            if (!audioCtx) audioCtx = new AudioContextCtor();
            if (audioCtx.state === 'suspended') audioCtx.resume();

            const osc = audioCtx.createOscillator();
            const gain = audioCtx.createGain();
            osc.type = 'sine';
            osc.frequency.value = 880;
            gain.gain.setValueAtTime(0.06, audioCtx.currentTime);
            gain.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + 0.16);
            osc.connect(gain);
            gain.connect(audioCtx.destination);
            osc.start();
            osc.stop(audioCtx.currentTime + 0.17);
        } catch {
            // Audio autoplay blocked or unsupported
        }
    }

    function showToast(message, level = 'info') {
        const toast = document.createElement('div');
        toast.className = `toast ${level === 'warn' ? 'toast-warn' : ''}`;
        toast.textContent = message;
        toastContainer.appendChild(toast);
        setTimeout(() => toast.remove(), 6000);
    }

    function notify(title, body, level = 'info') {
        showToast(`${title}: ${body}`, level);
        if (prefs.soundEnabled) playBeep();
        if (prefs.desktopEnabled && 'Notification' in window && Notification.permission === 'granted') {
            try {
                new Notification(title, { body });
            } catch {
                // Ignore notification errors
            }
        }
    }

    openBtn.addEventListener('click', () => {
        populateForm();
        modal.classList.remove('hidden');
    });

    closeBtn.addEventListener('click', () => modal.classList.add('hidden'));
    modal.addEventListener('click', (e) => {
        if (e.target === modal) modal.classList.add('hidden');
    });

    testBtn.addEventListener('click', () => playBeep());

    saveBtn.addEventListener('click', async () => {
        const watched = elCalls.value
            .split(',')
            .map((s) => s.trim().toUpperCase())
            .filter(Boolean);

        let desktopEnabled = elDesktop.checked;
        if (desktopEnabled && 'Notification' in window && Notification.permission === 'default') {
            const perm = await Notification.requestPermission();
            if (perm !== 'granted') desktopEnabled = false;
        }

        savePrefs({
            soundEnabled: elSound.checked,
            desktopEnabled,
            onMboxLogin: elMbox.checked,
            onHoldMail: elHold.checked,
            onJnosRestart: elRestart.checked,
            watchedCallsigns: watched
        });
        modal.classList.add('hidden');
        showToast('Alert preferences saved');
    });

    updateButtonState();

    return {
        closeModal() {
            modal.classList.add('hidden');
        },
        checkWatchedText(sourceLabel, text) {
            if (!prefs.watchedCallsigns.length || !text) return;
            const upper = text.toUpperCase();
            for (const call of prefs.watchedCallsigns) {
                if (upper.includes(call)) {
                    notify(`Watched Callsign (${call})`, `${sourceLabel}: ${text.slice(0, 100)}`);
                    break;
                }
            }
        },
        onMboxUsersChange(prevUsers, nextUsers) {
            if (!prefs.onMboxLogin) return;
            const prevSet = new Set(prevUsers);
            for (const u of nextUsers) {
                if (!prevSet.has(u)) {
                    notify('MBox Login', `${u} logged into JNOS Mailbox`);
                }
            }
        },
        onMailEntry(entry) {
            if (prefs.onHoldMail && entry && entry.isHold) {
                notify('Held Mail', `Message from ${entry.from} routed to HOLD`, 'warn');
            }
        },
        onJnosRestart(info) {
            if (prefs.onJnosRestart) {
                notify('JNOS Restart Detected', `Uptime reset to ${info.newUptime}s`, 'warn');
            }
        }
    };
}
