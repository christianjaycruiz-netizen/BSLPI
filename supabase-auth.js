
(function () {
  const supabase = window.supabase.createClient(
    window.BSLPI_SUPABASE_URL,
    window.BSLPI_SUPABASE_ANON_KEY
  );

  let currentUser = null;
  let mode = 'login';

  const style = document.createElement('style');
  style.textContent = `
    .auth-dialog {
      width: min(410px, calc(100vw - 32px));
      padding: 24px;
      border: 1px solid #30395b;
      border-radius: 14px;
      background: #11162d;
      color: #e7eaf5;
      box-shadow: 0 24px 90px #0009;
    }
    .auth-dialog::backdrop {
      background: rgba(4,6,16,.75);
      backdrop-filter: blur(6px);
    }
    .auth-dialog h2 {
      margin: 0 0 7px;
      font: 700 19px 'Manrope', sans-serif;
    }
    .auth-subtitle {
      color: #9ba6c6;
      font-size: 12px;
      margin-bottom: 20px;
    }
    .auth-dialog input {
      box-sizing: border-box;
      width: 100%;
      height: 42px;
      margin: 6px 0 12px;
      padding: 0 12px;
      border: 1px solid #30395b;
      border-radius: 7px;
      background: #0b1023;
      color: white;
    }
    .auth-dialog button {
      width: 100%;
      min-height: 39px;
      margin-top: 9px;
      border: 0;
      border-radius: 7px;
      cursor: pointer;
      font: 600 12px 'DM Sans', sans-serif;
    }
    .auth-primary { background: #7648ee; color: white; }
    .auth-secondary {
      background: #202846;
      color: #e7eaf5;
      border: 1px solid #354064 !important;
    }
    .auth-text-button {
      background: transparent;
      color: #b7a4ff;
    }
    .auth-close {
      float: right;
      width: 30px !important;
      min-height: 28px !important;
      margin: -8px -8px 0 0 !important;
      background: transparent;
      color: #aeb9d3;
      font-size: 20px !important;
    }
    .auth-message {
      margin-top: 12px;
      color: #b7a4ff;
      font-size: 12px;
      line-height: 1.5;
    }
    .auth-account {
      padding: 13px;
      margin: 15px 0;
      border: 1px solid #30395b;
      border-radius: 9px;
      background: #0b1023;
      overflow-wrap: anywhere;
      font-size: 13px;
    }
    .auth-label {
      display: block;
      margin-top: 8px;
      color: #aeb9d3;
      font-size: 11px;
    }
  `;
  document.head.appendChild(style);

  const dialog = document.createElement('dialog');
  dialog.className = 'auth-dialog';
  dialog.id = 'bslpiAuthDialog';
  document.body.appendChild(dialog);

  function showMessage(message) {
    const target = dialog.querySelector('.auth-message');
    if (target) target.textContent = message;
  }

  function render() {
    if (currentUser) {
      dialog.innerHTML = `
        <button class="auth-close" type="button" aria-label="Close">×</button>
        <h2>Cloud Sync</h2>
        <p class="auth-subtitle">Your BSLPI account is connected.</p>
        <div class="auth-account">
          <strong>Connected account</strong>
          <div id="authAccountEmail"></div>
        </div>
        <button class="auth-secondary" id="authChange" type="button">Change account</button>
        <button class="auth-secondary" id="authLogout" type="button">Log out</button>
        <p class="auth-message"></p>
      `;

      dialog.querySelector('#authAccountEmail').textContent =
        currentUser.email || 'Google account';

      dialog.querySelector('#authChange').addEventListener('click', async function () {
        const button = this;
        button.disabled = true;
        showMessage('Disconnecting current account...');
        const { error } = await supabase.auth.signOut({ scope: 'local' });
        button.disabled = false;
        if (error) showMessage(error.message);
      });

      dialog.querySelector('#authLogout').addEventListener('click', async function () {
        this.disabled = true;
        showMessage('Signing out...');
        const { error } = await supabase.auth.signOut({ scope: 'local' });
        if (error) showMessage(error.message);
      });
    } else {
      dialog.innerHTML = `
        <button class="auth-close" type="button" aria-label="Close">×</button>
        <h2 id="authTitle">Sign in to BSLPI</h2>
        <p class="auth-subtitle" id="authSubtitle">
          Connect your account to access cloud sync.
        </p>

        <button class="auth-primary" id="authGoogle" type="button">
          Continue with Google
        </button>

        <div style="text-align:center;color:#8994b2;font-size:11px;margin:16px 0">
          OR USE EMAIL
        </div>

        <form id="authEmailForm">
          <label class="auth-label" for="authEmail">Email address</label>
          <input id="authEmail" type="email" autocomplete="email" required
            placeholder="you@example.com">

          <label class="auth-label" for="authPassword">Password</label>
          <input id="authPassword" type="password"
            autocomplete="current-password" required minlength="6"
            placeholder="At least 6 characters">

          <button class="auth-primary" id="authSubmit" type="submit">
            Sign in
          </button>
        </form>

        <button class="auth-text-button" id="authToggle" type="button">
          Don't have an account? Register
        </button>
        <p class="auth-message"></p>
      `;

      dialog.querySelector('#authGoogle').addEventListener('click', async function () {
        this.disabled = true;
        showMessage('Opening Google sign-in...');

        const { error } = await supabase.auth.signInWithOAuth({
          provider: 'google',
          options: {
            redirectTo: window.location.origin + window.location.pathname,
            queryParams: { prompt: 'select_account' }
          }
        });

        if (error) {
          this.disabled = false;
          showMessage(error.message);
        }
      });

      dialog.querySelector('#authToggle').addEventListener('click', function () {
        mode = mode === 'login' ? 'register' : 'login';
        render();
      });

      dialog.querySelector('#authTitle').textContent =
        mode === 'login' ? 'Sign in to BSLPI' : 'Create your BSLPI account';

      dialog.querySelector('#authSubtitle').textContent =
        mode === 'login'
          ? 'Connect your account to access cloud sync.'
          : 'Register to create your personal workspace.';

      dialog.querySelector('#authSubmit').textContent =
        mode === 'login' ? 'Sign in' : 'Create account';

      dialog.querySelector('#authToggle').textContent =
        mode === 'login'
          ? "Don't have an account? Register"
          : 'Already have an account? Sign in';

      dialog.querySelector('#authEmailForm').addEventListener('submit', async function (event) {
        event.preventDefault();

        const email = dialog.querySelector('#authEmail').value.trim();
        const password = dialog.querySelector('#authPassword').value;
        const button = dialog.querySelector('#authSubmit');

        button.disabled = true;
        showMessage(mode === 'login' ? 'Signing in...' : 'Creating account...');

        let result;

        if (mode === 'login') {
          result = await supabase.auth.signInWithPassword({ email, password });
        } else {
          result = await supabase.auth.signUp({
            email,
            password,
            options: {
              emailRedirectTo: window.location.origin + window.location.pathname
            }
          });
        }

        button.disabled = false;

        if (result.error) {
          showMessage(result.error.message);
        } else if (mode === 'register' && !result.data.session) {
          showMessage('Registration successful! Check your email to confirm your account, then sign in.');
        } else {
          showMessage('Authentication successful.');
        }
      });
    }

    dialog.querySelector('.auth-close').addEventListener('click', function () {
      dialog.close();
    });
  }

  function openAccount() {
    render();
    if (!dialog.open) dialog.showModal();
  }

 
function updateProfile(user) {
  const nameElement = document.getElementById('userName');
  const welcomeElement = document.getElementById('welcomeName');
  const avatar = document.querySelector('#profileButton .avatar');

  if (user) {
    const metadata = user.user_metadata || {};

    const name =
      metadata.full_name ||
      metadata.name ||
      user.email?.split('@')[0] ||
      'Student';

    const picture =
      metadata.avatar_url ||
      metadata.picture ||
      metadata.photo_url ||
      '';

    if (nameElement) nameElement.textContent = name;
    if (welcomeElement) welcomeElement.textContent = name;

    if (avatar && picture) {
      avatar.replaceChildren();

      const img = document.createElement('img');
      img.src = picture;
      img.alt = 'Google profile';
      img.referrerPolicy = 'no-referrer';

      img.style.width = '100%';
      img.style.height = '100%';
      img.style.objectFit = 'cover';
      img.style.borderRadius = '50%';

      avatar.appendChild(img);
    }
  } else {
    if (nameElement) nameElement.textContent = 'Student';
    if (welcomeElement) welcomeElement.textContent = 'Student';

    if (avatar) {
      avatar.replaceChildren();
    }
  }
}


  function notifyDashboard(user, event) {
    setTimeout(function () {
      if (window.BSLPIApp?.onAuthChanged) {
        window.BSLPIApp.onAuthChanged(user, event);
      }
    }, 0);
  }

  supabase.auth.onAuthStateChange(function (event, session) {
    currentUser = session?.user || null;
    updateProfile(currentUser);

    if (dialog.open) render();

    notifyDashboard(currentUser, event);
  });

  supabase.auth.getSession().then(function ({ data, error }) {
    if (error) console.error('Could not restore session:', error.message);

    currentUser = data.session?.user || null;
    updateProfile(currentUser);

    notifyDashboard(currentUser, 'INITIAL_SESSION');
  });

  window.BSLPIAuth = {
    client: supabase,
    openAccount: openAccount,
    getUser: function () { return currentUser; }
  };
})();
